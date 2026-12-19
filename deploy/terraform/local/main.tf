# What should exist in AWS. Terraform compares this with what actually exists
# and creates, changes or deletes things until they match.

variable "uploads_bucket_name" {
  description = "S3 bucket the backend stores uploads in (AWS_S3_BUCKET)"
  type        = string
  default     = "fb-clone-uploads"
}

# The bucket itself
resource "aws_s3_bucket" "uploads" {
  bucket = var.uploads_bucket_name

  tags = {
    project     = "facebook-clone"
    environment = "local"
    managed_by  = "terraform"
  }
}

# Uploads should never be readable by anyone on the internet by default
resource "aws_s3_bucket_public_access_block" "uploads" {
  bucket = aws_s3_bucket.uploads.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# Printed after "terraform apply": handy values to copy into the app's settings
output "uploads_bucket_name" {
  value = aws_s3_bucket.uploads.bucket
}
