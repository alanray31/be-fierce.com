# These resources were created through the AWS API on 2026-12-10 to match mail.tf and
# alerts.tf before Terraform could run. The next plan imports them instead of recreating
# them. Remove this file after a successful apply.
locals {
  mail_bucket_import = "be-fierce-mail-856551316572-us-east-1"
}

import {
  to = aws_s3_bucket.mail
  id = local.mail_bucket_import
}

import {
  to = aws_s3_bucket_versioning.mail
  id = local.mail_bucket_import
}

import {
  to = aws_s3_bucket_public_access_block.mail
  id = local.mail_bucket_import
}

import {
  to = aws_s3_bucket_ownership_controls.mail
  id = local.mail_bucket_import
}

import {
  to = aws_s3_bucket_server_side_encryption_configuration.mail
  id = local.mail_bucket_import
}

import {
  to = aws_s3_bucket_lifecycle_configuration.mail
  id = local.mail_bucket_import
}

import {
  to = aws_s3_bucket_policy.mail
  id = local.mail_bucket_import
}

import {
  to = aws_cloudwatch_log_group.mail
  id = "/aws/lambda/be-fierce-mail-forwarder"
}

import {
  to = aws_iam_role.mail_forwarder
  id = "be-fierce-mail-forwarder"
}

import {
  to = aws_iam_role_policy.mail_forwarder
  id = "be-fierce-mail-forwarder:forward-mail"
}

import {
  to = aws_lambda_function.mail_forwarder
  id = "be-fierce-mail-forwarder"
}

import {
  to = aws_lambda_permission.ses
  id = "be-fierce-mail-forwarder/AllowSESInvoke"
}

import {
  to = aws_ses_receipt_rule.fiercefam
  id = "Alertparse:fiercefam-forward"
}

import {
  to = aws_route53_record.mx
  id = "Z05879072K1WCDQC6QF69_be-fierce.com_MX"
}

import {
  to = aws_route53_record.dmarc
  id = "Z05879072K1WCDQC6QF69__dmarc.be-fierce.com_TXT"
}

import {
  to = aws_acm_certificate.alerts
  id = "arn:aws:acm:us-east-1:856551316572:certificate/16c98e46-9113-4785-910e-7f294f1b26c8"
}

import {
  to = aws_route53_record.alerts_certificate
  id = "Z05879072K1WCDQC6QF69__b805782ba8b725d27397dfd92756061b.alerts.be-fierce.com_CNAME"
}

import {
  to = aws_route53_record.alerts["A"]
  id = "Z05879072K1WCDQC6QF69_alerts.be-fierce.com_A"
}

import {
  to = aws_route53_record.alerts["AAAA"]
  id = "Z05879072K1WCDQC6QF69_alerts.be-fierce.com_AAAA"
}

import {
  to = aws_secretsmanager_secret.app
  id = "arn:aws:secretsmanager:us-east-1:856551316572:secret:be-fierce/app-Mhfzjz"
}

import {
  to = aws_cloudwatch_log_group.app
  id = "/aws/lambda/be-fierce-app-api"
}

import {
  to = aws_iam_role.app_api
  id = "be-fierce-app-api"
}

import {
  to = aws_iam_role_policy.app_api
  id = "be-fierce-app-api:app-api"
}

import {
  to = aws_lambda_function.app_api
  id = "be-fierce-app-api"
}

import {
  to = aws_lambda_function_url.app_api
  id = "be-fierce-app-api"
}

import {
  to = aws_lambda_permission.app_url
  id = "be-fierce-app-api/PublicFunctionUrl"
}

import {
  to = aws_lambda_permission.app_url_invoke
  id = "be-fierce-app-api/PublicFunctionUrlInvoke"
}
