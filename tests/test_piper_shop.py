"""Piper Sandwich Shop API: checkout safety, stock reservations, webhook signatures and replays."""
import hashlib
import hmac
import importlib
import json
import os
import sys
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend/piper-shop"))
shop = importlib.import_module("piper_shop")

WHSEC = "whsec_" + "w" * 32
SEC = {"stripe_secret_key": "sk_test_" + "k" * 24, "stripe_webhook_secret": WHSEC, "_at": 1e18}


class FakeStore:
    """In-memory stand-in with the same conditional semantics as Store."""

    def __init__(self):
        self.items = {}
        self.hits = {}

    def products(self):
        return [dict(v) for k, v in self.items.items() if k.startswith("product#")]

    def product(self, pid):
        p = self.items.get(f"product#{pid}")
        return dict(p) if p else None

    def reserve(self, pid, qty):
        p = self.items.get(f"product#{pid}")
        if not p or p.get("status") != "active" or p.get("stock", 0) < qty:
            return False
        p["stock"] -= qty
        return True

    def release(self, pid, qty):
        self.items[f"product#{pid}"]["stock"] += qty

    def put_new(self, pk, attrs):
        if pk in self.items:
            return False
        self.items[pk] = {"pk": pk, **json.loads(json.dumps(attrs))}
        return True

    def get(self, pk):
        v = self.items.get(pk)
        return json.loads(json.dumps(v)) if v else None

    def transition(self, order_id, allowed, new, extra=None):
        o = self.items.get(f"order#{order_id}")
        if not o or o["status"] not in allowed:
            return False
        o["status"] = new
        o.update(extra or {})
        return True

    def hit(self, key, limit):
        self.hits[key] = self.hits.get(key, 0) + 1
        return self.hits[key] <= limit

    def add(self, pid, **attrs):
        self.items[f"product#{pid}"] = {"pk": f"product#{pid}", "name": pid.title(), **attrs}

    def stock(self, pid):
        return self.items[f"product#{pid}"]["stock"]

    def orders(self):
        return [v for k, v in self.items.items() if k.startswith("order#")]


def event(method, path, body=None, headers=None, query=None, ip="203.0.113.9", raw=None):
    return {"requestContext": {"http": {"method": method, "path": path, "sourceIp": ip}},
            "headers": headers or {}, "queryStringParameters": query,
            "body": raw if raw is not None else (json.dumps(body) if body is not None else "")}


def signed(payload, ts=None, secret=WHSEC):
    ts = int(ts if ts is not None else time.time())
    sig = hmac.new(secret.encode(), f"{ts}.{payload}".encode(), hashlib.sha256).hexdigest()
    return {"Stripe-Signature": f"t={ts},v1={sig}"}


class ShopTest(unittest.TestCase):
    def setUp(self):
        self.store = FakeStore()
        self.store.add("classic", status="active", price_cents=650, stock=5)
        self.store.add("grape", status="active", price_cents=700, stock=1)
        self.store.add("party-pack", status="draft", stock=0)
        self.sessions = []
        shop._secret.clear()
        shop._secret.update(SEC)
        self.patches = [mock.patch.object(shop, "store", return_value=self.store),
                        mock.patch.dict(os.environ, {"SALES_ENABLED": "true", "ALLOW_LIVE_KEYS": "false"}),
                        mock.patch.object(shop, "stripe", side_effect=self.fake_stripe)]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()

    def fake_stripe(self, path, params, idempotency_key=None):
        self.assertEqual(path, "checkout/sessions")
        self.assertTrue(idempotency_key.startswith("piper-checkout-"))
        sid = f"cs_test_{len(self.sessions):04d}" + "a" * 20
        self.sessions.append((sid, params))
        return {"id": sid, "url": f"https://checkout.stripe.com/c/pay/{sid}"}

    def call(self, *a, **k):
        r = shop.handler(event(*a, **k), None)
        return r["statusCode"], json.loads(r["body"])

    def checkout(self, items):
        return self.call("POST", "/checkout", {"items": items})

    def webhook(self, kind, order_id, **obj):
        payload = json.dumps({"id": f"evt_{kind}_{order_id[:6]}", "type": kind,
                              "data": {"object": {"metadata": {"order_id": order_id}, **obj}}})
        return self.call("POST", "/webhook", raw=payload, headers=signed(payload))

    # ---------------------------------------------------------------- products

    def test_products_hide_draft_prices_and_report_sales_flag(self):
        status, body = self.call("GET", "/products")
        self.assertEqual(status, 200)
        self.assertTrue(body["sales_enabled"])
        by_id = {p["id"]: p for p in body["products"]}
        self.assertEqual(by_id["classic"], {"id": "classic", "status": "active", "price_cents": 650, "stock": 5})
        self.assertEqual(by_id["party-pack"]["price_cents"], None)

    # ---------------------------------------------------------------- checkout

    def test_checkout_uses_server_prices_and_reserves_stock(self):
        status, body = self.checkout([{"id": "classic", "quantity": 2, "price_cents": 1}])
        self.assertEqual(status, 200)
        self.assertTrue(body["url"].startswith("https://checkout.stripe.com/"))
        _, params = self.sessions[0]
        self.assertEqual(params["line_items[0][price_data][unit_amount]"], "650")
        self.assertEqual(params["line_items[0][quantity]"], "2")
        self.assertEqual(self.store.stock("classic"), 3)
        order = self.store.orders()[0]
        self.assertEqual((order["status"], order["total_cents"], order["mode"]), ("pending", 1300, "test"))

    def test_cart_total_matches_sum_of_lines(self):
        status, _ = self.checkout([{"id": "classic", "quantity": 3}, {"id": "grape", "quantity": 1}])
        self.assertEqual(status, 200)
        self.assertEqual(self.store.orders()[0]["total_cents"], 3 * 650 + 700)

    def test_sales_disabled_blocks_checkout(self):
        with mock.patch.dict(os.environ, {"SALES_ENABLED": "false"}):
            status, body = self.checkout([{"id": "classic", "quantity": 1}])
        self.assertEqual((status, body["error"]), (403, "sales_disabled"))
        self.assertEqual(self.store.stock("classic"), 5)
        self.assertEqual(self.sessions, [])

    def test_live_key_refused_without_approval(self):
        shop._secret["stripe_secret_key"] = "sk_live_" + "x" * 24
        status, body = self.checkout([{"id": "classic", "quantity": 1}])
        self.assertEqual((status, body["error"]), (503, "not_configured"))
        self.assertEqual(self.store.stock("classic"), 5)

    def test_draft_product_cannot_be_bought(self):
        status, body = self.checkout([{"id": "party-pack", "quantity": 1}])
        self.assertEqual((status, body["error"], body["unavailable"]), (409, "unavailable", ["party-pack"]))

    def test_out_of_stock_releases_other_reservations(self):
        status, body = self.checkout([{"id": "classic", "quantity": 2}, {"id": "grape", "quantity": 2}])
        self.assertEqual((status, body["sold_out"]), (409, ["grape"]))
        self.assertEqual((self.store.stock("classic"), self.store.stock("grape")), (5, 1))
        self.assertEqual(self.sessions, [])

    def test_last_item_sells_once(self):
        self.assertEqual(self.checkout([{"id": "grape", "quantity": 1}])[0], 200)
        status, body = self.checkout([{"id": "grape", "quantity": 1}])
        self.assertEqual((status, body["error"]), (409, "sold_out"))
        self.assertEqual(self.store.stock("grape"), 0)

    def test_input_validation(self):
        bad = [{"items": []}, {"items": "classic"}, {"items": [{"id": "classic", "quantity": 0}]},
               {"items": [{"id": "classic", "quantity": 21}]}, {"items": [{"id": "classic", "quantity": True}]},
               {"items": [{"id": "classic", "quantity": 1.5}]}, {"items": [{"id": "../x", "quantity": 1}]},
               {"items": [{"id": "classic", "quantity": 1}, {"id": "classic", "quantity": 1}]},
               {"items": [{"id": f"p{i}", "quantity": 1} for i in range(11)]}]
        for body in bad:
            with self.subTest(body=body):
                self.store.hits.clear()
                self.assertEqual(self.call("POST", "/checkout", body)[0], 400)
        self.store.hits.clear()
        self.assertEqual(self.call("POST", "/checkout", raw="not json")[0], 400)
        self.assertEqual(self.call("POST", "/checkout", raw="x" * 5000)[0], 413)
        self.assertEqual(self.store.stock("classic"), 5)

    def test_stripe_failure_releases_stock_and_cancels_order(self):
        def boom(*a, **k):
            raise shop.ApiError(502, "payment_provider", "down")
        with mock.patch.object(shop, "stripe", side_effect=boom):
            status, _ = self.checkout([{"id": "classic", "quantity": 2}])
        self.assertEqual(status, 502)
        self.assertEqual(self.store.stock("classic"), 5)
        self.assertEqual(self.store.orders()[0]["status"], "canceled")

    def test_rate_limit(self):
        codes = [self.checkout([{"id": "classic", "quantity": 1}])[0] for _ in range(12)]
        self.assertEqual(codes.count(429), 2)

    def test_unknown_route(self):
        self.assertEqual(self.call("GET", "/admin")[0], 404)
        self.assertEqual(self.call("DELETE", "/products")[0], 404)

    # ---------------------------------------------------------------- webhooks

    def place(self, qty=2):
        self.checkout([{"id": "classic", "quantity": qty}])
        return self.store.orders()[-1]["pk"].split("#")[1], self.sessions[-1][0]

    def test_completed_marks_paid_and_order_page_shows_it(self):
        order_id, sid = self.place()
        status, _ = self.webhook("checkout.session.completed", order_id, payment_status="paid",
                                 amount_total=1300, amount_subtotal=1300, payment_intent="pi_1")
        self.assertEqual(status, 200)
        status, body = self.call("GET", "/order", query={"session_id": sid})
        self.assertEqual((status, body["status"], body["total_cents"]), (200, "paid", 1300))
        self.assertEqual(body["items"], [{"name": "Classic", "quantity": 2}])
        self.assertNotIn("email", json.dumps(body))

    def test_webhook_replay_is_idempotent(self):
        order_id, _ = self.place()
        for _ in range(3):
            self.assertEqual(self.webhook("checkout.session.completed", order_id, payment_status="paid",
                                          amount_total=1300, amount_subtotal=1300)[0], 200)
        self.assertEqual(self.store.orders()[0]["status"], "paid")
        self.assertEqual(self.store.stock("classic"), 3)

    def test_expired_session_releases_stock_once(self):
        order_id, _ = self.place(3)
        for _ in range(3):
            self.webhook("checkout.session.expired", order_id)
        self.assertEqual(self.store.orders()[0]["status"], "canceled")
        self.assertEqual(self.store.stock("classic"), 5)

    def test_failed_async_payment_releases_stock(self):
        order_id, _ = self.place(1)
        self.webhook("checkout.session.completed", order_id, payment_status="unpaid")
        self.assertEqual(self.store.orders()[0]["status"], "pending")
        self.webhook("checkout.session.async_payment_failed", order_id)
        self.assertEqual((self.store.orders()[0]["status"], self.store.stock("classic")), ("canceled", 5))

    def test_paid_order_is_not_canceled_by_late_expiry(self):
        order_id, _ = self.place(1)
        self.webhook("checkout.session.completed", order_id, payment_status="paid", amount_total=650)
        self.webhook("checkout.session.expired", order_id)
        self.assertEqual((self.store.orders()[0]["status"], self.store.stock("classic")), ("paid", 4))

    def test_amount_mismatch_flags_review(self):
        order_id, _ = self.place(1)
        self.webhook("checkout.session.completed", order_id, payment_status="paid", amount_total=1, amount_subtotal=1)
        self.assertTrue(self.store.orders()[0]["needs_review"])

    def test_refund(self):
        order_id, _ = self.place(1)
        self.webhook("checkout.session.completed", order_id, payment_status="paid", amount_total=650, payment_intent="pi_9")
        payload = json.dumps({"id": "evt_r", "type": "charge.refunded",
                              "data": {"object": {"payment_intent": "pi_9", "amount": 650, "amount_refunded": 650}}})
        self.assertEqual(self.call("POST", "/webhook", raw=payload, headers=signed(payload))[0], 200)
        self.assertEqual(self.store.orders()[0]["status"], "refunded")
        self.assertEqual(self.store.stock("classic"), 4)  # food is never restocked

    def test_bad_signatures_rejected(self):
        order_id, _ = self.place(1)
        payload = json.dumps({"id": "evt_x", "type": "checkout.session.completed",
                              "data": {"object": {"metadata": {"order_id": order_id}, "payment_status": "paid"}}})
        cases = {"missing": {}, "wrong secret": signed(payload, secret="whsec_other"),
                 "too old": signed(payload, ts=time.time() - 600), "garbage": {"Stripe-Signature": "t=abc,v1=zz"}}
        for name, headers in cases.items():
            with self.subTest(name):
                self.assertEqual(self.call("POST", "/webhook", raw=payload, headers=headers)[0], 400)
        tampered = payload.replace('"paid"', '"paid" ')
        self.assertEqual(self.call("POST", "/webhook", raw=tampered, headers=signed(payload))[0], 400)
        self.assertEqual(self.store.orders()[0]["status"], "pending")

    def test_order_lookup_validation(self):
        self.assertEqual(self.call("GET", "/order", query={"session_id": "nope"})[0], 400)
        self.assertEqual(self.call("GET", "/order", query={"session_id": "cs_test_" + "z" * 20})[0], 404)

    def test_logs_hold_no_customer_data(self):
        order_id, _ = self.place(1)
        with self.assertLogs(shop.log, "INFO") as logs:
            self.webhook("checkout.session.completed", order_id, payment_status="paid", amount_total=650,
                         customer_details={"email": "parent@example.com", "name": "Someone"})
        self.assertNotIn("example.com", "\n".join(logs.output))
        self.assertNotIn("parent@", json.dumps(self.store.items))


class MarshalTest(unittest.TestCase):
    def test_round_trip(self):
        d = {"a": 1, "b": "x", "c": [1, {"d": True}], "e": None}
        self.assertEqual(shop.unmarshal(shop.marshal(d)), {"a": 1, "b": "x", "c": [1, {"d": True}]})


if __name__ == "__main__":
    unittest.main()
