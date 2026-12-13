# The "EC2 instances": one Multipass VM per entry in var.vms, all built from the same recipe,
# deploy/cloud-init/api-server.yaml.tftpl.
#
#   terraform plan -out=vm.tfplan && terraform apply vm.tfplan   # create (about 4-5 minutes per VM)
#   terraform destroy                                            # delete them all for good
#   terraform destroy -target='terraform_data.vm["api-server-2"]'  # delete just one
#
# Secrets (the app's .env, the runner token) are NOT handled here: run the bootstrap
# command from the `vms` output after a VM is created. See README.md.

variable "vms" {
  description = "VM name => its GitHub runner label. Add a line to add a server."
  type        = map(string)
  default = {
    "api-server"   = "vm-1"
    "api-server-2" = "vm-2"
  }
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
  for_each = var.vms

  filename        = "${local.rendered_dir}/${each.key}.cloud-init.yaml"
  content         = local.cloud_init
  file_permission = "0644"
}

# The VMs. terraform_data is Terraform's built-in "a thing with a lifecycle" resource:
# the create provisioner runs `multipass launch`, the destroy provisioner `multipass delete`.
resource "terraform_data" "vm" {
  for_each = var.vms

  # Everything that defines a VM. If any of it changes, including the cloud-init content,
  # Terraform replaces that VM (destroy, then create). cloud-init only runs on the first boot,
  # so a changed setup means a new server: rebuild it, don't patch it by hand.
  triggers_replace = {
    name           = each.key
    image          = var.image
    cpus           = var.cpus
    memory         = var.memory
    disk           = var.disk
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
        --memory '${var.memory}' --disk '${var.disk}' \
        --cloud-init '${local_file.cloud_init[each.key].filename}' --timeout 900
      multipass info '${each.key}' --format json > '${self.input.info_file}'
    EOT
    interpreter = ["/bin/bash", "-c"]
  }

  provisioner "local-exec" {
    when        = destroy
    command     = "multipass delete --purge '${self.input.name}' && rm -f '${self.input.info_file}'"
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
  for_each = var.vms

  filename   = terraform_data.vm[each.key].output.info_file
  depends_on = [terraform_data.vm]
}

output "vms" {
  description = "Per VM: IP (as recorded when it was created; changes when it's rebuilt), SSH and bootstrap commands."
  value = {
    for name, label in var.vms : name => {
      ipv4      = jsondecode(data.local_file.vm_info[name].content).info[name].ipv4[0]
      ssh       = "ssh -i ~/.ssh/fb-practice ubuntu@${jsondecode(data.local_file.vm_info[name].content).info[name].ipv4[0]}"
      bootstrap = "deploy/scripts/bootstrap-vm.sh ${name} ${label}"
    }
  }
}
