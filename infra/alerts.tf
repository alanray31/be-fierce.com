# alerts.be-fierce.com: the NFL Predictor email alerts sign-up, served by the Windows
# Server lab's CloudFront distribution (alanray31/windows-server-2022-lab).
#
# Apply this first. Then set site_domain_name and site_certificate_arn in the lab and
# apply it, so CloudFront accepts the name. Until then the name returns a CloudFront error.
locals {
  alerts_name       = "alerts.be-fierce.com"
  alerts_cloudfront = "d2370yoijdsyc7.cloudfront.net"
}

resource "aws_acm_certificate" "alerts" {
  domain_name       = local.alerts_name
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

# AWS needs this record every time it renews the certificate. Do not remove it.
resource "aws_route53_record" "alerts_certificate" {
  zone_id = local.zone_id
  name    = one(aws_acm_certificate.alerts.domain_validation_options).resource_record_name
  type    = one(aws_acm_certificate.alerts.domain_validation_options).resource_record_type
  records = [one(aws_acm_certificate.alerts.domain_validation_options).resource_record_value]
  ttl     = 300
}

resource "aws_acm_certificate_validation" "alerts" {
  certificate_arn         = aws_acm_certificate.alerts.arn
  validation_record_fqdns = [aws_route53_record.alerts_certificate.fqdn]
}

resource "aws_route53_record" "alerts" {
  for_each = toset(["A", "AAAA"])

  zone_id = local.zone_id
  name    = local.alerts_name
  type    = each.key

  alias {
    name                   = local.alerts_cloudfront
    zone_id                = "Z2FDTNDATAQYW2" # CloudFront's zone ID for all alias records
    evaluate_target_health = false
  }
}

output "alerts_certificate_arn" {
  description = "Set as site_certificate_arn in the Windows Server lab."
  value       = aws_acm_certificate_validation.alerts.certificate_arn
}
