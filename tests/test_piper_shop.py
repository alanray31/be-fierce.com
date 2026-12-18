"""Piper Sandwich Shop API: pricing, checkout, webhooks, inventory and safety switches.

FakeDynamo implements only the DynamoDB calls the Store makes, with the same conditional
semantics, so these tests need no AWS access. tests/test_piper_shop_moto.py runs the same
Store against moto's DynamoDB when moto is installed.
"""
import copy
import hashlib
import hmac
import importlib
import json
import os
import re
import sys
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend/piper-shop"))
shop = importlib.import_module("piper_shop")

WEBHOOK_SECRET = "whsec_test_secret"
SEC = {"stripe_key": "sk_test_" + "a" * 24, "webhook_secret": WEBHOOK_SECRET, "_at": 1e18}
ENV = {"TABLE_NAME": "piper-test", "SECRET_ID": "s", "CHECKOUT_MODE": "test", "SITE_URL": "https://be-fierce.com"}


class ConditionFailed(Exception):
    pass


class Cancelled(Exception):
    pass


class FakeDynamo:
    class exceptions:
        ConditionalCheckFailedException = ConditionFailed
        TransactionCanceledException = Cancelled

    def __init__(self):
        self.items = {}

    @staticmethod
    def _k(key):
        return key["PK"]["S"], key["SK"]["S"]

    def get_item(self, TableName, Key, ConsistentRead=False):
        item = self.items.get(self._k(Key))
        return {"Item": copy.deepcopy(item)} if item else {}

    def batch_get_item(self, RequestItems):
        (table, req), = RequestItems.items()
        found = [copy.deepcopy(self.items[self._k(k)]) for k in req["Keys"] if self._k(k) in self.items]
        return {"Responses": {table: found}}

    def put_item(self, TableName, Item, ConditionExpression=None):
        if ConditionExpression == "attribute_not_exists(PK)" and self._k(Item) in self.items:
            raise ConditionFailed()
        self.items[self._k(Item)] = copy.deepcopy(Item)

    def update_item(self, TableName, Key, UpdateExpression, ExpressionAttributeValues, ReturnValues=None,
                    ExpressionAttributeNames=None):
        assert UpdateExpression == "ADD n :one SET #t = :ttl"
        item = self.items.setdefault(self._k(Key), dict(Key))
        item["n"] = {"N": str(int(item.get("n", {"N": "0"})["N"]) + 1)}
        item["ttl"] = ExpressionAttributeValues[":ttl"]
        return {"Attributes": {"n": item["n"]}}

    def _check(self, op):
        if "Put" in op:
            return self._k(op["Put"]["Item"]) not in self.items
        u = op["Update"]
        item = self.items.get(self._k(u["Key"]))
        vals, cond = u["ExpressionAttributeValues"], u["ConditionExpression"]
        if cond == "stock >= :q":
            return item is not None and int(item["stock"]["N"]) >= int(vals[":q"]["N"])
        if cond == "attribute_exists(PK)":
            return item is not None
        if cond == "#s = :frm":
            return item is not None and item["status"]["S"] == vals[":frm"]["S"]
        raise AssertionError(cond)

    def _apply(self, op):
        if "Put" in op:
            self.items[self._k(op["Put"]["Item"])] = copy.deepcopy(op["Put"]["Item"])
            return
        u = op["Update"]
        item, vals, expr = self.items[self._k(u["Key"])], u["ExpressionAttributeValues"], u["UpdateExpression"]
        if expr.startswith("SET stock = stock "):
            delta = int(vals[":q"]["N"]) * (-1 if "- :q" in expr else 1)
            item["stock"] = {"N": str(int(item["stock"]["N"]) + delta)}
            return
        for part in expr[len("SET "):].split(", "):
            name, value = part.split(" = ")
            name = (u.get("ExpressionAttributeNames") or {}).get(name, name)
            item[name] = vals[value]

    def transact_write_items(self, TransactItems):
        if not all(self._check(op) for op in TransactItems):
            raise Cancelled()
        for op in TransactItems:
            self._apply(op)


def seed(db, **stock):
    for sku, n in stock.items():
        db.items[("STOCK#" + sku, "STOCK")] = {"PK": {"S": "STOCK#" + sku}, "SK": {"S": "STOCK"}, "stock": {"N": str(n)}}


def stock_of(db, sku):
    return int(db.items[("STOCK#" + sku, "STOCK")]["stock"]["N"])


def order_of(db, order_id):
    return db.items[("ORDER#" + order_id, "ORDER")]


def http(method, path, body=None, query=None, headers=None, ip="203.0.113.9"):
    return {"requestContext": {"http": {"method": method, "path": path, "sourceIp": ip}},
            "body": body if isinstance(body, str) or body is None else json.dumps(body),
            "queryStringParameters": query, "headers": headers or {}}


def signed(evt, secret=WEBHOOK_SECRET, t=None):
    raw = json.dumps(evt)
    t = int(t or time.time())
    sig = hmac.new(secret.encode(), ("%d.%s" % (t, raw)).encode(), hashlib.sha256).hexdigest()
    return raw, {"Stripe-Signature": "t=%d,v1=%s" % (t, sig)}


def session_event(kind, order_id, evt_id="evt_test0000001", paid=True, amount=None, livemode=False):
    obj = {"id": "cs_test_" + "b" * 30, "client_reference_id": order_id, "payment_status": "paid" if paid else "unpaid",
           "payment_intent": "pi_test_123"}
    if amount is not None:
        obj["amount_total"] = amount
    return {"id": evt_id, "type": kind, "livemode": livemode, "data": {"object": obj}}


@mock.patch.dict(os.environ, ENV)
class PiperShop(unittest.TestCase):
    def setUp(self):
        self.db = FakeDynamo()
        self.store = shop.Store("piper-test", self.db)
        seed(self.db, classic=5, strawberry=5, grape=5, **{"two-pack": 2, "party-pack": 0})
        shop._secret.clear()
        shop._secret.update(SEC)
        self.sessions = []
        limits = mock.patch.dict(shop.LIMITS, checkout=1000)
        limits.start()
        self.addCleanup(limits.stop)

    def fake_stripe(self, method, path, key, params=None, idempotency=None):
        self.sessions.append((method, path, key, params, idempotency))
        n = len(self.sessions)
        return {"id": "cs_test_" + ("s%d" % n).ljust(30, "x"), "url": "https://checkout.stripe.com/c/pay/cs_test_%d" % n}

    def call(self, *args, stripe=None, **kw):
        with mock.patch.object(shop, "stripe", side_effect=stripe or self.fake_stripe):
            r = shop.handler(http(*args, **kw), None, store=self.store)
        return r["statusCode"], json.loads(r["body"])

    def buy(self, items, key="k" * 20):
        return self.call("POST", "/checkout", {"items": items, "key": key})

    # ---- catalog and prices ----
    def test_catalog_has_the_five_proposed_products_as_drafts(self):
        names = [p["name"] for p in shop.CATALOG["products"]]
        self.assertEqual(names, ["Classic Piper PB&J", "Strawberry Piper PB&J", "Grape Piper PB&J",
                                 "Piper Sandwich Two-Pack", "Piper Sandwich Party Pack"])
        for p in shop.CATALOG["products"]:
            self.assertEqual(p["status"], "draft", p["sku"])
            self.assertIsNone(p["price_cents"], p["sku"])
            self.assertIn("Peanuts", p["allergens"], p["sku"])
            self.assertIn("Wheat (gluten)", p["allergens"], p["sku"])

    def test_products_report_stock_and_sold_out(self):
        code, out = self.call("GET", "/products")
        self.assertEqual(code, 200)
        by = {p["sku"]: p for p in out["products"]}
        self.assertTrue(by["party-pack"]["sold_out"])
        self.assertFalse(by["party-pack"]["purchasable"])
        self.assertEqual((by["classic"]["stock"], by["classic"]["price_cents"]), (5, 600))
        self.assertIn("peanuts", out["allergen_statement"])

    def test_drafts_have_no_price_when_sales_are_off(self):
        with mock.patch.dict(os.environ, {"CHECKOUT_MODE": "disabled"}):
            code, out = self.call("GET", "/products")
            self.assertTrue(all(p["price_cents"] is None and not p["purchasable"] for p in out["products"]))
            self.assertEqual(self.buy([{"sku": "classic", "qty": 1}])[0], 503)
        self.assertEqual(self.sessions, [])

    def test_mode_defaults_to_disabled(self):
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertEqual(shop.mode(), "disabled")

    def test_live_keys_are_refused(self):
        for key in ("sk_live_" + "a" * 24, "rk_live_" + "a" * 24, ""):
            shop._secret.update(stripe_key=key)
            self.assertEqual(self.buy([{"sku": "classic", "qty": 1}])[1]["error"], "checkout_closed")
        self.assertEqual(self.sessions, [])

    def test_server_sets_prices_and_ignores_browser_prices(self):
        code, out = self.buy([{"sku": "classic", "qty": 2, "price": 1}])
        self.assertEqual(code, 400)  # extra fields are rejected outright
        code, out = self.buy([{"sku": "classic", "qty": 2}, {"sku": "two-pack", "qty": 1}])
        self.assertEqual(code, 200, out)
        params = self.sessions[0][3]
        amounts = {params["line_items[%d][price_data][product_data][metadata][sku]" % i]:
                   (params["line_items[%d][price_data][unit_amount]" % i], params["line_items[%d][quantity]" % i])
                   for i in range(2)}
        self.assertEqual(amounts, {"classic": (600, 2), "two-pack": (1100, 1)})
        self.assertEqual(int(order_of(self.db, out["order"])["amount"]["N"]), 2300)
        self.assertEqual(params["mode"], "payment")
        self.assertTrue(params["success_url"].startswith("https://be-fierce.com/piper-sandwich/order/"))
        self.assertIn("{CHECKOUT_SESSION_ID}", params["success_url"])
        self.assertTrue(self.sessions[0][4].startswith("piper-checkout-"))

    def test_input_validation(self):
        bad = [[], [{"sku": "nope", "qty": 1}], [{"sku": "classic", "qty": 0}], [{"sku": "classic", "qty": 11}],
               [{"sku": "classic", "qty": 1.5}], [{"sku": "classic", "qty": True}], [{"sku": "classic", "qty": "2"}],
               [{"sku": "classic", "qty": 6}, {"sku": "classic", "qty": 6}], "x", [{"sku": "../etc", "qty": 1}]]
        for items in bad:
            with self.subTest(items=items):
                self.assertEqual(self.buy(items)[0], 400)
        self.assertEqual(self.buy([{"sku": "classic", "qty": 1}], key="short")[0], 400)
        self.assertEqual(self.call("POST", "/checkout", "{not json")[0], 400)
        self.assertEqual(self.call("POST", "/checkout", "x" * 9000)[0], 413)
        self.assertEqual(self.sessions, [])

    def test_order_size_limit(self):
        many = [{"sku": s, "qty": 5} for s in ("classic", "strawberry", "grape")] + [{"sku": "two-pack", "qty": 6}]
        self.assertEqual(self.buy(many)[0], 400)

    # ---- inventory ----
    def test_checkout_reserves_stock(self):
        self.assertEqual(self.buy([{"sku": "classic", "qty": 3}])[0], 200)
        self.assertEqual(stock_of(self.db, "classic"), 2)

    def test_sold_out_and_short_stock_create_nothing(self):
        code, out = self.buy([{"sku": "party-pack", "qty": 1}])
        self.assertEqual((code, out["error"], out["skus"]), (409, "sold_out", ["party-pack"]))
        code, out = self.buy([{"sku": "classic", "qty": 1}, {"sku": "two-pack", "qty": 3}])
        self.assertEqual((code, out["skus"], out["stock"]), (409, ["two-pack"], {"two-pack": 2}))
        self.assertEqual(stock_of(self.db, "classic"), 5)  # all-or-nothing
        self.assertEqual(self.sessions, [])
        self.assertFalse([k for k in self.db.items if k[0].startswith("ORDER#")])

    def test_double_click_reuses_one_checkout(self):
        a = self.buy([{"sku": "classic", "qty": 1}], key="same-key-1234567890")
        b = self.buy([{"sku": "classic", "qty": 1}], key="same-key-1234567890")
        self.assertEqual(a[1]["url"], b[1]["url"])
        self.assertTrue(b[1]["repeat"])
        self.assertEqual((len(self.sessions), stock_of(self.db, "classic")), (1, 4))

    def test_stripe_failure_returns_stock(self):
        code, out = self.call("POST", "/checkout", {"items": [{"sku": "grape", "qty": 2}], "key": "k" * 20},
                              stripe=lambda *a, **k: None)
        self.assertEqual((code, out["error"]), (502, "payment_unavailable"))
        self.assertEqual(stock_of(self.db, "grape"), 5)
        orders = [v for k, v in self.db.items.items() if k[0].startswith("ORDER#")]
        self.assertEqual([o["status"]["S"] for o in orders], ["failed"])

    # ---- webhooks ----
    def hook(self, evt, **kw):
        raw, headers = signed(evt, **kw)
        return self.call("POST", "/webhook", raw, headers=headers)

    def test_webhook_signature_is_required(self):
        order = self.buy([{"sku": "classic", "qty": 1}])[1]["order"]
        evt = session_event("checkout.session.completed", order)
        self.assertEqual(self.hook(evt, secret="whsec_wrong")[0], 400)
        self.assertEqual(self.hook(evt, t=time.time() - 600)[0], 400)  # too old: replayed capture
        raw, _ = signed(evt)
        self.assertEqual(self.call("POST", "/webhook", raw, headers={})[0], 400)
        tampered, headers = signed(evt)
        self.assertEqual(self.call("POST", "/webhook", tampered.replace("paid", "paid "), headers=headers)[0], 400)
        self.assertEqual(order_of(self.db, order)["status"]["S"], "pending")

    def test_verify_signature_accepts_any_matching_v1(self):
        raw = b'{"a":1}'
        t = int(time.time())
        good = hmac.new(b"k", b"%d.%s" % (t, raw), hashlib.sha256).hexdigest()
        self.assertTrue(shop.verify_signature(raw, "t=%d,v1=%s,v1=%s" % (t, "0" * 64, good), "k"))
        self.assertFalse(shop.verify_signature(raw, "t=abc,v1=%s" % good, "k"))
        self.assertFalse(shop.verify_signature(raw, "t=%d,v1=%s" % (t, good), ""))

    def test_payment_completes_the_order(self):
        order = self.buy([{"sku": "classic", "qty": 2}])[1]["order"]
        code, out = self.hook(session_event("checkout.session.completed", order, amount=1200))
        self.assertEqual((code, out["result"]), (200, "paid"))
        self.assertEqual(order_of(self.db, order)["status"]["S"], "paid")
        self.assertEqual(stock_of(self.db, "classic"), 3)

    def test_webhook_replay_is_ignored(self):
        order = self.buy([{"sku": "classic", "qty": 1}])[1]["order"]
        evt = session_event("checkout.session.expired", order, evt_id="evt_test_replay1")
        self.assertEqual(self.hook(evt)[1]["result"], "expired")
        self.assertEqual(self.hook(evt)[1], {"received": True, "duplicate": True})
        # Same change sent as a different event id still cannot return stock twice.
        self.assertEqual(self.hook(dict(evt, id="evt_test_replay2"))[1]["result"], "already_expired")
        self.assertEqual(stock_of(self.db, "classic"), 5)

    def test_expired_and_failed_payments_return_stock(self):
        a = self.buy([{"sku": "grape", "qty": 2}], key="a" * 20)[1]["order"]
        b = self.buy([{"sku": "grape", "qty": 1}], key="b" * 20)[1]["order"]
        self.assertEqual(stock_of(self.db, "grape"), 2)
        self.hook(session_event("checkout.session.expired", a, evt_id="evt_test_exp001"))
        self.hook(session_event("checkout.session.async_payment_failed", b, evt_id="evt_test_fail01"))
        self.assertEqual((order_of(self.db, a)["status"]["S"], order_of(self.db, b)["status"]["S"]), ("expired", "failed"))
        self.assertEqual(stock_of(self.db, "grape"), 5)

    def test_unpaid_completion_waits_for_async_payment(self):
        order = self.buy([{"sku": "grape", "qty": 1}])[1]["order"]
        self.assertEqual(self.hook(session_event("checkout.session.completed", order, paid=False))[1]["result"],
                         "awaiting_payment")
        self.assertEqual(self.hook(session_event("checkout.session.async_payment_succeeded", order,
                                                 evt_id="evt_test_async01"))[1]["result"], "paid")

    def test_paid_after_expiry_retakes_stock_or_flags_refund(self):
        order = self.buy([{"sku": "two-pack", "qty": 2}], key="c" * 20)[1]["order"]
        self.hook(session_event("checkout.session.expired", order, evt_id="evt_test_exp002"))
        other = self.buy([{"sku": "two-pack", "qty": 2}], key="d" * 20)[1]["order"]  # someone else takes it
        out = self.hook(session_event("checkout.session.completed", order, evt_id="evt_test_late01"))[1]
        self.assertEqual(out["result"], "refund_needed")
        self.assertEqual(order_of(self.db, order)["status"]["S"], "refund_needed")
        self.assertEqual(stock_of(self.db, "two-pack"), 0)
        self.assertEqual(order_of(self.db, other)["status"]["S"], "pending")

    def test_amount_mismatch_is_held_for_review(self):
        order = self.buy([{"sku": "classic", "qty": 1}])[1]["order"]
        out = self.hook(session_event("checkout.session.completed", order, amount=1))[1]
        self.assertEqual(out["result"], "review")

    def test_live_mode_events_are_refused(self):
        order = self.buy([{"sku": "classic", "qty": 1}])[1]["order"]
        self.assertEqual(self.hook(session_event("checkout.session.completed", order, livemode=True))[0], 400)

    def test_other_events_are_acknowledged_and_ignored(self):
        evt = {"id": "evt_test_other01", "type": "charge.refunded", "livemode": False, "data": {"object": {}}}
        self.assertEqual(self.hook(evt)[1]["result"], "ignored")

    # ---- confirmation, rate limits and logging ----
    def test_order_page_shows_status_without_personal_data(self):
        out = self.buy([{"sku": "classic", "qty": 1}])[1]
        sid = next(k[0][len("SESSION#"):] for k in self.db.items if k[0].startswith("SESSION#"))
        self.assertEqual(self.call("GET", "/order", query={"session_id": sid})[1]["status"], "processing")
        self.hook(session_event("checkout.session.completed", out["order"]))
        code, view = self.call("GET", "/order", query={"session_id": sid})
        self.assertEqual((code, view["status"], view["amount_total"]), (200, "paid", 600))
        self.assertEqual(set(view), {"status", "reference", "currency", "amount_total", "items"})
        self.assertEqual(self.call("GET", "/order", query={"session_id": "cs_live_" + "x" * 20})[0], 400)
        self.assertEqual(self.call("GET", "/order", query={"session_id": "cs_test_" + "z" * 20})[0], 404)

    def test_rate_limit(self):
        shop.LIMITS["checkout"] = 10
        for _ in range(shop.LIMITS["checkout"]):
            self.buy([{"sku": "classic", "qty": 1}], key="r" * 20)
        self.assertEqual(self.buy([{"sku": "classic", "qty": 1}], key="r" * 20)[0], 429)
        self.assertEqual(self.call("GET", "/products", ip="198.51.100.1")[0], 200)  # other clients unaffected

    def test_rate_limit_keys_do_not_store_ip_addresses(self):
        self.call("GET", "/products", ip="198.51.100.77")
        self.assertFalse(any("198.51.100.77" in k[0] for k in self.db.items))

    def test_logs_carry_no_personal_or_secret_data(self):
        with self.assertLogs(level="INFO") as logs:
            order = self.buy([{"sku": "classic", "qty": 1}])[1]["order"]
            self.hook(session_event("checkout.session.completed", order))
        text = "\n".join(logs.output)
        for needle in (SEC["stripe_key"], WEBHOOK_SECRET, "203.0.113.9", "@"):
            self.assertNotIn(needle, text)

    def test_unknown_routes_and_errors(self):
        self.assertEqual(self.call("DELETE", "/products")[0], 404)
        with mock.patch.object(self.store, "stock", side_effect=RuntimeError("boom secret")):
            code, out = self.call("GET", "/products")
        self.assertEqual((code, out), (500, {"error": "server_error"}))

    def test_source_never_stores_cards_or_customer_details(self):
        src = (Path(shop.__file__)).read_text()
        for needle in ("customer_details", "shipping_details", "card[", "card_number"):
            self.assertNotIn(needle, src)


if __name__ == "__main__":
    unittest.main()
