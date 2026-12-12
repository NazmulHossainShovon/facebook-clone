# One "EC2 instance": a Multipass VM built from deploy/cloud-init/api-server.yaml.tftpl.
#
#   terraform plan -out=vm.tfplan && terraform apply vm.tfplan   # create (about 4-5 minutes)
#   terraform destroy                                            # delete it for good
#
# Secrets (the app's .env, the runner token) are NOT handled here; see README.md.

variable "name" {
  description = "VM name (like an EC2 Name tag)."
  type        = string
  default     = "api-server-2"
}

variable "cpus" {
  type    = number
  default = 2
}

variable "memory" {
  description = "RAM for the VM. 2G is about an AWS t3.small."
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

  cloud_init = templatefile("${local.repo_root}/deploy/cloud-init/api-server.yaml.tftpl", {
    ssh_public_key = trimspace(file(pathexpand(var.ssh_public_key_path)))
    nginx_conf     = file("${local.repo_root}/deploy/nginx/facebook-clone.conf")
  })
}

# Multipass only accepts a file path for cloud-init. It's a snap and can't read /tmp,
# so the file goes inside the project (git-ignored: it's generated).
resource "local_file" "cloud_init" {
  filename        = "${local.rendered_dir}/${var.name}.cloud-init.yaml"
  content         = local.cloud_init
  file_permission = "0644"
}

# The VM. terraform_data is Terraform's built-in "a thing with a lifecycle" resource:
# the create provisioner runs `multipass launch`, the destroy provisioner `multipass delete`.
resource "terraform_data" "vm" {
  # Everything that defines the VM. If any of it changes, including the cloud-init content,
  # Terraform replaces the VM (destroy, then create). cloud-init only runs on the first boot,
  # so a changed setup means a new server: rebuild it, don't patch it by hand.
  triggers_replace = {
    name           = var.name
    image          = var.image
    cpus           = var.cpus
    memory         = var.memory
    disk           = var.disk
    cloud_init_sha = local_file.cloud_init.content_sha256
  }

  # Saved in state so the destroy step (which may only use `self`) knows what to delete.
  input = {
    name       = var.name
    cloud_init = local_file.cloud_init.filename
    info_file  = "${local.rendered_dir}/${var.name}.info.json"
  }

  provisioner "local-exec" {
    command     = <<-EOT
      set -eu
      multipass launch '${var.image}' --name '${var.name}' --cpus ${var.cpus} \
        --memory '${var.memory}' --disk '${var.disk}' \
        --cloud-init '${local_file.cloud_init.filename}' --timeout 900
      multipass info '${var.name}' --format json > '${self.input.info_file}'
    EOT
    interpreter = ["/bin/bash", "-c"]
  }

  provisioner "local-exec" {
    when        = destroy
    command     = "multipass delete --purge '${self.input.name}' && rm -f '${self.input.info_file}'"
    interpreter = ["/bin/bash", "-c"]
  }
}

# Read back what Multipass reports about the VM (written by the create step above).
# depends_on makes Terraform wait until the VM exists before reading.
data "local_file" "vm_info" {
  filename   = terraform_data.vm.output.info_file
  depends_on = [terraform_data.vm]
}

locals {
  vm_info = jsondecode(data.local_file.vm_info.content).info[var.name]
}

output "name" {
  value = var.name
}

output "ipv4" {
  description = "As recorded when the VM was created. Changes every time it's recreated."
  value       = local.vm_info.ipv4[0]
}

output "ssh" {
  value = "ssh -i ~/.ssh/fb-practice ubuntu@${local.vm_info.ipv4[0]}"
}
