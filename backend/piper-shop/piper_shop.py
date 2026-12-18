"""Piper Sandwich Shop API: catalog, Stripe Checkout, signed webhooks and inventory.

Sales are OFF unless CHECKOUT_MODE is "test", and even then only Stripe TEST keys are accepted.
Live keys and live webhook events are refused in code: turning on real food sales needs a
reviewed code change after the food-business, labeling and fulfillment checks are done.

Prices come only from catalog.json on the server. The browser sends SKUs and quantities.
Nothing about customers is stored: Stripe Checkout collects payment details, and this
function keeps only order ids, items, amounts and status. Logs never include emails,
names, addresses, IPs or card data.

Endpoints (Lambda function URL, JSON):
  GET  /health                     -> {"mode", "configured"}
  GET  /products                   -> catalog with live stock and sold-out flags
  POST /checkout {"items":[{"sku","qty"}], "key"}  -> {"url"} for Stripe Checkout
  POST /webhook                    Stripe events (signature verified)
  GET  /order?session_id=cs_test_  -> order status for the confirmation page

DynamoDB (one table, PK/SK strings, "ttl" for expiry):
  STOCK#<sku>   / STOCK     {"stock": N}                units available to reserve
  ORDER#<id>    / ORDER     {"status", "items", "amount", "session"}
  SESSION#<cs>  / ORDER     {"order"}                   confirmation-page lookup
  IDEM#<key>    / CHECKOUT  {"order", "url"}            repeat clicks reuse one checkout
  EVENT#<evt>   / EVENT     processed Stripe events (replays are ignored)
  RATE#<hash>#<minute> / RATE  {"n"}                    per-client request counts
Order status: pending -> paid | expired | failed; paid after expiry with no stock -> refund_needed.
"""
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
from pathlib import Path

log = logging.getLogger()
log.setLevel(logging.INFO)

API = "https://api.stripe.com/v1/"
STRIPE_VERSION = "2025-08-27.basil"
CATALOG = json.loads((Path(__file__).resolve().parent / "catalog.json").read_text())
PRODUCTS = {p["sku"]: p for p in CATALOG["products"]}
SKU = re.compile(r"^[a-z0-9-]{1,32}$")
SESSION = re.compile(r"^cs_test_[A-Za-z0-9]{10,200}$")
KEY = re.compile(r"^[A-Za-z0-9-]{16,64}$")
TEST_KEY = re.compile(r"^(sk|rk)_test_[A-Za-z0-9]{10,}$")
CHECKOUT_MINUTES = 30
WEBHOOK_TOLERANCE = 300
MAX_BODY = 8_192
LIMITS = {"checkout": 10, "order": 60, "products": 120}  # requests per client per minute

_secret = {}
_clients = {}


def client(name):
    if name not in _clients:
        import boto3  # in the Lambda runtime; imported late so tests need no AWS SDK
        _clients[name] = boto3.client(name)
    return _clients[name]


def secret():
    """{"stripe_key", "webhook_secret"} from Secrets Manager, cached per container for 5 minutes."""
    if not _secret or time.time() - _secret.get("_at", 0) > 300:
        raw = client("secretsmanager").get_secret_value(SecretId=os.environ["SECRET_ID"])["SecretString"]
        values = json.loads(raw)
        _secret.clear()
        _secret.update({k: str(values.get(k, "")) for k in ("stripe_key", "webhook_secret")}, _at=time.time())
    return _secret


def mode():
    return "test" if os.environ.get("CHECKOUT_MODE") == "test" else "disabled"


def site():
    return os.environ.get("SITE_URL", "https://be-fierce.com").rstrip("/")


# ---------- Pricing (server-side only) ----------

def unit_price(product):
    """Cents to charge, or None if the product cannot be bought. Drafts sell only in test mode."""
    if product.get("status") == "active" and isinstance(product.get("price_cents"), int):
        return product["price_cents"]
    if mode() == "test" and product.get("status") == "draft" and isinstance(product.get("test_price_cents"), int):
        return product["test_price_cents"]
    return None


def parse_items(body):
    """Validate {"items": [{"sku", "qty"}]} and merge duplicates. Returns ({sku: qty}, error)."""
    items = body.get("items") if isinstance(body, dict) else None
    if not isinstance(items, list) or not 1 <= len(items) <= len(PRODUCTS):
        return None, "items must be a non-empty list"
    merged = {}
    for it in items:
        if not isinstance(it, dict) or set(it) - {"sku", "qty"}:
            return None, "each item needs only sku and qty"
        sku, qty = it.get("sku"), it.get("qty")
        if not isinstance(sku, str) or not SKU.match(sku) or sku not in PRODUCTS:
            return None, "unknown product"
        if not isinstance(qty, int) or isinstance(qty, bool) or not 1 <= qty <= CATALOG["max_qty_per_item"]:
            return None, "quantity must be 1 to %d" % CATALOG["max_qty_per_item"]
        merged[sku] = merged.get(sku, 0) + qty
    if any(q > CATALOG["max_qty_per_item"] for q in merged.values()):
        return None, "quantity must be 1 to %d" % CATALOG["max_qty_per_item"]
    if sum(merged.values()) > CATALOG["max_units_per_order"]:
        return None, "at most %d items per order" % CATALOG["max_units_per_order"]
    return merged, None


def price_lines(merged):
    """[(sku, name, qty, unit_cents)] or (None, sku) when something cannot be bought."""
    lines = []
    for sku, qty in sorted(merged.items()):
        cents = unit_price(PRODUCTS[sku])
        if cents is None:
            return None, sku
        lines.append({"sku": sku, "name": PRODUCTS[sku]["name"], "qty": qty, "unit": cents})
    return lines, None


# ---------- DynamoDB store ----------

def S(v):
    return {"S": str(v)}


def N(v):
    return {"N": str(int(v))}


def _items_attr(lines):
    return S(json.dumps(lines, separators=(",", ":"), sort_keys=True))


class Store:
    """The only code that touches DynamoDB. Every state change is conditional, so replays are safe."""

    def __init__(self, table=None, db=None):
        self.table = table or os.environ["TABLE_NAME"]
        self.db = db or client("dynamodb")

    def _key(self, pk, sk):
        return {"PK": S(pk), "SK": S(sk)}

    def stock(self, skus):
        keys = [self._key("STOCK#" + s, "STOCK") for s in skus]
        out = {s: 0 for s in skus}
        for i in range(0, len(keys), 100):
            r = self.db.batch_get_item(RequestItems={self.table: {"Keys": keys[i:i + 100], "ConsistentRead": True}})
            for item in r.get("Responses", {}).get(self.table, []):
                out[item["PK"]["S"].split("#", 1)[1]] = int(item["stock"]["N"])
        return out

    def get(self, pk, sk):
        item = self.db.get_item(TableName=self.table, Key=self._key(pk, sk), ConsistentRead=True).get("Item")
        return item

    def put_new(self, pk, sk, attrs, ttl=None):
        """Write once. Returns False if the item already exists."""
        item = dict(self._key(pk, sk), **attrs)
        if ttl:
            item["ttl"] = N(time.time() + ttl)
        try:
            self.db.put_item(TableName=self.table, Item=item, ConditionExpression="attribute_not_exists(PK)")
            return True
        except self.db.exceptions.ConditionalCheckFailedException:
            return False

    def _stock_ops(self, lines, sign):
        ops = []
        for line in lines:
            update = {"TableName": self.table, "Key": self._key("STOCK#" + line["sku"], "STOCK"),
                      "ExpressionAttributeValues": {":q": N(line["qty"])}}
            if sign < 0:
                update.update(UpdateExpression="SET stock = stock - :q", ConditionExpression="stock >= :q")
            else:
                update.update(UpdateExpression="SET stock = stock + :q", ConditionExpression="attribute_exists(PK)")
            ops.append({"Update": update})
        return ops

    def reserve(self, order_id, lines, amount):
        """Take stock and create the pending order in one transaction. False when anything is short."""
        order = dict(self._key("ORDER#" + order_id, "ORDER"), status=S("pending"), items=_items_attr(lines),
                     amount=N(amount), created=N(time.time()))
        ops = self._stock_ops(lines, -1) + [{"Put": {"TableName": self.table, "Item": order,
                                                       "ConditionExpression": "attribute_not_exists(PK)"}}]
        try:
            self.db.transact_write_items(TransactItems=ops)
            return True
        except self.db.exceptions.TransactionCanceledException:
            return False

    def transition(self, order_id, frm, to, lines=None, restock=0, extra=None):
        """Move an order from status `frm` to `to`; restock=+1 returns its units, -1 takes them again.

        One transaction, conditioned on the current status, so the same event can never
        release or take stock twice. Returns False if the order was not in `frm`.
        """
        values = {":frm": S(frm), ":to": S(to), ":at": N(time.time())}
        sets = ["#s = :to", "updated = :at"]
        for i, (k, v) in enumerate(sorted((extra or {}).items())):
            values[":x%d" % i] = S(v)
            sets.append("%s = :x%d" % (k, i))
        ops = [{"Update": {"TableName": self.table, "Key": self._key("ORDER#" + order_id, "ORDER"),
                           "UpdateExpression": "SET " + ", ".join(sets), "ConditionExpression": "#s = :frm",
                           "ExpressionAttributeNames": {"#s": "status"}, "ExpressionAttributeValues": values}}]
        if restock:
            ops += self._stock_ops(lines, restock)
        try:
            self.db.transact_write_items(TransactItems=ops)
            return True
        except self.db.exceptions.TransactionCanceledException:
            return False

    def hit(self, bucket, limit):
        """Count a request; True if the client is over `limit` this minute."""
        minute = int(time.time() // 60)
        r = self.db.update_item(TableName=self.table, Key=self._key("RATE#%s#%d" % (bucket, minute), "RATE"),
                                UpdateExpression="ADD n :one SET #t = :ttl",
                                ExpressionAttributeNames={"#t": "ttl"},
                                ExpressionAttributeValues={":one": N(1), ":ttl": N(time.time() + 180)},
                                ReturnValues="UPDATED_NEW")
        return int(r["Attributes"]["n"]["N"]) > limit


def order_lines(item):
    return json.loads(item["items"]["S"])


# ---------- Stripe ----------

def stripe(method, path, key, params=None, idempotency=None):
    data = urllib.parse.urlencode(params or {}, doseq=True).encode() if method == "POST" else None
    url = API + path + ("?" + urllib.parse.urlencode(params, doseq=True) if params and method == "GET" else "")
    headers = {"Authorization": "Bearer " + key, "Stripe-Version": STRIPE_VERSION}
    if idempotency:
        headers["Idempotency-Key"] = idempotency
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        log.error("stripe %s %s failed: %s", method, path.split("/")[0], e.code)
        return None


def checkout_params(order_id, lines):
    params = {
        "mode": "payment",
        "client_reference_id": order_id,
        "metadata[order_id]": order_id,
        "payment_intent_data[metadata][order_id]": order_id,
        "success_url": site() + "/piper-sandwich/order/?session_id={CHECKOUT_SESSION_ID}",
        "cancel_url": site() + "/piper-sandwich/shop/?checkout=canceled",
        "expires_at": int(time.time()) + CHECKOUT_MINUTES * 60,
        "submit_type": "pay",
    }
    for i, line in enumerate(lines):
        p = PRODUCTS[line["sku"]]
        params.update({
            "line_items[%d][quantity]" % i: line["qty"],
            "line_items[%d][price_data][currency]" % i: CATALOG["currency"],
            "line_items[%d][price_data][unit_amount]" % i: line["unit"],
            "line_items[%d][price_data][product_data][name]" % i: p["name"],
            "line_items[%d][price_data][product_data][description]" % i: "Allergens: " + ", ".join(p["allergens"]),
            "line_items[%d][price_data][product_data][metadata][sku]" % i: line["sku"],
        })
    return params


def verify_signature(payload, header, secret_value, now=None):
    """Stripe's scheme: HMAC-SHA256 of "<t>.<raw body>", any v1 may match, t within 5 minutes."""
    if not secret_value or not header:
        return False
    parts = {}
    for piece in header.split(","):
        k, _, v = piece.strip().partition("=")
        parts.setdefault(k, []).append(v)
    try:
        t = int(parts.get("t", [""])[0])
    except ValueError:
        return False
    if abs((now or time.time()) - t) > WEBHOOK_TOLERANCE:
        return False
    expected = hmac.new(secret_value.encode(), b"%d." % t + payload, hashlib.sha256).hexdigest()
    return any(hmac.compare_digest(expected, sig) for sig in parts.get("v1", []))


# ---------- Routes ----------

def products(store):
    stock = store.stock(list(PRODUCTS))
    out = []
    for p in CATALOG["products"]:
        cents = unit_price(p)
        out.append({k: p[k] for k in ("sku", "name", "status", "badge", "flavor", "image", "summary", "description",
                                      "ingredients", "allergens", "may_contain", "serves")}
                   | {"price_cents": cents, "stock": stock[p["sku"]], "sold_out": stock[p["sku"]] <= 0,
                      "purchasable": cents is not None and stock[p["sku"]] > 0})
    return 200, {"mode": mode(), "currency": CATALOG["currency"], "allergen_statement": CATALOG["allergen_statement"],
                 "products": out}


def checkout(body, store, sec):
    if mode() != "test" or not TEST_KEY.match(sec.get("stripe_key", "")):
        return 503, {"error": "checkout_closed", "message": "The Piper Sandwich Shop is not taking orders yet."}
    key = body.get("key") if isinstance(body, dict) else None
    if not isinstance(key, str) or not KEY.match(key):
        return 400, {"error": "bad_request", "message": "missing checkout key"}
    merged, err = parse_items(body)
    if err:
        return 400, {"error": "bad_request", "message": err}
    lines, blocked = price_lines(merged)
    if blocked:
        return 409, {"error": "unavailable", "sku": blocked, "message": "That product is not for sale yet."}

    seen = store.get("IDEM#" + key, "CHECKOUT")
    if seen:
        return 200, {"url": seen["url"]["S"], "order": seen["order"]["S"], "repeat": True}

    order_id = uuid.uuid4().hex
    amount = sum(line["qty"] * line["unit"] for line in lines)
    if not store.reserve(order_id, lines, amount):
        stock = store.stock(sorted(merged))
        short = [s for s, q in merged.items() if stock[s] < q]
        return 409, {"error": "sold_out", "skus": short, "stock": {s: stock[s] for s in short},
                     "message": "Sorry, some of those just sold out."}

    session = stripe("POST", "checkout/sessions", sec["stripe_key"], checkout_params(order_id, lines),
                     idempotency="piper-checkout-" + order_id)
    if not session or not session.get("url") or not SESSION.match(session.get("id", "")):
        store.transition(order_id, "pending", "failed", lines, restock=+1)
        log.error("checkout session not created for order %s", order_id)
        return 502, {"error": "payment_unavailable", "message": "Checkout is unavailable right now. Please try again."}

    store.put_new("SESSION#" + session["id"], "ORDER", {"order": S(order_id)}, ttl=90 * 86400)
    store.put_new("IDEM#" + key, "CHECKOUT", {"order": S(order_id), "url": S(session["url"])}, ttl=CHECKOUT_MINUTES * 60)
    log.info("checkout created order=%s units=%d amount=%d", order_id, sum(merged.values()), amount)
    return 200, {"url": session["url"], "order": order_id}


def handle_event(evt, store):
    """Apply one verified Stripe event. Safe to run more than once."""
    kind = evt.get("type", "")
    obj = (evt.get("data") or {}).get("object") or {}
    order_id = obj.get("client_reference_id") or (obj.get("metadata") or {}).get("order_id") or ""
    if not kind.startswith("checkout.session.") or not re.match(r"^[0-9a-f]{32}$", order_id):
        return "ignored"
    order = store.get("ORDER#" + order_id, "ORDER")
    if not order:
        return "unknown_order"
    lines = order_lines(order)
    status = order["status"]["S"]
    if obj.get("amount_total") is not None and int(obj["amount_total"]) != int(order["amount"]["N"]):
        log.error("amount mismatch for order %s", order_id)
        store.transition(order_id, status, "review", extra={"note": "amount mismatch"})
        return "review"

    if kind in ("checkout.session.completed", "checkout.session.async_payment_succeeded"):
        if obj.get("payment_status") != "paid":
            return "awaiting_payment"
        extra = {"payment_intent": obj.get("payment_intent") or ""}
        if store.transition(order_id, "pending", "paid", extra=extra):
            return "paid"
        if status == "expired":
            # Paid after the reservation lapsed: take the stock again, or flag it for a refund.
            if store.transition(order_id, "expired", "paid", lines, restock=-1, extra=extra):
                return "paid"
            store.transition(order_id, "expired", "refund_needed", extra=extra)
            log.error("order %s paid after expiry with no stock; refund needed", order_id)
            return "refund_needed"
        return "already_" + status
    if kind == "checkout.session.expired":
        return "expired" if store.transition(order_id, "pending", "expired", lines, restock=+1) else "already_" + status
    if kind == "checkout.session.async_payment_failed":
        return "failed" if store.transition(order_id, "pending", "failed", lines, restock=+1) else "already_" + status
    return "ignored"


def webhook(raw, headers, store, sec):
    if not verify_signature(raw, headers.get("stripe-signature", ""), sec.get("webhook_secret", "")):
        return 400, {"error": "bad_signature"}
    evt = json.loads(raw)
    if evt.get("livemode") is not False:
        log.error("refused a live-mode event")
        return 400, {"error": "live_events_refused"}
    evt_id = evt.get("id", "")
    if not re.match(r"^evt_[A-Za-z0-9_]{8,64}$", evt_id):
        return 400, {"error": "bad_event"}
    if store.get("EVENT#" + evt_id, "EVENT"):
        return 200, {"received": True, "duplicate": True}
    result = handle_event(evt, store)
    store.put_new("EVENT#" + evt_id, "EVENT", {"type": S(evt.get("type", "")), "result": S(result)}, ttl=30 * 86400)
    log.info("webhook %s -> %s", evt.get("type"), result)
    return 200, {"received": True, "result": result}


def order_status(query, store):
    sid = (query or {}).get("session_id", "")
    if not SESSION.match(sid):
        return 400, {"error": "bad_request"}
    link = store.get("SESSION#" + sid, "ORDER")
    order = link and store.get("ORDER#" + link["order"]["S"], "ORDER")
    if not order:
        return 404, {"error": "not_found"}
    lines = order_lines(order)
    status = order["status"]["S"]
    shown = {"paid": "paid", "pending": "processing", "expired": "expired", "failed": "failed"}.get(status, "contact_us")
    return 200, {"status": shown, "reference": link["order"]["S"][:8].upper(), "currency": CATALOG["currency"],
                 "amount_total": int(order["amount"]["N"]),
                 "items": [{"name": line["name"], "qty": line["qty"], "unit": line["unit"]} for line in lines]}


def respond(code, body, cache="no-store"):
    return {"statusCode": code, "headers": {"content-type": "application/json", "cache-control": cache,
                                            "x-content-type-options": "nosniff"},
            "body": json.dumps(body)}


def client_bucket(event, route):
    ip = ((event.get("requestContext") or {}).get("http") or {}).get("sourceIp", "")
    salt = os.environ.get("TABLE_NAME", "")
    return route + "-" + hashlib.sha256((salt + ip).encode()).hexdigest()[:24]


def handler(event, context, store=None):
    http = (event.get("requestContext") or {}).get("http") or {}
    method, path = http.get("method", "GET"), http.get("path", "/")
    headers = {k.lower(): v for k, v in (event.get("headers") or {}).items()}
    raw = event.get("body") or ""
    if event.get("isBase64Encoded"):
        import base64
        raw = base64.b64decode(raw).decode()
    if len(raw) > MAX_BODY:
        return respond(413, {"error": "too_large"})
    try:
        store = store or Store()
        if method == "GET" and path == "/health":
            return respond(200, {"mode": mode(), "configured": bool(TEST_KEY.match(secret().get("stripe_key", "")))})
        if method == "POST" and path == "/webhook":
            code, body = webhook(raw.encode(), headers, store, secret())
            return respond(code, body)
        route = {("GET", "/products"): "products", ("POST", "/checkout"): "checkout",
                 ("GET", "/order"): "order"}.get((method, path))
        if not route:
            return respond(404, {"error": "not_found"})
        if store.hit(client_bucket(event, route), LIMITS[route]):
            return respond(429, {"error": "slow_down", "message": "Too many requests. Please wait a minute."})
        if route == "products":
            code, body = products(store)
            return respond(code, body, "public, max-age=15")
        if route == "order":
            return respond(*order_status(event.get("queryStringParameters"), store))
        try:
            body = json.loads(raw or "{}")
        except ValueError:
            return respond(400, {"error": "bad_request", "message": "invalid JSON"})
        return respond(*checkout(body, store, secret()))
    except Exception:  # noqa: BLE001 - never leak details to the browser
        log.exception("unhandled error on %s %s", method, path)
        return respond(500, {"error": "server_error"})
