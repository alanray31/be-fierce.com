# Creates only the resources defined in this folder. The live website, APIs,
# tables, and DNS are not managed here.
terraform {
  required_version = ">= 1.11, < 2.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  backend "s3" {
    bucket              = "tfstate-856551316572-us-east-1"
    key                 = "be-fierce.com/terraform.tfstate"
    region              = "us-east-1"
    encrypt             = true
    use_lockfile        = true
    allowed_account_ids = ["856551316572"]
  }
}

provider "aws" {
  region              = "us-east-1"
  allowed_account_ids = [local.account]

  default_tags {
    tags = {
      ManagedBy = "terraform"
      Project   = "be-fierce.com"
    }
  }
}

locals {
  account      = "856551316572"
  site_bucket  = "arn:aws:s3:::be-fierce.com"
  distribution = "arn:aws:cloudfront::${local.account}:distribution/E6YH1B970LP8F"
  functions    = [for f in jsondecode(file("${path.module}/../deploy.json")).functions : "arn:aws:lambda:us-east-1:${local.account}:function:${f.name}"]
}

data "aws_iam_policy_document" "trust" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = ["arn:aws:iam::${local.account}:oidc-provider/token.actions.githubusercontent.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    # This exact repository, by permanent ID, and only its main branch.
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = ["repo:alanray31@120446926/be-fierce.com@1478602488:ref:refs/heads/main"]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:job_workflow_ref"
      values   = ["alanray31/be-fierce.com/.github/workflows/deploy.yml@refs/heads/main"]
    }
  }
}

# No delete, IAM, database, or secret permissions.
data "aws_iam_policy_document" "deploy" {
  statement {
    sid       = "ListSite"
    actions   = ["s3:ListBucket"]
    resources = [local.site_bucket]
  }

  statement {
    sid       = "UpdateSite"
    actions   = ["s3:GetObject", "s3:PutObject"]
    resources = ["${local.site_bucket}/*"]
  }

  # The NFL Lambda updates this file every hour.
  statement {
    sid       = "ProtectLiveData"
    effect    = "Deny"
    actions   = ["s3:PutObject"]
    resources = ["${local.site_bucket}/nfl/data.json"]
  }

  statement {
    sid       = "RefreshCache"
    actions   = ["cloudfront:CreateInvalidation", "cloudfront:GetInvalidation"]
    resources = [local.distribution]
  }

  statement {
    sid = "UpdateFunctionCode"
    actions = [
      "lambda:GetFunction",
      "lambda:GetFunctionConfiguration",
      "lambda:PublishVersion",
      "lambda:UpdateFunctionCode",
    ]
    resources = local.functions
  }
}

resource "aws_iam_role" "deploy" {
  name                 = "be-fierce.com-github-deploy"
  description          = "GitHub Actions deployment role for alanray31/be-fierce.com"
  assume_role_policy   = data.aws_iam_policy_document.trust.json
  max_session_duration = 3600

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_iam_role_policy" "deploy" {
  name   = "Deploy"
  role   = aws_iam_role.deploy.id
  policy = data.aws_iam_policy_document.deploy.json
}

output "deploy_role_arn" {
  value = aws_iam_role.deploy.arn
}
