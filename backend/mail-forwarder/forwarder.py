"""Forward mail received by SES for be-fierce.com addresses.

SES stores each message in S3, then calls this function. The message is re-sent
from the receiving address (SES only sends from verified identities), with the
original sender in Reply-To so replies go back to them.
"""
import email
import email.policy
import email.utils
import json
import logging
import os

log = logging.getLogger()
log.setLevel(logging.INFO)

_clients = {}


def client(name):
    if name not in _clients:
        import boto3  # in the Lambda runtime; imported late so tests need no AWS SDK
        _clients[name] = boto3.client(name)
    return _clients[name]


def config():
    routes = json.loads(os.environ["FORWARD_MAP"])
    return os.environ["MAIL_BUCKET"], os.environ["MAIL_PREFIX"], {k.lower(): v for k, v in routes.items()}

# Headers that would break SES sending or DKIM/DMARC alignment after rewriting.
DROP = ("DKIM-Signature", "Return-Path", "Sender", "Message-ID", "Reply-To", "From",
        "X-SES-Receipt", "X-SES-DKIM-Signature", "Authentication-Results", "Received-SPF")


def rewrite(raw: bytes, mailbox: str, label: str) -> bytes:
    msg = email.message_from_bytes(raw, policy=email.policy.SMTP)
    original_from = msg.get("From", "")
    reply_to = msg.get("Reply-To") or original_from
    name, addr = email.utils.parseaddr(original_from)
    for h in DROP:
        del msg[h]
    shown = name or addr or "Unknown sender"
    msg["From"] = email.utils.formataddr((f"{shown} via {label}", mailbox))
    if reply_to:
        msg["Reply-To"] = reply_to
    msg["X-Original-From"] = original_from
    return msg.as_bytes()


def handler(event, context):
    bucket, prefix, routes = config()
    sent = 0
    for record in event.get("Records", []):
        mail = record["ses"]["mail"]
        receipt = record["ses"]["receipt"]
        verdicts = {k: receipt.get(k, {}).get("status") for k in ("spamVerdict", "virusVerdict")}
        if "FAIL" in verdicts.values():
            log.warning("Dropped %s: %s", mail["messageId"], verdicts)
            continue
        raw = client("s3").get_object(Bucket=bucket, Key=prefix + mail["messageId"])["Body"].read()
        for rcpt in receipt.get("recipients", []):
            route = routes.get(rcpt.lower())
            if not route:
                continue
            mailbox = rcpt.lower()  # matches the IAM sender condition exactly
            body = rewrite(raw, mailbox, route["label"])
            resp = client("sesv2").send_email(
                FromEmailAddress=mailbox,
                Destination={"ToAddresses": route["to"]},
                Content={"Raw": {"Data": body}},
            )
            sent += 1
            log.info("Forwarded %s for %s -> %s as %s", mail["messageId"], mailbox, route["to"], resp["MessageId"])
    return {"forwarded": sent}
