# Certificate, DNS records, and www redirect. The CloudFront distribution is not managed
# here; its settings are listed in the README.
locals {
  zone_id = "Z05879072K1WCDQC6QF69"
  names   = ["be-fierce.com", "www.be-fierce.com"]
}

resource "aws_acm_certificate" "site" {
  domain_name               = local.names[0]
  subject_alternative_names = [local.names[1]]
  validation_method         = "DNS"

  lifecycle {
    create_before_destroy = true
    prevent_destroy       = true
  }
}

# AWS needs these records every time it renews the certificate. Do not remove them.
resource "aws_route53_record" "certificate" {
  for_each = toset(local.names)

  zone_id = local.zone_id
  name    = one([for o in aws_acm_certificate.site.domain_validation_options : o.resource_record_name if o.domain_name == each.key])
  type    = one([for o in aws_acm_certificate.site.domain_validation_options : o.resource_record_type if o.domain_name == each.key])
  records = [one([for o in aws_acm_certificate.site.domain_validation_options : o.resource_record_value if o.domain_name == each.key])]
  ttl     = 300

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_acm_certificate_validation" "site" {
  certificate_arn         = aws_acm_certificate.site.arn
  validation_record_fqdns = [for r in aws_route53_record.certificate : r.fqdn]
}

# www already has an IPv4 record.
resource "aws_route53_record" "www_ipv6" {
  zone_id = local.zone_id
  name    = local.names[1]
  type    = "AAAA"

  alias {
    name                   = "d2pid9k1u13edx.cloudfront.net"
    zone_id                = "Z2FDTNDATAQYW2" # CloudFront's zone ID for all alias records
    evaluate_target_health = false
  }
}

resource "aws_cloudfront_function" "www_redirect" {
  name    = "be-fierce-com-www-redirect"
  runtime = "cloudfront-js-2.0"
  comment = "Redirect www.be-fierce.com to be-fierce.com"
  publish = true
  code    = file("${path.module}/www-redirect.js")
}

output "certificate_arn" {
  value = aws_acm_certificate_validation.site.certificate_arn
}

output "www_redirect_arn" {
  value = aws_cloudfront_function.www_redirect.arn
}
