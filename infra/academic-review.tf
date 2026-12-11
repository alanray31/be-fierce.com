locals {
  academic_review_name       = "review.be-fierce.com"
  academic_review_origin     = "https://${local.academic_review_name}"
  academic_review_lambda_arn = "arn:aws:lambda:us-east-1:${local.account}:function:be-fierce-academic-review"
  bref_php84_layer_arn       = "arn:aws:lambda:us-east-1:873528684822:layer:php-84:25"
}

variable "academic_review_cognito_domain_prefix" {
  description = "Unused Cognito hosted-login prefix; confirm regional availability before planning."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{0,62}$", var.academic_review_cognito_domain_prefix))
    error_message = "Use a 1-63 character lowercase Cognito domain prefix."
  }
}

resource "aws_acm_certificate" "academic_review" {
  domain_name       = local.academic_review_name
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
    prevent_destroy       = true
  }
}

resource "aws_route53_record" "academic_review_certificate" {
  for_each = toset([local.academic_review_name])

  zone_id = local.zone_id
  name    = one([for option in aws_acm_certificate.academic_review.domain_validation_options : option.resource_record_name if option.domain_name == each.key])
  type    = one([for option in aws_acm_certificate.academic_review.domain_validation_options : option.resource_record_type if option.domain_name == each.key])
  records = [one([for option in aws_acm_certificate.academic_review.domain_validation_options : option.resource_record_value if option.domain_name == each.key])]
  ttl     = 300

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_acm_certificate_validation" "academic_review" {
  certificate_arn         = aws_acm_certificate.academic_review.arn
  validation_record_fqdns = [for record in aws_route53_record.academic_review_certificate : record.fqdn]
}

resource "aws_cognito_user_pool" "academic_review" {
  name                     = "be-fierce-academic-review"
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]
  mfa_configuration        = "ON"

  software_token_mfa_configuration {
    enabled = true
  }

  password_policy {
    minimum_length                   = 14
    require_lowercase                = true
    require_numbers                  = true
    require_symbols                  = true
    require_uppercase                = true
    temporary_password_validity_days = 3
  }

  admin_create_user_config {
    allow_admin_create_user_only = true
    invite_message_template {
      email_subject = "Your academic review portal invitation"
      email_message = "Your invitation is ready. Username: {username}. Temporary password: {####}. Sign in at https://${var.academic_review_cognito_domain_prefix}.auth.us-east-1.amazoncognito.com/login and change the temporary password. Enroll an authenticator app when prompted."
    }
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_cognito_user_group" "professors" {
  name         = "ShastaCollege-Professors"
  description  = "Verified Shasta College professors invited to the read-only academic portal."
  precedence   = 1
  user_pool_id = aws_cognito_user_pool.academic_review.id

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_cognito_user_pool_domain" "academic_review" {
  domain       = var.academic_review_cognito_domain_prefix
  user_pool_id = aws_cognito_user_pool.academic_review.id

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_cognito_user_pool_client" "academic_review" {
  name                                 = "academic-review-browser"
  user_pool_id                         = aws_cognito_user_pool.academic_review.id
  generate_secret                      = false
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email"]
  supported_identity_providers         = ["COGNITO"]
  callback_urls                        = ["${local.academic_review_origin}/auth/callback"]
  logout_urls                          = ["${local.academic_review_origin}/"]
  prevent_user_existence_errors        = "ENABLED"
  access_token_validity                = 5
  id_token_validity                    = 5
  refresh_token_validity               = 1

  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_iam_role" "academic_review_lambda" {
  name                 = "be-fierce-academic-review-lambda"
  description          = "Execution role for the isolated academic review PHP portal."
  assume_role_policy   = data.aws_iam_policy_document.academic_review_lambda_trust.json
  max_session_duration = 3600

  lifecycle {
    prevent_destroy = true
  }
}

data "aws_iam_policy_document" "academic_review_lambda_trust" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "academic_review_lambda_logs" {
  name = "CloudWatchLogs"
  role = aws_iam_role.academic_review_lambda.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
        "logs:CreateLogStream",
        "logs:PutLogEvents",
      ]
      Resource = "${aws_cloudwatch_log_group.academic_review_lambda.arn}:*"
    }]
  })
}

resource "aws_cloudwatch_log_group" "academic_review_lambda" {
  name              = "/aws/lambda/be-fierce-academic-review"
  retention_in_days = 30

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_lambda_function" "academic_review" {
  function_name    = "be-fierce-academic-review"
  description      = "MFA-protected PHP source and academic review portal."
  role             = aws_iam_role.academic_review_lambda.arn
  runtime          = "provided.al2023"
  handler          = "public/index.php"
  layers           = [local.bref_php84_layer_arn]
  filename         = "${path.module}/../backend/professor-portal.zip"
  source_code_hash = filebase64sha256("${path.module}/../backend/professor-portal.zip")
  memory_size      = 256
  timeout          = 12
  architectures    = ["x86_64"]

  environment {
    variables = {
      BREF_RUNTIME      = "fpm"
      BREF_PING_DISABLE = "1"
      COGNITO_CLIENT_ID = aws_cognito_user_pool_client.academic_review.id
      COGNITO_DOMAIN    = "${var.academic_review_cognito_domain_prefix}.auth.us-east-1.amazoncognito.com"
      PORTAL_URL        = local.academic_review_origin
    }
  }

  lifecycle {
    prevent_destroy = true
    ignore_changes  = [filename, source_code_hash]
  }

  depends_on = [
    aws_cloudwatch_log_group.academic_review_lambda,
    aws_iam_role_policy.academic_review_lambda_logs,
  ]
}

resource "aws_apigatewayv2_api" "academic_review" {
  name                         = "be-fierce-academic-review"
  protocol_type                = "HTTP"
  disable_execute_api_endpoint = true

  cors_configuration {
    allow_headers = ["authorization", "content-type"]
    allow_methods = ["GET", "OPTIONS"]
    allow_origins = [local.academic_review_origin]
    max_age       = 300
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_apigatewayv2_integration" "academic_review" {
  api_id                 = aws_apigatewayv2_api.academic_review.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.academic_review.invoke_arn
  integration_method     = "POST"
  payload_format_version = "2.0"
  timeout_milliseconds   = 10000
}

resource "aws_apigatewayv2_authorizer" "academic_review" {
  api_id          = aws_apigatewayv2_api.academic_review.id
  name            = "professor-cognito-jwt"
  authorizer_type = "JWT"
  identity_sources = [
    "$request.header.Authorization",
  ]

  jwt_configuration {
    audience = [aws_cognito_user_pool_client.academic_review.id]
    issuer   = "https://cognito-idp.us-east-1.amazonaws.com/${aws_cognito_user_pool.academic_review.id}"
  }
}

resource "aws_apigatewayv2_route" "academic_review_public" {
  for_each = toset(["GET /", "GET /auth/callback", "GET /assets/{proxy+}"])

  api_id    = aws_apigatewayv2_api.academic_review.id
  route_key = each.value
  target    = "integrations/${aws_apigatewayv2_integration.academic_review.id}"
}

resource "aws_apigatewayv2_route" "academic_review_private" {
  api_id             = aws_apigatewayv2_api.academic_review.id
  route_key          = "GET /api/{proxy+}"
  target             = "integrations/${aws_apigatewayv2_integration.academic_review.id}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.academic_review.id
}

resource "aws_cloudwatch_log_group" "academic_review_api" {
  name              = "/aws/apigateway/be-fierce-academic-review"
  retention_in_days = 30

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_apigatewayv2_stage" "academic_review" {
  api_id      = aws_apigatewayv2_api.academic_review.id
  name        = "$default"
  auto_deploy = true

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.academic_review_api.arn
    format          = "$context.requestId $context.routeKey $context.status"
  }

  default_route_settings {
    detailed_metrics_enabled = false
    throttling_burst_limit   = 20
    throttling_rate_limit    = 10
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_lambda_permission" "academic_review_api" {
  statement_id  = "AllowAcademicReviewHttpApi"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.academic_review.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.academic_review.execution_arn}/*/*"

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_apigatewayv2_domain_name" "academic_review" {
  domain_name = local.academic_review_name

  domain_name_configuration {
    certificate_arn = aws_acm_certificate_validation.academic_review.certificate_arn
    endpoint_type   = "REGIONAL"
    security_policy = "TLS_1_2"
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_apigatewayv2_api_mapping" "academic_review" {
  api_id      = aws_apigatewayv2_api.academic_review.id
  domain_name = aws_apigatewayv2_domain_name.academic_review.id
  stage       = aws_apigatewayv2_stage.academic_review.id

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_route53_record" "academic_review_ipv4" {
  zone_id = local.zone_id
  name    = local.academic_review_name
  type    = "A"

  alias {
    name                   = aws_apigatewayv2_domain_name.academic_review.domain_name_configuration[0].target_domain_name
    zone_id                = aws_apigatewayv2_domain_name.academic_review.domain_name_configuration[0].hosted_zone_id
    evaluate_target_health = false
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_route53_record" "academic_review_ipv6" {
  zone_id = local.zone_id
  name    = local.academic_review_name
  type    = "AAAA"

  alias {
    name                   = aws_apigatewayv2_domain_name.academic_review.domain_name_configuration[0].target_domain_name
    zone_id                = aws_apigatewayv2_domain_name.academic_review.domain_name_configuration[0].hosted_zone_id
    evaluate_target_health = false
  }

  lifecycle {
    prevent_destroy = true
  }
}

output "academic_review_url" {
  description = "Professor portal endpoint; available only after the reviewed infrastructure plan is applied."
  value       = local.academic_review_origin
}

output "academic_review_cognito_user_pool_id" {
  description = "Dedicated professor portal user pool; no professors are provisioned by this Terraform."
  value       = aws_cognito_user_pool.academic_review.id
}

output "academic_review_cognito_client_id" {
  description = "Public OAuth client ID for the professor portal browser."
  value       = aws_cognito_user_pool_client.academic_review.id
}
