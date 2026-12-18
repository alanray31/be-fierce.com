"""Piper Sandwich Shop API: products, Stripe Checkout, webhooks and order status.

Lambda function URL, JSON. Prices and stock live only in DynamoDB; the browser sends ids and quantities.
  GET  /products              -> {"sales_enabled": bool, "products": [{id, status, price_cents, stock}]}
  POST /checkout  {"items": [{"id", "quantity"}]}  -> {"url": "https://checkout.stripe.com/..."}
  POST /webhook               Stripe events, signature verified (Stripe-Signature header)
  GET  /order?session_id=cs_  -> {"status", "order_ref", "items", "total_cents"}  (no customer data)

Safety rails, all on the server:
  * SALES_ENABLED must be "true" or checkout answers 403. Physical food sales stay off until approved.
  * Live Stripe keys are refused unless ALLOW_LIVE_KEYS is "true". Development uses test-mode keys only.
  * Stock is reserved with a conditional write before Stripe is called, and released if the session
    expires, the payment fails or Stripe errors. Webhooks are idempotent through conditional state changes,
    so a replayed or duplicated event never double-counts stock or orders.
  * Nothing about the customer is stored or logged. Stripe keeps the email, address and card.
Administration (prices, stock, refunds) is done with IAM credentials: scripts/piper_shop_admin.py and the
Stripe Dashboard. There is no public admin endpoint.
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
import uuid

log = logging.getLogger()
log.setLevel(logging.INFO)

STRIPE_API = "https://api.stripe.com/v1/"
ID = re.compile(r"^[a-z0-9-]{1,40}$")
SESSION = re.compile(r"^cs_(test|live)_[A-Za-z0-9]{10,200}$")
MAX_LINES = 10
MAX_QTY = 20
MAX_BODY = 4096
SIGNATURE_TOLERANCE = 300
SESSION_SECONDS = 1800  # Stripe's minimum Checkout Session lifetime is 30 minutes
LIMITS = {"checkout": 10, "order": 60, "products": 120}  # requests per minute per client


class ApiError(Exception):
    def __init__(self, status, code, message, **extra):
        super().__init__(message)
        self.status, self.code, self.message, self.extra = status, code, message, extra


# ---------------------------------------------------------------- configuration

_secret = {}


def env(name, default=""):
    return os.environ.get(name, default)


def flag(name):
    return env(name).strip().lower() == "true"


def secret():
    """Stripe keys from Secrets Manager, cached for 5 minutes so rotation is picked up."""
    if not _secret or _secret.get("_at", 0) < time.time() - 300:
        import boto3  # in the Lambda runtime; imported late so tests need no AWS SDK
        value = boto3.client("secretsmanager").get_secret_value(SecretId=env("SECRET_ID"))["SecretString"]
        _secret.clear()
        _secret.update(json.loads(value))
        _secret["_at"] = time.time()
    return _secret


def stripe_key():
    key = secret().get("stripe_secret_key", "")
    live = key.startswith(("sk_live_", "rk_live_"))
    test = key.startswith(("sk_test_", "rk_test_"))
    if not (live or test):
        raise ApiError(503, "not_configured", "Checkout is not configured yet.")
    if live and not flag("ALLOW_LIVE_KEYS"):
        log.error("Refusing a live Stripe key: ALLOW_LIVE_KEYS is not true")
        raise ApiError(503, "not_configured", "Checkout is not configured yet.")
    return key


# ---------------------------------------------------------------- storage

class Store:
    """DynamoDB single table. pk values: product#ID, order#ID, session#CS, pi#PI, event#EVT, rate#HASH#MINUTE."""

    def __init__(self, table=None, client=None):
        self.table = table or env("TABLE_NAME")
        self._client = client

    @property
    def db(self):
        if self._client is None:
            import boto3
            self._client = boto3.client("dynamodb")
        return self._client

    # Products
    def products(self):
        items, start = [], None
        while True:
            kw = {"TableName": self.table, "FilterExpression": "begins_with(pk, :p)",
                  "ExpressionAttributeValues": {":p": {"S": "product#"}}}
            if start:
                kw["ExclusiveStartKey"] = start
            page = self.db.scan(**kw)
            items += [unmarshal(i) for i in page.get("Items", [])]
            start = page.get("LastEvaluatedKey")
            if not start:
                return items

    def product(self, pid):
        item = self.db.get_item(TableName=self.table, Key={"pk": {"S": f"product#{pid}"}}, ConsistentRead=True).get("Item")
        return unmarshal(item) if item else None

    def reserve(self, pid, qty):
        try:
            self.db.update_item(
                TableName=self.table, Key={"pk": {"S": f"product#{pid}"}},
                UpdateExpression="SET stock = stock - :q",
                ConditionExpression="#s = :active AND stock >= :q",
                ExpressionAttributeNames={"#s": "status"},
                ExpressionAttributeValues={":q": {"N": str(qty)}, ":active": {"S": "active"}})
            return True
        except self.db.exceptions.ConditionalCheckFailedException:
            return False

    def release(self, pid, qty):
        self.db.update_item(TableName=self.table, Key={"pk": {"S": f"product#{pid}"}},
                            UpdateExpression="SET stock = stock + :q",
                            ConditionExpression="attribute_exists(pk)",
                            ExpressionAttributeValues={":q": {"N": str(qty)}})

    # Orders
    def put_new(self, pk, attrs):
        try:
            self.db.put_item(TableName=self.table, Item=marshal({"pk": pk, **attrs}),
                             ConditionExpression="attribute_not_exists(pk)")
            return True
        except self.db.exceptions.ConditionalCheckFailedException:
            return False

    def get(self, pk):
        item = self.db.get_item(TableName=self.table, Key={"pk": {"S": pk}}, ConsistentRead=True).get("Item")
        return unmarshal(item) if item else None

    def transition(self, order_id, allowed, new, extra=None):
        """Change an order's status only from one of `allowed`. Returns False if it was already moved."""
        names, values, sets = {"#s": "status"}, {":new": {"S": new}}, ["#s = :new"]
        for i, (k, v) in enumerate((extra or {}).items()):
            names[f"#x{i}"] = k
            values[f":x{i}"] = marshal_value(v)
            sets.append(f"#x{i} = :x{i}")
        cond = " OR ".join(f"#s = :a{i}" for i in range(len(allowed)))
        for i, a in enumerate(allowed):
            values[f":a{i}"] = {"S": a}
        try:
            self.db.update_item(TableName=self.table, Key={"pk": {"S": f"order#{order_id}"}},
                                UpdateExpression="SET " + ", ".join(sets), ConditionExpression=cond,
                                ExpressionAttributeNames=names, ExpressionAttributeValues=values)
            return True
        except self.db.exceptions.ConditionalCheckFailedException:
            return False

    def hit(self, key, limit):
        """Fixed one-minute window counter. True while under the limit."""
        minute = int(time.time() // 60)
        try:
            self.db.update_item(
                TableName=self.table, Key={"pk": {"S": f"rate#{key}#{minute}"}},
                UpdateExpression="ADD hits :one SET expires_at = :ttl",
                ConditionExpression="attribute_not_exists(hits) OR hits < :limit",
                ExpressionAttributeValues={":one": {"N": "1"}, ":limit": {"N": str(limit)},
                                           ":ttl": {"N": str((minute + 2) * 60)}})
            return True
        except self.db.exceptions.ConditionalCheckFailedException:
            return False


def marshal_value(v):
    if isinstance(v, bool):
        return {"BOOL": v}
    if isinstance(v, (int, float)):
        return {"N": str(v)}
    if isinstance(v, str):
        return {"S": v}
    if isinstance(v, list):
        return {"L": [marshal_value(x) for x in v]}
    if isinstance(v, dict):
        return {"M": {k: marshal_value(x) for k, x in v.items()}}
    raise TypeError(type(v))


def marshal(d):
    return {k: marshal_value(v) for k, v in d.items() if v is not None}


def unmarshal_value(v):
    (t, x), = v.items()
    if t == "N":
        return int(x) if re.fullmatch(r"-?\d+", x) else float(x)
    if t == "L":
        return [unmarshal_value(i) for i in x]
    if t == "M":
        return {k: unmarshal_value(i) for k, i in x.items()}
    return x


def unmarshal(item):
    return {k: unmarshal_value(v) for k, v in item.items()}


_store = None


def store():
    global _store
    if _store is None:
        _store = Store()
    return _store


# ---------------------------------------------------------------- Stripe

def stripe(path, params, idempotency_key=None):
    """POST to the Stripe API. Raises ApiError(502) on failure without logging customer data."""
    data = urllib.parse.urlencode(params).encode()
    req = urllib.request.Request(STRIPE_API + path, data=data, method="POST")
    req.add_header("Authorization", "Bearer " + stripe_key())
    req.add_header("Stripe-Version", "2024-06-20")
    if idempotency_key:
        req.add_header("Idempotency-Key", idempotency_key)
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        try:
            kind = json.loads(e.read()).get("error", {}).get("type", "unknown")
        except ValueError:
            kind = "unreadable"
        log.error("Stripe %s failed: HTTP %s %s", path, e.code, kind)
    except (urllib.error.URLError, TimeoutError) as e:
        log.error("Stripe %s unreachable: %s", path, type(e).__name__)
    raise ApiError(502, "payment_provider", "Checkout is not available right now. Please try again shortly.")


def verify_signature(payload, header, now=None):
    """Stripe's v1 scheme: HMAC-SHA256 of 't.payload' with the endpoint secret, within 5 minutes."""
    whsec = secret().get("stripe_webhook_secret", "")
    if not whsec.startswith("whsec_") or not header:
        return False
    parts = {}
    for item in header.split(","):
        k, _, v = item.strip().partition("=")
        parts.setdefault(k, []).append(v)
    try:
        ts = int(parts.get("t", ["0"])[0])
    except ValueError:
        return False
    if abs((now or time.time()) - ts) > SIGNATURE_TOLERANCE:
        return False
    expected = hmac.new(whsec.encode(), f"{ts}.".encode() + payload, hashlib.sha256).hexdigest()
    return any(hmac.compare_digest(expected, sig) for sig in parts.get("v1", []))


# ---------------------------------------------------------------- routes

def public_product(p):
    active = p.get("status") == "active"
    return {"id": p["pk"].split("#", 1)[1], "status": p.get("status", "draft"),
            "price_cents": p.get("price_cents") if active else None,
            "stock": max(0, int(p.get("stock", 0))) if active else 0}


def get_products(_event):
    items = [public_product(p) for p in store().products() if p.get("status") in ("draft", "active")]
    return 200, {"sales_enabled": flag("SALES_ENABLED"), "products": sorted(items, key=lambda p: p["id"])}


def parse_items(body):
    items = body.get("items")
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_LINES:
        raise ApiError(400, "bad_request", f"Send 1 to {MAX_LINES} products.")
    seen = {}
    for it in items:
        if not isinstance(it, dict):
            raise ApiError(400, "bad_request", "Each item needs an id and a quantity.")
        pid, qty = it.get("id"), it.get("quantity")
        if not isinstance(pid, str) or not ID.fullmatch(pid) or pid in seen:
            raise ApiError(400, "bad_request", "Unknown or repeated product.")
        if isinstance(qty, bool) or not isinstance(qty, int) or not 1 <= qty <= MAX_QTY:
            raise ApiError(400, "bad_request", f"Quantities must be 1 to {MAX_QTY}.")
        seen[pid] = qty
    return seen


def post_checkout(event):
    if not flag("SALES_ENABLED"):
        raise ApiError(403, "sales_disabled", "Ordering is not open yet. Please check back soon.")
    stripe_key()  # refuse early if the key is missing or live without approval
    wanted = parse_items(read_json(event))

    lines = []
    for pid, qty in wanted.items():
        p = store().product(pid)
        price = (p or {}).get("price_cents")
        if not p or p.get("status") != "active" or not isinstance(price, int) or price <= 0:
            raise ApiError(409, "unavailable", "Some products are not available.", unavailable=[pid])
        lines.append({"id": pid, "name": p.get("name", pid), "quantity": qty, "unit_cents": price})

    reserved, sold_out = [], []
    for line in lines:
        if store().reserve(line["id"], line["quantity"]):
            reserved.append(line)
        else:
            sold_out.append(line["id"])
    if sold_out:
        for line in reserved:
            store().release(line["id"], line["quantity"])
        raise ApiError(409, "sold_out", "Some products just sold out.", sold_out=sold_out)

    order_id = uuid.uuid4().hex
    total = sum(l["unit_cents"] * l["quantity"] for l in lines)
    now = int(time.time())
    store().put_new(f"order#{order_id}", {"status": "pending", "items": lines, "total_cents": total,
                                          "created_at": now, "mode": "test" if "_test_" in stripe_key() else "live"})
    site = env("SITE_URL", "https://be-fierce.com").rstrip("/")
    params = {
        "mode": "payment",
        "success_url": f"{site}/piper-sandwich/shop/thanks/?session_id={{CHECKOUT_SESSION_ID}}",
        "cancel_url": f"{site}/piper-sandwich/shop/?canceled=1",
        "client_reference_id": order_id,
        "metadata[order_id]": order_id,
        "payment_intent_data[metadata][order_id]": order_id,
        "expires_at": str(now + SESSION_SECONDS),
        "submit_type": "pay",
    }
    for i, l in enumerate(lines):
        params[f"line_items[{i}][quantity]"] = str(l["quantity"])
        params[f"line_items[{i}][price_data][currency]"] = "usd"
        params[f"line_items[{i}][price_data][unit_amount]"] = str(l["unit_cents"])
        params[f"line_items[{i}][price_data][product_data][name]"] = l["name"]
    countries = [c for c in env("SHIP_COUNTRIES").split(",") if re.fullmatch(r"[A-Z]{2}", c.strip())]
    for i, c in enumerate(countries):
        params[f"shipping_address_collection[allowed_countries][{i}]"] = c.strip()
    if flag("AUTOMATIC_TAX"):
        params["automatic_tax[enabled]"] = "true"
    try:
        session = stripe("checkout/sessions", params, idempotency_key=f"piper-checkout-{order_id}")
    except ApiError:
        if store().transition(order_id, ["pending"], "canceled", {"canceled_reason": "stripe_error"}):
            for l in lines:
                store().release(l["id"], l["quantity"])
        raise
    store().put_new(f"session#{session['id']}", {"order_id": order_id, "expires_at": now + 90 * 86400})
    store().transition(order_id, ["pending"], "pending", {"session_id": session["id"]})
    log.info("checkout order=%s lines=%d", order_id, len(lines))
    return 200, {"url": session["url"]}


def order_for_session(sid):
    pointer = store().get(f"session#{sid}")
    return (pointer or {}).get("order_id")


def complete(order_id, session):
    if session.get("payment_status") != "paid":
        return "awaiting_payment"
    extra = {"paid_at": int(time.time()), "amount_paid_cents": session.get("amount_total")}
    if session.get("payment_intent"):
        extra["payment_intent"] = session["payment_intent"]
    order = store().get(f"order#{order_id}") or {}
    if session.get("amount_subtotal") not in (None, order.get("total_cents")):
        extra["needs_review"] = True  # Stripe charged a different subtotal than the order; check before fulfilling
        log.error("order=%s subtotal mismatch", order_id)
    if not store().transition(order_id, ["pending"], "paid", extra):
        return "duplicate"
    if session.get("payment_intent"):
        store().put_new(f"pi#{session['payment_intent']}", {"order_id": order_id})
    return "paid"


def cancel(order_id, reason):
    if not store().transition(order_id, ["pending"], "canceled", {"canceled_reason": reason}):
        return "duplicate"
    for line in (store().get(f"order#{order_id}") or {}).get("items", []):
        store().release(line["id"], line["quantity"])
    return "canceled"


def post_webhook(event):
    payload = raw_body(event)
    headers = {k.lower(): v for k, v in (event.get("headers") or {}).items()}
    if not verify_signature(payload, headers.get("stripe-signature", "")):
        log.warning("webhook rejected: bad signature")
        raise ApiError(400, "bad_signature", "Invalid signature.")
    evt = json.loads(payload)
    kind, obj = evt.get("type", ""), evt.get("data", {}).get("object", {})
    result = "ignored"
    if kind.startswith("checkout.session."):
        order_id = (obj.get("metadata") or {}).get("order_id") or obj.get("client_reference_id")
        if order_id and re.fullmatch(r"[0-9a-f]{32}", order_id):
            if kind in ("checkout.session.completed", "checkout.session.async_payment_succeeded"):
                result = complete(order_id, obj)
            elif kind in ("checkout.session.expired", "checkout.session.async_payment_failed"):
                result = cancel(order_id, kind.rsplit(".", 1)[1])
    elif kind == "charge.refunded":
        order_id = (store().get(f"pi#{obj.get('payment_intent', '')}") or {}).get("order_id")
        if order_id:
            full = obj.get("amount_refunded") == obj.get("amount")
            moved = store().transition(order_id, ["paid", "partially_refunded"], "refunded" if full else "partially_refunded",
                                       {"refunded_cents": obj.get("amount_refunded", 0)})
            result = "refunded" if moved else "duplicate"
    store().put_new(f"event#{evt.get('id', 'unknown')}", {"type": kind, "result": result,
                                                         "expires_at": int(time.time()) + 30 * 86400})
    log.info("webhook %s %s -> %s", evt.get("id"), kind, result)
    return 200, {"received": True}


def get_order(event):
    sid = (event.get("queryStringParameters") or {}).get("session_id", "")
    if not SESSION.fullmatch(sid):
        raise ApiError(400, "bad_request", "Missing order reference.")
    order_id = order_for_session(sid)
    order = store().get(f"order#{order_id}") if order_id else None
    if not order:
        raise ApiError(404, "not_found", "Order not found.")
    return 200, {"status": order["status"], "order_ref": order_id[:8].upper(),
                 "items": [{"name": l["name"], "quantity": l["quantity"]} for l in order.get("items", [])],
                 "total_cents": order.get("amount_paid_cents") or order.get("total_cents")}


ROUTES = {("GET", "/products"): ("products", get_products), ("POST", "/checkout"): ("checkout", post_checkout),
          ("POST", "/webhook"): (None, post_webhook), ("GET", "/order"): ("order", get_order)}


# ---------------------------------------------------------------- plumbing

def raw_body(event):
    body = event.get("body") or ""
    data = base64.b64decode(body) if event.get("isBase64Encoded") else body.encode()
    if len(data) > 256 * 1024:
        raise ApiError(413, "too_large", "Request too large.")
    return data


def read_json(event):
    data = raw_body(event)
    if len(data) > MAX_BODY:
        raise ApiError(413, "too_large", "Request too large.")
    try:
        body = json.loads(data or b"{}")
    except ValueError:
        raise ApiError(400, "bad_request", "Send JSON.") from None
    if not isinstance(body, dict):
        raise ApiError(400, "bad_request", "Send a JSON object.")
    return body


def client_key(event):
    ip = (event.get("requestContext") or {}).get("http", {}).get("sourceIp", "unknown")
    return hashlib.sha256(ip.encode()).hexdigest()[:20]  # no raw IP is stored


def respond(status, body):
    return {"statusCode": status, "headers": {"content-type": "application/json", "cache-control": "no-store"},
            "body": json.dumps(body)}


def handler(event, _context):
    http = (event.get("requestContext") or {}).get("http", {})
    route = ROUTES.get((http.get("method", ""), http.get("path", "")))
    if not route:
        return respond(404, {"error": "not_found", "message": "Not found."})
    bucket, fn = route
    try:
        if bucket and not store().hit(f"{bucket}#{client_key(event)}", LIMITS[bucket]):
            raise ApiError(429, "rate_limited", "Too many requests. Please wait a minute.")
        return respond(*fn(event))
    except ApiError as e:
        return respond(e.status, {"error": e.code, "message": e.message, **e.extra})
    except Exception:  # noqa: BLE001 - never leak details to the browser
        log.exception("unhandled error on %s", http.get("path"))
        return respond(500, {"error": "server_error", "message": "Something went wrong. Please try again."})
