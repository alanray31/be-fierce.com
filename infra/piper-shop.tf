# Piper Sandwich Shop API (be-fierce.com/piper-sandwich/shop/): catalog, Stripe Checkout in TEST mode,
# signed webhooks, inventory and order status. Same pattern as the Fierce Baller app API in app.tf:
# one Lambda behind a function URL, no API Gateway.
#
# Staging only. checkout_mode defaults to "disabled"; set it to "test" to take Stripe test payments.
# The function refuses live Stripe keys and live webhook events in code, so real food sales need a
# reviewed code change after food-business, labeling and fulfillment checks.
#
# The secret holds {"stripe_key": "sk_test_... or rk_test_...", "webhook_secret": "whsec_..."}.
# Add the values in the console; they are never in Terraform or Git. Use a Stripe TEST key, not the
# shared keytouch/prod/stripe live key.
# Build the function package first: python3 scripts/package_piper_shop.py

variable "piper_checkout_mode" {
  description = "disabled (no checkout) or test (Stripe test mode). Live mode is not supported."
  type        = string
  default     = "disabled"

  validation {
    condition     = contains(["disabled", "test"], var.piper_checkout_mode)
    error_message = "piper_checkout_mode must be disabled or test."
  }
}

variable "piper_alarm_topic_arn" {
  description = "Optional existing SNS topic (encrypted with a customer managed key) for Piper shop alarms. Empty means the alarms show in the CloudWatch console only."
  type        = string
  default     = ""
}

locals {
  piper_stage         = "staging"
  piper_function      = "piper-shop-${local.piper_stage}"
  piper_source        = "${path.module}/../backend/piper-shop"
  piper_hash          = sha256(join("", [for f in sort(fileset(local.piper_source, "*.{py,json}")) : filesha256("${local.piper_source}/${f}")]))
  piper_origins       = ["https://be-fierce.com"]
  piper_alarm_actions = var.piper_alarm_topic_arn == "" ? [] : [var.piper_alarm_topic_arn]
}

resource "aws_dynamodb_table" "piper" {
  name         = local.piper_function
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "PK"
  range_key    = "SK"

  attribute {
    name = "PK"
    type = "S"
  }

  attribute {
    name = "SK"
    type = "S"
  }

  ttl {
    attribute_name = "ttl"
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

resource "aws_secretsmanager_secret" "piper" {
  name        = "be-fierce/piper-shop/${local.piper_stage}"
  description = "Piper Sandwich Shop: Stripe TEST key and webhook signing secret (add values in the console)"
}

resource "aws_cloudwatch_log_group" "piper" {
  name              = "/aws/lambda/${local.piper_function}"
  retention_in_days = 30
}

# Least privilege: its own table (items only, no table admin), its own secret, its own logs.
data "aws_iam_policy_document" "piper" {
  statement {
    sid     = "OwnTableItems"
    actions = [
      "dynamodb:GetItem",
      "dynamodb:BatchGetItem",
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:ConditionCheckItem",
    ]
    resources = [aws_dynamodb_table.piper.arn]
  }

  statement {
    sid       = "ReadOwnSecret"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.piper.arn]
  }

  statement {
    sid       = "WriteLogs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.piper.arn}:*"]
  }
}

resource "aws_iam_role" "piper" {
  name               = local.piper_function
  description        = "Piper Sandwich Shop API (${local.piper_stage})"
  assume_role_policy = data.aws_iam_policy_document.app_trust.json
}

resource "aws_iam_role_policy" "piper" {
  name   = "piper-shop"
  role   = aws_iam_role.piper.id
  policy = data.aws_iam_policy_document.piper.json
}

resource "aws_lambda_function" "piper" {
  function_name                  = local.piper_function
  description                    = "Piper Sandwich Shop API (${local.piper_stage}, Stripe test mode only)"
  role                           = aws_iam_role.piper.arn
  runtime                        = "python3.13"
  architectures                  = ["arm64"]
  handler                        = "piper_shop.handler"
  filename                       = "${path.module}/build/piper-shop.zip"
  source_code_hash               = local.piper_hash
  timeout                        = 15
  memory_size                    = 256
  reserved_concurrent_executions = 5

  environment {
    variables = {
      TABLE_NAME    = aws_dynamodb_table.piper.name
      SECRET_ID     = aws_secretsmanager_secret.piper.name
      CHECKOUT_MODE = var.piper_checkout_mode
      SITE_URL      = "https://be-fierce.com"
    }
  }

  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.piper.name
  }

  depends_on = [aws_iam_role_policy.piper]
}

# Public by design: browsers call it and Stripe posts webhooks to it. Checkout prices come from the
# server, webhooks are signature-checked, and every browser route is rate limited per client.
resource "aws_lambda_function_url" "piper" {
  function_name      = aws_lambda_function.piper.function_name
  authorization_type = "NONE"

  cors {
    allow_origins = local.piper_origins
    allow_methods = ["GET", "POST"]
    allow_headers = ["content-type"]
    max_age       = 3600
  }
}

resource "aws_lambda_permission" "piper_url" {
  statement_id           = "PublicFunctionUrl"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.piper.function_name
  principal              = "*"
  function_url_auth_type = "NONE"
}

resource "aws_lambda_permission" "piper_url_invoke" {
  statement_id             = "PublicFunctionUrlInvoke"
  action                   = "lambda:InvokeFunction"
  function_name            = aws_lambda_function.piper.function_name
  principal                = "*"
  invoked_via_function_url = true
}

# ---------- Monitoring ----------

resource "aws_cloudwatch_metric_alarm" "piper_errors" {
  alarm_name          = "${local.piper_function}-errors"
  alarm_description   = "Piper shop API errors (check the log group; logs hold no customer data)"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = aws_lambda_function.piper.function_name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.piper_alarm_actions
}

resource "aws_cloudwatch_metric_alarm" "piper_throttles" {
  alarm_name          = "${local.piper_function}-throttles"
  alarm_description   = "Piper shop API is being throttled (reserved concurrency reached)"
  namespace           = "AWS/Lambda"
  metric_name         = "Throttles"
  dimensions          = { FunctionName = aws_lambda_function.piper.function_name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 5
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.piper_alarm_actions
}

# Orders that were paid after their stock was released need a manual refund.
resource "aws_cloudwatch_log_metric_filter" "piper_refund_needed" {
  name           = "${local.piper_function}-refund-needed"
  log_group_name = aws_cloudwatch_log_group.piper.name
  pattern        = "\"refund needed\""

  metric_transformation {
    name      = "RefundNeeded"
    namespace = "PiperShop"
    value     = "1"
  }
}

resource "aws_cloudwatch_metric_alarm" "piper_refund_needed" {
  alarm_name          = "${local.piper_function}-refund-needed"
  alarm_description   = "A Piper shop order needs a manual refund: run scripts/piper_inventory.py orders --status refund_needed"
  namespace           = "PiperShop"
  metric_name         = "RefundNeeded"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.piper_alarm_actions
}

output "piper_shop_api_url" {
  value = aws_lambda_function_url.piper.function_url
}

output "piper_shop_webhook_url" {
  description = "Add this as a Stripe TEST-mode webhook endpoint for checkout.session.* events"
  value       = "${trimsuffix(aws_lambda_function_url.piper.function_url, "/")}/webhook"
}
