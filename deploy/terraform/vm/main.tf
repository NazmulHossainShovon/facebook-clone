# The "EC2 instances": one Multipass VM per entry in var.vms (web API servers, behind the load
# balancer) and var.dub_workers (run dubs only, not in the load balancer). All are built from the
# same recipe, deploy/cloud-init/api-server.yaml.tftpl; Ansible's dub-worker.yml adds the dub tools.
#
#   terraform plan -out=vm.tfplan && terraform apply vm.tfplan   # create (about 4-5 minutes per VM)
#   terraform destroy                                            # delete them all for good
#   terraform destroy -target='terraform_data.vm["api-server-2"]'  # delete just one
#
# Secrets (the app's .env, the runner token) are NOT handled here: run the bootstrap
# command from the `vms` output after a VM is created. See devops.md.

variable "vms" {
  description = "VM name => its GitHub runner label. Add a line to add a server."
  type        = map(string)
  default = {
    "api-server"   = "vm-1"
    "api-server-2" = "vm-2"
  }
}

variable "dub_workers" {
  description = "Dub worker VM name => its GitHub runner label. They get no web traffic."
  type        = map(string)
  default = {
    "dub-worker-1" = "worker-1"
  }
}

variable "dub_worker_disk" {
  description = "Workers need more room: Piper (~0.6 GB) and its voices (~1.5 GB once all are used)."
  type        = string
  default     = "15G"
}

variable "cpus" {
  type    = number
  default = 2
}

variable "memory" {
  description = "RAM for each VM. 2G is about an AWS t3.small."
  type        = string
  default     = "2G"
}

variable "disk" {
  type    = string
  default = "10G"
}

variable "image" {
  description = "Ubuntu release (like an AMI)."
  type        = string
  default     = "24.04"
}

variable "ssh_public_key_path" {
  description = "Public half of the key you SSH in with."
  type        = string
  default     = "~/.ssh/fb-practice.pub"
}

locals {
  # Every VM, with what differs between them
  all_vms = merge(
    { for name, label in var.vms : name => { label = label, role = "api", disk = var.disk } },
    { for name, label in var.dub_workers : name => { label = label, role = "dub-worker", disk = var.dub_worker_disk } },
  )
  api_names    = sort(keys(var.vms))
  worker_names = sort(keys(var.dub_workers))

  repo_root    = abspath("${path.module}/../../..")
  rendered_dir = "${abspath(path.module)}/rendered"

  # The same recipe for every VM.
  cloud_init = templatefile("${local.repo_root}/deploy/cloud-init/api-server.yaml.tftpl", {
    ssh_public_key = trimspace(file(pathexpand(var.ssh_public_key_path)))
    nginx_conf     = file("${local.repo_root}/deploy/nginx/facebook-clone.conf")
  })
}

# Multipass only accepts a file path for cloud-init. It's a snap and can't read /tmp,
# so the file goes inside the project (git-ignored: it's generated).
resource "local_file" "cloud_init" {
  for_each = local.all_vms

  filename        = "${local.rendered_dir}/${each.key}.cloud-init.yaml"
  content         = local.cloud_init
  file_permission = "0644"
}

# The VMs. terraform_data is Terraform's built-in "a thing with a lifecycle" resource:
# the create provisioner runs `multipass launch`, the destroy provisioner `multipass delete`.
resource "terraform_data" "vm" {
  for_each = local.all_vms

  # Everything that defines a VM. If any of it changes, including the cloud-init content,
  # Terraform replaces that VM (destroy, then create). cloud-init only runs on the first boot,
  # so a changed setup means a new server: rebuild it, don't patch it by hand.
  triggers_replace = {
    name           = each.key
    image          = var.image
    cpus           = var.cpus
    memory         = var.memory
    disk           = each.value.disk
    cloud_init_sha = local_file.cloud_init[each.key].content_sha256
  }

  # Saved in state so the destroy step (which may only use `self`) knows what to delete.
  input = {
    name       = each.key
    cloud_init = local_file.cloud_init[each.key].filename
    info_file  = "${local.rendered_dir}/${each.key}.info.json"
  }

  provisioner "local-exec" {
    command     = <<-EOT
      set -eu
      multipass launch '${var.image}' --name '${each.key}' --cpus ${var.cpus} \
        --memory '${var.memory}' --disk '${each.value.disk}' \
        --cloud-init '${local_file.cloud_init[each.key].filename}' --timeout 900
      multipass info '${each.key}' --format json > '${self.input.info_file}'

      # Trust the new VM's SSH host key, read through Multipass (a trusted channel, not the
      # network). A rebuilt VM has a new key, so first forget whatever this IP had before.
      IP=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["info"][sys.argv[2]]["ipv4"][0])' '${self.input.info_file}' '${each.key}')
      ssh-keygen -R "$IP" > /dev/null 2>&1 || true
      KEY=$(multipass exec '${each.key}' -- cat /etc/ssh/ssh_host_ed25519_key.pub | awk '{print $1" "$2}')
      echo "$IP $KEY" >> ~/.ssh/known_hosts
    EOT
    interpreter = ["/bin/bash", "-c"]
  }

  provisioner "local-exec" {
    when        = destroy
    command     = <<-EOT
      set -eu
      if [ -f '${self.input.info_file}' ]; then
        IP=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["info"][sys.argv[2]]["ipv4"][0])' '${self.input.info_file}' '${self.input.name}')
        ssh-keygen -R "$IP" > /dev/null 2>&1 || true   # forget the old server's SSH key
      fi
      multipass delete --purge '${self.input.name}'
      rm -f '${self.input.info_file}'
    EOT
    interpreter = ["/bin/bash", "-c"]
  }
}

# The code used to build a single VM (no for_each). These tell Terraform that the VM it
# already built is now the "api-server-2" entry, so it renames it in state instead of
# deleting and rebuilding it.
moved {
  from = local_file.cloud_init
  to   = local_file.cloud_init["api-server-2"]
}

moved {
  from = terraform_data.vm
  to   = terraform_data.vm["api-server-2"]
}

# Read back what Multipass reports about each VM (written by the create step above).
# depends_on makes Terraform wait until the VM exists before reading.
data "local_file" "vm_info" {
  for_each = local.all_vms

  filename   = terraform_data.vm[each.key].output.info_file
  depends_on = [terraform_data.vm]
}

# The load balancer's server list (deploy/lb/nginx-lb.conf includes it), rebuilt from the VMs'
# current IPs. A VM is taken out of rotation for 10s after 2 failed requests (passive health check).
resource "local_file" "lb_upstreams" {
  # In its own folder: the load balancer mounts the folder, not the file. Terraform writes a new
  # file on every change, and a single-file Docker mount would keep showing the old one.
  filename        = "${local.rendered_dir}/lb/upstreams.conf"
  file_permission = "0644"
  content         = <<-EOT
    # Generated by deploy/terraform/vm. Don't edit: run terraform apply instead.
    upstream api_servers {
      # Shared memory: nginx runs one worker process per CPU, and without a zone each worker
      # keeps its own turn counter and its own list of failed servers.
      zone api_servers 64k;
    ${local.lb_server_lines}
    }

    upstream api_servers_sticky {
      zone api_servers_sticky 64k;
      ip_hash;
    ${local.lb_server_lines}
    }
  EOT
}

locals {
  # name => current IP, as Multipass reported it when the VM was created
  vm_ips = {
    for name in keys(local.all_vms) :
    name => jsondecode(data.local_file.vm_info[name].content).info[name].ipv4[0]
  }

  # Only the web API servers: dub workers get no web traffic
  lb_server_lines = join("\n", [
    for name in local.api_names :
    "  server ${local.vm_ips[name]}:80 max_fails=2 fail_timeout=10s; # ${name}"
  ])
}

# Ansible's server list ("inventory"), used by deploy/ansible. Like the load balancer's list, it's
# generated here because the IPs change whenever a VM is rebuilt.
resource "local_file" "ansible_inventory" {
  filename        = "${local.rendered_dir}/ansible/hosts.yml"
  file_permission = "0644"
  # Two groups: api_servers (web) and dub_workers. bootstrap.yml covers both, dub-worker.yml only workers.
  content = yamlencode({
    all = {
      vars = {
        ansible_user                 = "ubuntu"
        ansible_ssh_private_key_file = "~/.ssh/fb-practice"
      }
    }
    api_servers = {
      hosts = { for name in local.api_names : name => { ansible_host = local.vm_ips[name], runner_label = var.vms[name] } }
    }
    dub_workers = {
      hosts = { for name in local.worker_names : name => { ansible_host = local.vm_ips[name], runner_label = var.dub_workers[name] } }
    }
  })
}

output "vms" {
  description = "Per VM: IP (as recorded when it was created; changes when it's rebuilt), SSH and bootstrap commands."
  value = {
    for name, vm in local.all_vms : name => {
      role      = vm.role
      ipv4      = local.vm_ips[name]
      ssh       = "ssh -i ~/.ssh/fb-practice ubuntu@${local.vm_ips[name]}"
      bootstrap = vm.role == "dub-worker" ? "cd deploy/ansible && ansible-playbook bootstrap.yml dub-worker.yml --limit ${name}" : "cd deploy/ansible && ansible-playbook bootstrap.yml --limit ${name}"
    }
  }
}
