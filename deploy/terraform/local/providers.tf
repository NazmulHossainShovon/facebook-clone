# Which tools Terraform needs, and where "AWS" is.
# This folder targets LocalStack. A real-AWS version would keep main.tf as-is and
# replace only this file (no endpoints, no fake keys).

terraform {
  required_version = ">= 1.6"

  required_providers {
    # The "provider" is the plugin that knows how to talk to AWS.
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

provider "aws" {
  region = "us-east-1"

  # LocalStack accepts any keys
  access_key = "test"
  secret_key = "test"

  # Don't try to check these fake keys or look up the account with real AWS
  skip_credentials_validation = true
  skip_metadata_api_check     = true
  skip_requesting_account_id  = true

  # Same idea as forcePathStyle in the app: bucket name in the path, not the hostname
  s3_use_path_style = true

  # Send every AWS call to LocalStack (the same thing AWS_ENDPOINT_URL does for the app)
  endpoints {
    s3  = "http://localhost:4566"
    ses = "http://localhost:4566"
    iam = "http://localhost:4566"
    sts = "http://localhost:4566"
  }
}
