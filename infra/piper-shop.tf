# Piper Sandwich Shop API (be-fierce.com/piper-sandwich/shop): products, Stripe Checkout, webhooks, orders.
#
# Off by default. sales_enabled stays false, so checkout answers "not open yet" until physical food sales
# are approved (labels, safe preparation, storage, delivery). The function refuses live Stripe keys unless
# allow_live_keys is true, so development and staging can only ever use Stripe test mode.
#
# Uses its own secret, be-fierce/piper-shop, with a TEST-mode key and webhook secret. It does not read the
# shared live key keytouch/prod/stripe.
# Build the function package first: python3 scripts/package_piper_shop.py
variable "piper_sales_enabled" {
  description = "Allow checkout. Keep false until food sales are approved for the delivery area."
  type        = bool
  default     = false
}

variable "piper_allow_live_keys" {
  description = "Allow a live Stripe key in be-fierce/piper-shop. Keep false until live payments are approved."
  type        = bool
  default     = false
}

variable "piper_ship_countries" {
  description = "Comma-separated ISO countries Stripe asks a delivery address for. Empty = no address collected."
  type        = string
  default     = ""
}

variable "piper_alarm_email" {
  description = "Email for Piper Shop error alarms (confirm the subscription email). Empty = no email."
  type        = string
  default     = ""
}

locals {
  piper_function    = "be-fierce-piper-shop"
  piper_source      = "${path.module}/../backend/piper-shop"
  piper_source_hash = sha256(join("", [for f in sort(fileset(local.piper_source, "*.py")) : filesha256("${local.piper_source}/${f}")]))
}

resource "aws_secretsmanager_secret" "piper_shop" {
  name        = "be-fierce/piper-shop"
  description = "Piper Sandwich Shop: {\"stripe_secret_key\": \"sk_test_...\", \"stripe_webhook_secret\": \"whsec_...\"} (add values in the console)"
}

resource "aws_dynamodb_table" "piper_shop" {
  name         = "piper-shop"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"

  attribute {
    name = "pk"
    type = "S"
  }

  ttl {
    attribute_name = "expires_at"
    enabled        = true
  }

  point_in_time_recovery {
    enabled = true
  }

  server_side_encryption {
    enabled = true
  }

  deletion_protection_enabled = true
}

resource "aws_cloudwatch_log_group" "piper_shop" {
  name              = "/aws/lambda/${local.piper_function}"
  retention_in_days = 30
}

# Least privilege: its own table, its own secret, its own logs. No access to the live Stripe key.
data "aws_iam_policy_document" "piper_shop" {
  statement {
    sid       = "ShopTable"
    actions   = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:Scan"]
    resources = [aws_dynamodb_table.piper_shop.arn]
  }

  statement {
    sid       = "ReadShopSecret"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.piper_shop.arn]
  }

  statement {
    sid       = "WriteLogs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.piper_shop.arn}:*"]
  }
}

resource "aws_iam_role" "piper_shop" {
  name               = local.piper_function
  description        = "Piper Sandwich Shop API"
  assume_role_policy = data.aws_iam_policy_document.app_trust.json
}

resource "aws_iam_role_policy" "piper_shop" {
  name   = "piper-shop"
  role   = aws_iam_role.piper_shop.id
  policy = data.aws_iam_policy_document.piper_shop.json
}

resource "aws_lambda_function" "piper_shop" {
  function_name    = local.piper_function
  description      = "Piper Sandwich Shop API"
  role             = aws_iam_role.piper_shop.arn
  runtime          = "python3.13"
  architectures    = ["arm64"]
  handler          = "piper_shop.handler"
  filename         = "${path.module}/build/piper-shop.zip"
  source_code_hash = local.piper_source_hash
  timeout          = 15
  memory_size      = 256

  environment {
    variables = {
      TABLE_NAME      = aws_dynamodb_table.piper_shop.name
      SECRET_ID       = aws_secretsmanager_secret.piper_shop.name
      SITE_URL        = "https://be-fierce.com"
      SALES_ENABLED   = tostring(var.piper_sales_enabled)
      ALLOW_LIVE_KEYS = tostring(var.piper_allow_live_keys)
      SHIP_COUNTRIES  = var.piper_ship_countries
      AUTOMATIC_TAX   = "false"
    }
  }

  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.piper_shop.name
  }

  depends_on = [aws_iam_role_policy.piper_shop]
}

# Public by design: browsers call it and Stripe posts webhooks to it. Checkout is rate limited per client
# in the table, prices come only from the table, and webhooks must carry a valid Stripe signature.
resource "aws_lambda_function_url" "piper_shop" {
  function_name      = aws_lambda_function.piper_shop.function_name
  authorization_type = "NONE"

  cors {
    allow_origins = ["https://be-fierce.com"]
    allow_methods = ["GET", "POST"]
    allow_headers = ["content-type"]
    max_age       = 3600
  }
}

resource "aws_lambda_permission" "piper_url" {
  statement_id           = "PublicFunctionUrl"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.piper_shop.function_name
  principal              = "*"
  function_url_auth_type = "NONE"
}

resource "aws_lambda_permission" "piper_url_invoke" {
  statement_id             = "PublicFunctionUrlInvoke"
  action                   = "lambda:InvokeFunction"
  function_name            = aws_lambda_function.piper_shop.function_name
  principal                = "*"
  invoked_via_function_url = true
}

# CloudWatch alarms cannot publish to a topic encrypted with the AWS managed
# alias/aws/sns key, so the alarm topic gets its own key that CloudWatch may use.
data "aws_iam_policy_document" "piper_alarms_key" {
  statement {
    sid       = "AccountAdministersKeyThroughIam"
    actions   = ["kms:*"]
    resources = ["*"]
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${data.aws_caller_identity.piper.account_id}:root"]
    }
  }

  statement {
    sid       = "CloudWatchAlarmsPublish"
    actions   = ["kms:Decrypt", "kms:GenerateDataKey*"]
    resources = ["*"]
    principals {
      type        = "Service"
      identifiers = ["cloudwatch.amazonaws.com"]
    }
  }
}

data "aws_caller_identity" "piper" {}

resource "aws_kms_key" "piper_alarms" {
  description             = "Piper Shop alarm topic"
  enable_key_rotation     = true
  deletion_window_in_days = 7
  policy                  = data.aws_iam_policy_document.piper_alarms_key.json
}

resource "aws_kms_alias" "piper_alarms" {
  name          = "alias/piper-shop-alarms"
  target_key_id = aws_kms_key.piper_alarms.key_id
}

resource "aws_sns_topic" "piper_alarms" {
  name              = "piper-shop-alarms"
  kms_master_key_id = aws_kms_key.piper_alarms.arn
}

resource "aws_sns_topic_subscription" "piper_alarm_email" {
  count     = var.piper_alarm_email == "" ? 0 : 1
  topic_arn = aws_sns_topic.piper_alarms.arn
  protocol  = "email"
  endpoint  = var.piper_alarm_email
}

resource "aws_cloudwatch_metric_alarm" "piper_errors" {
  alarm_name          = "piper-shop-errors"
  alarm_description   = "Piper Shop Lambda errors. Check /aws/lambda/${local.piper_function}."
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = aws_lambda_function.piper_shop.function_name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.piper_alarms.arn]
}

resource "aws_cloudwatch_metric_alarm" "piper_throttles" {
  alarm_name          = "piper-shop-throttles"
  alarm_description   = "Piper Shop Lambda throttled."
  namespace           = "AWS/Lambda"
  metric_name         = "Throttles"
  dimensions          = { FunctionName = aws_lambda_function.piper_shop.function_name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.piper_alarms.arn]
}

output "piper_shop_url" {
  description = "Put this in the piper-api meta tag of site/piper-sandwich/shop/ pages. Stripe webhook = this URL + webhook"
  value       = aws_lambda_function_url.piper_shop.function_url
}
