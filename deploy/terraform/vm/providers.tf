# The "cloud" for this folder is Multipass on this laptop. (deploy/terraform/local is a different
# "cloud", LocalStack, so it lives in its own folder with its own state.)
#
# On real AWS this file would hold the aws provider, and main.tf would use aws_instance with
# user_data = the same cloud-init template.
#
# Why there's no Multipass provider: the community one (larstobi/multipass 1.4.3) breaks on
# Multipass 1.17+. It reads the VM name from "Launched: api-server-2 in zone1" and then looks
# for a VM called "api-server-2 in zone1". So main.tf drives the multipass CLI itself, using
# Terraform's built-in terraform_data resource.
terraform {
  required_version = ">= 1.6"

  required_providers {
    # Writes the rendered cloud-init file, and reads back the VM's details.
    local = {
      source  = "hashicorp/local"
      version = "~> 2.9"
    }
  }
}
