# fiercefam@be-fierce.com: SES receives the mail, stores it in S3, and a Lambda function
# forwards it. SES can only send from verified identities, so forwarded mail comes from
# the receiving address, with the original sender in Reply-To.
#
# Build the function package first: python3 scripts/package_mail_forwarder.py
#
# The receipt rule set "Alertparse" and its catch-all rule "Alertdump" existed before this
# file and are not managed here. The new rule goes first and stops the rule set, so
# forwarded mail is not also stored by Alertdump.
locals {
  mail_bucket   = "be-fierce-mail-${local.account}-us-east-1"
  mail_prefix   = "inbound/fiercefam/"
  mail_function = "be-fierce-mail-forwarder"
  mail_rule_set = "Alertparse"
  mail_rule     = "fiercefam-forward"
  mail_rule_arn = "arn:aws:ses:us-east-1:${local.account}:receipt-rule-set/${local.mail_rule_set}:receipt-rule/${local.mail_rule}"
  mail_source   = "${path.module}/../backend/mail-forwarder"

  # Changes when any source file changes, so the package is read only when applying.
  mail_source_hash = sha256(join("", [for f in sort(fileset(local.mail_source, "*.py")) : filesha256("${local.mail_source}/${f}")]))

  # Receiving address => forwarding targets. Addresses are matched in lower case.
  mail_routes = {
    "fiercefam@be-fierce.com" = {
      label = "FierceFam"
      to    = ["flemingfamily0913@gmail.com"]
    }
    "support@be-fierce.com" = {
      label = "Fierce Baller support"
      to    = ["flemingfamily0913@gmail.com"]
    }
  }
}

# --- Storage for received mail ---------------------------------------------------------

resource "aws_s3_bucket" "mail" {
  bucket = local.mail_bucket
}

resource "aws_s3_bucket_versioning" "mail" {
  bucket = aws_s3_bucket.mail.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_public_access_block" "mail" {
  bucket                  = aws_s3_bucket.mail.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "mail" {
  bucket = aws_s3_bucket.mail.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "mail" {
  bucket = aws_s3_bucket.mail.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
    bucket_key_enabled = true
  }
}

# Received mail is only needed until it is forwarded.
resource "aws_s3_bucket_lifecycle_configuration" "mail" {
  bucket = aws_s3_bucket.mail.id
  rule {
    id     = "expire-inbound-30d"
    status = "Enabled"
    filter {
      prefix = "inbound/"
    }
    expiration {
      days = 30
    }
    noncurrent_version_expiration {
      noncurrent_days = 1
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }

  depends_on = [aws_s3_bucket_versioning.mail]
}

data "aws_iam_policy_document" "mail_bucket" {
  statement {
    sid       = "AllowSESPuts"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.mail.arn}/inbound/*"]
    principals {
      type        = "Service"
      identifiers = ["ses.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceAccount"
      values   = [local.account]
    }
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [local.mail_rule_arn]
    }
  }

  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.mail.arn, "${aws_s3_bucket.mail.arn}/*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "mail" {
  bucket = aws_s3_bucket.mail.id
  policy = data.aws_iam_policy_document.mail_bucket.json

  depends_on = [aws_s3_bucket_public_access_block.mail]
}

# --- Forwarding function -----------------------------------------------------------------

resource "aws_cloudwatch_log_group" "mail" {
  name              = "/aws/lambda/${local.mail_function}"
  retention_in_days = 30
}

data "aws_iam_policy_document" "mail_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account]
    }
  }
}

# Read stored mail, send only as the forwarding addresses, and write its own logs.
data "aws_iam_policy_document" "mail_forwarder" {
  statement {
    sid       = "ReadInboundMail"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.mail.arn}/${local.mail_prefix}*"]
  }

  statement {
    sid       = "SendAsForwardingAddresses"
    actions   = ["ses:SendEmail", "ses:SendRawEmail"]
    resources = ["arn:aws:ses:us-east-1:${local.account}:identity/be-fierce.com"]
    condition {
      test     = "StringEquals"
      variable = "ses:FromAddress"
      values   = keys(local.mail_routes)
    }
  }

  statement {
    sid       = "WriteLogs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.mail.arn}:*"]
  }
}

resource "aws_iam_role" "mail_forwarder" {
  name               = local.mail_function
  description        = "Forwards be-fierce.com mail received by SES"
  assume_role_policy = data.aws_iam_policy_document.mail_trust.json
}

resource "aws_iam_role_policy" "mail_forwarder" {
  name   = "forward-mail"
  role   = aws_iam_role.mail_forwarder.id
  policy = data.aws_iam_policy_document.mail_forwarder.json
}

resource "aws_lambda_function" "mail_forwarder" {
  function_name    = local.mail_function
  description      = "Forwards be-fierce.com mail received by SES"
  role             = aws_iam_role.mail_forwarder.arn
  runtime          = "python3.13"
  architectures    = ["arm64"]
  handler          = "forwarder.handler"
  filename         = "${path.module}/build/mail-forwarder.zip"
  source_code_hash = local.mail_source_hash
  timeout          = 30
  memory_size      = 256

  environment {
    variables = {
      MAIL_BUCKET = aws_s3_bucket.mail.id
      MAIL_PREFIX = local.mail_prefix
      FORWARD_MAP = jsonencode(local.mail_routes)
    }
  }

  depends_on = [aws_cloudwatch_log_group.mail, aws_iam_role_policy.mail_forwarder]
}

resource "aws_lambda_permission" "ses" {
  statement_id   = "AllowSESInvoke"
  action         = "lambda:InvokeFunction"
  function_name  = aws_lambda_function.mail_forwarder.function_name
  principal      = "ses.amazonaws.com"
  source_account = local.account
  source_arn     = local.mail_rule_arn
}

# --- Receiving ---------------------------------------------------------------------------

resource "aws_ses_receipt_rule" "fiercefam" {
  name          = local.mail_rule
  rule_set_name = local.mail_rule_set
  recipients    = keys(local.mail_routes)
  enabled       = true
  scan_enabled  = true
  tls_policy    = "Optional"

  s3_action {
    position          = 1
    bucket_name       = aws_s3_bucket.mail.id
    object_key_prefix = local.mail_prefix
  }

  lambda_action {
    position        = 2
    function_arn    = aws_lambda_function.mail_forwarder.arn
    invocation_type = "Event"
  }

  stop_action {
    position = 3
    scope    = "RuleSet"
  }

  depends_on = [aws_s3_bucket_policy.mail, aws_lambda_permission.ses]
}

# be-fierce.com had no MX record, so no mail was being received before this.
resource "aws_route53_record" "mx" {
  zone_id = local.zone_id
  name    = "be-fierce.com"
  type    = "MX"
  ttl     = 300
  records = ["10 inbound-smtp.us-east-1.amazonaws.com"]
}

# Monitor-only DMARC. SES signs be-fierce.com mail with DKIM, so forwarded mail aligns.
resource "aws_route53_record" "dmarc" {
  zone_id = local.zone_id
  name    = "_dmarc.be-fierce.com"
  type    = "TXT"
  ttl     = 300
  records = ["v=DMARC1; p=none"]
}

output "mail_forwarding" {
  value = { for addr, r in local.mail_routes : addr => r.to }
}
