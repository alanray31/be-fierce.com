"""Fierce Baller app subscriptions: checks Stripe and hands the app a short-lived signed pass.

Stripe is the only record of who has paid; nothing about subscribers is stored here.
Endpoints (Lambda function URL, JSON):
  GET  /health   -> {"configured": bool}
  POST /verify   {"session_id"}  after Stripe Checkout redirects back to the app
  POST /status   {"token"}       refresh a pass, or redeem a restore link
  POST /portal   {"token"}       open the Stripe customer portal
  POST /restore  {"email"}       email a restore link to a subscriber (same answer for everyone)
"""
import base64
import hashlib
import hmac
import json
import logging
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request

log = logging.getLogger()
log.setLevel(logging.INFO)

API = "https://api.stripe.com/v1/"
APP_URL = "https://be-fierce.com/app/"
ACTIVE = ("trialing", "active", "past_due")  # past_due: Stripe is still retrying the card
PASS_SECONDS = 3 * 86400
RESTORE_SECONDS = 1800
EMAIL = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,190}\.[A-Za-z]{2,24}$")
SESSION = re.compile(r"^cs_(live|test)_[A-Za-z0-9]{10,200}$")

_secret = {}
_clients = {}


def client(name):
    if name not in _clients:
        import boto3  # in the Lambda runtime; imported late so tests need no AWS SDK
        _clients[name] = boto3.client(name)
    return _clients[name]


def read_secret(secret_id):
    return client("secretsmanager").get_secret_value(SecretId=secret_id)["SecretString"]


def secret():
    """{"signing_key", "stripe_key"}, cached per container for 5 minutes.

    SECRET_ID holds the signing key (and optionally stripe_key). STRIPE_SECRET_ID, when set, names a
    shared secret with the Stripe key instead: JSON with the field STRIPE_SECRET_FIELD, or a plain string.
    """
    if not _secret or time.time() - _secret.get("_at", 0) > 300:
        values = json.loads(read_secret(os.environ["SECRET_ID"]))
        shared = os.environ.get("STRIPE_SECRET_ID")
        if shared:
            raw = read_secret(shared).strip()
            field = os.environ.get("STRIPE_SECRET_FIELD")
            values["stripe_key"] = json.loads(raw).get(field, "") if field else raw
        _secret.clear()
        _secret.update(values, _at=time.time())
    return _secret


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def unb64(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def sign(claims, key):
    body = b64(json.dumps(claims, separators=(",", ":"), sort_keys=True).encode())
    mac = b64(hmac.new(key.encode(), ("v1." + body).encode(), hashlib.sha256).digest())
    return "v1.%s.%s" % (body, mac)


def unsign(token, key, now=None):
    if not isinstance(token, str) or len(token) > 1000 or token.count(".") != 2:
        return None
    version, body, mac = token.split(".")
    good = b64(hmac.new(key.encode(), (version + "." + body).encode(), hashlib.sha256).digest())
    if version != "v1" or not hmac.compare_digest(good, mac):
        return None
    try:
        claims = json.loads(unb64(body))
    except ValueError:
        return None
    return claims if claims.get("x", 0) > (now or time.time()) else None


def stripe(method, path, key, params=None):
    data = urllib.parse.urlencode(params or {}, doseq=True)
    url = API + path + ("?" + data if method == "GET" and data else "")
    req = urllib.request.Request(url, data=data.encode() if method == "POST" else None, method=method,
                                 headers={"Authorization": "Bearer " + key, "Stripe-Version": "2025-08-27.basil"})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


def subscription_for(customer, key):
    """The customer's best Fierce Baller subscription, or None."""
    subs = stripe("GET", "subscriptions", key, {"customer": customer, "price": os.environ["PRICE_ID"],
                                                 "status": "all", "limit": 10}) or {}
    live = [s for s in subs.get("data", []) if s.get("status") in ACTIVE]
    return max(live, key=lambda s: s.get("created", 0)) if live else None


def grant(customer, sub, key, now=None):
    now = int(now or time.time())
    claims = {"c": customer, "s": sub["status"], "x": now + PASS_SECONDS}
    if sub.get("trial_end"):
        claims["t"] = sub["trial_end"]
    return {"active": True, "status": sub["status"], "trial_end": sub.get("trial_end"),
            "cancel_at_period_end": bool(sub.get("cancel_at_period_end")), "token": sign(claims, key)}


def verify(body, sec):
    sid = body.get("session_id")
    if not isinstance(sid, str) or not SESSION.match(sid):
        return 400, {"error": "bad_session"}
    s = stripe("GET", "checkout/sessions/" + sid, sec["stripe_key"], {"expand[]": "subscription"})
    if not s or s.get("payment_link") != os.environ["PAYMENT_LINK"] or s.get("status") != "complete":
        return 403, {"active": False}
    sub = s.get("subscription") or {}
    if sub.get("status") not in ACTIVE:
        return 200, {"active": False}
    return 200, grant(s["customer"], sub, sec["signing_key"])


def status(body, sec):
    claims = unsign(body.get("token"), sec["signing_key"])
    if not claims or not str(claims.get("c", "")).startswith("cus_"):
        return 401, {"active": False}
    sub = subscription_for(claims["c"], sec["stripe_key"])
    return 200, grant(claims["c"], sub, sec["signing_key"]) if sub else {"active": False}


def portal(body, sec):
    claims = unsign(body.get("token"), sec["signing_key"])
    if not claims or claims.get("r") or not str(claims.get("c", "")).startswith("cus_"):
        return 401, {"error": "sign_in"}
    p = stripe("POST", "billing_portal/sessions", sec["stripe_key"], {"customer": claims["c"], "return_url": APP_URL + "#account"})
    return 200, {"url": p["url"]}


def restore(body, sec):
    email = body.get("email")
    if isinstance(email, str) and EMAIL.match(email.strip()):
        email = email.strip()
        found = stripe("GET", "customers", sec["stripe_key"], {"email": email, "limit": 5}) or {}
        for cust in found.get("data", []):
            if subscription_for(cust["id"], sec["stripe_key"]):
                link = sign({"c": cust["id"], "r": 1, "x": int(time.time()) + RESTORE_SECONDS}, sec["signing_key"])
                send_restore(email, APP_URL + "?restore=" + urllib.parse.quote(link))
                break
    # Same answer either way, so nobody can use this to find out who subscribes.
    return 200, {"ok": True}


def send_restore(email, url):
    client("sesv2").send_email(
        FromEmailAddress="Fierce Baller <no-reply@be-fierce.com>",
        Destination={"ToAddresses": [email]},
        Content={"Simple": {"Subject": {"Data": "Your Fierce Baller sign-in link"},
                            "Body": {"Text": {"Data": "Open this link on your phone to use your Fierce Baller subscription. "
                                                      "It works for 30 minutes:\n\n" + url +
                                                      "\n\nIf you did not ask for this, you can ignore it."}}}})


ROUTES = {"/verify": verify, "/status": status, "/portal": portal, "/restore": restore}


def respond(code, body):
    return {"statusCode": code, "headers": {"Content-Type": "application/json", "Cache-Control": "no-store"},
            "body": json.dumps(body)}


def handler(event, context):
    http = event.get("requestContext", {}).get("http", {})
    path, method = http.get("path", "/"), http.get("method", "GET")
    try:
        if path == "/health" and method == "GET":
            sec = secret()
            return respond(200, {"configured": bool(sec.get("stripe_key"))})
        if method != "POST" or path not in ROUTES:
            return respond(404, {"error": "not_found"})
        raw = event.get("body") or "{}"
        if event.get("isBase64Encoded"):
            raw = base64.b64decode(raw).decode()
        if len(raw) > 2000:
            return respond(413, {"error": "too_large"})
        body = json.loads(raw)
        if not isinstance(body, dict):
            return respond(400, {"error": "bad_request"})
        sec = secret()
        if not sec.get("stripe_key"):
            return respond(503, {"error": "not_configured"})
        code, out = ROUTES[path](body, sec)
        return respond(code, out)
    except ValueError:
        return respond(400, {"error": "bad_request"})
    except Exception:  # never leak details to the app
        log.exception("request failed: %s %s", method, path)
        return respond(502, {"error": "unavailable"})
