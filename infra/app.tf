# Fierce Baller app (be-fierce.com/app): subscription checks for the 7-day trial, then $0.99/month.
# Stripe objects (product, price, payment link, customer portal) are managed in Stripe, not here.
# be-fierce/app holds the pass signing key: {"signing_key": "<random>", "stripe_key": ""}.
# The Stripe key is shared with Keytouch (same Stripe account) and read from keytouch/prod/stripe, which is
# managed with Keytouch, not here. Rotate it there; this function picks up the new key within 5 minutes.
# Build the function package first: python3 scripts/package_app_api.py
locals {
  app_function     = "be-fierce-app-api"
  app_price        = "price_1UlI3S12i1mYVQXhtQwldYv9"
  app_payment_link = "plink_1UlI3d12i1mYVQXh6NNMfsjQ"
  app_source       = "${path.module}/../backend/app-api"
  app_source_hash  = sha256(join("", [for f in sort(fileset(local.app_source, "*.py")) : filesha256("${local.app_source}/${f}")]))
}

resource "aws_secretsmanager_secret" "app" {
  name        = "be-fierce/app"
  description = "Fierce Baller app: token signing key and Stripe restricted key (add stripe_key in the console)"
}

data "aws_secretsmanager_secret" "stripe" {
  name = "keytouch/prod/stripe"
}

resource "aws_cloudwatch_log_group" "app" {
  name              = "/aws/lambda/${local.app_function}"
  retention_in_days = 30
}

data "aws_iam_policy_document" "app_trust" {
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

# Read its own secret and the shared Stripe key, send restore links only as no-reply@be-fierce.com, and write its own logs.
data "aws_iam_policy_document" "app_api" {
  statement {
    sid       = "ReadAppSecret"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_secretsmanager_secret.app.arn]
  }

  statement {
    sid       = "ReadSharedStripeKey"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [data.aws_secretsmanager_secret.stripe.arn]
  }

  statement {
    sid       = "SendRestoreLinks"
    actions   = ["ses:SendEmail"]
    resources = ["arn:aws:ses:us-east-1:${local.account}:identity/be-fierce.com"]
    condition {
      test     = "StringEquals"
      variable = "ses:FromAddress"
      values   = ["no-reply@be-fierce.com"]
    }
  }

  statement {
    sid       = "WriteLogs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.app.arn}:*"]
  }
}

resource "aws_iam_role" "app_api" {
  name               = local.app_function
  description        = "Fierce Baller app subscription checks"
  assume_role_policy = data.aws_iam_policy_document.app_trust.json
}

resource "aws_iam_role_policy" "app_api" {
  name   = "app-api"
  role   = aws_iam_role.app_api.id
  policy = data.aws_iam_policy_document.app_api.json
}

resource "aws_lambda_function" "app_api" {
  function_name    = local.app_function
  description      = "Fierce Baller app subscription checks"
  role             = aws_iam_role.app_api.arn
  runtime          = "python3.13"
  architectures    = ["arm64"]
  handler          = "app_api.handler"
  filename         = "${path.module}/build/app-api.zip"
  source_code_hash = local.app_source_hash
  timeout          = 15
  memory_size      = 256

  environment {
    variables = {
      SECRET_ID           = aws_secretsmanager_secret.app.name
      STRIPE_SECRET_ID    = data.aws_secretsmanager_secret.stripe.name
      STRIPE_SECRET_FIELD = "Stripe_secret_key"
      PRICE_ID            = local.app_price
      PAYMENT_LINK        = local.app_payment_link
    }
  }

  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.app.name
  }

  depends_on = [aws_iam_role_policy.app_api]
}

# Public by design: the app calls it from browsers. Every route checks a Stripe session or a signed pass.
resource "aws_lambda_function_url" "app_api" {
  function_name      = aws_lambda_function.app_api.function_name
  authorization_type = "NONE"

  cors {
    allow_origins = ["https://be-fierce.com"]
    allow_methods = ["GET", "POST"]
    allow_headers = ["content-type"]
    max_age       = 3600
  }
}

resource "aws_lambda_permission" "app_url" {
  statement_id           = "PublicFunctionUrl"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.app_api.function_name
  principal              = "*"
  function_url_auth_type = "NONE"
}

resource "aws_lambda_permission" "app_url_invoke" {
  statement_id             = "PublicFunctionUrlInvoke"
  action                   = "lambda:InvokeFunction"
  function_name            = aws_lambda_function.app_api.function_name
  principal                = "*"
  invoked_via_function_url = true
}

output "app_api_url" {
  value = aws_lambda_function_url.app_api.function_url
}
