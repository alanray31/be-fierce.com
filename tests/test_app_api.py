import importlib
import json
import os
import sys
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend/app-api"))
api = importlib.import_module("app_api")

ENV = {"SECRET_ID": "s", "PRICE_ID": "price_1", "PAYMENT_LINK": "plink_1"}
SEC = {"signing_key": "k" * 64, "stripe_key": "rk_live_x", "_at": 1e18}
SID = "cs_live_" + "a" * 40


def event(path, body=None, method="POST"):
    return {"requestContext": {"http": {"path": path, "method": method}}, "body": json.dumps(body or {})}


def call(path, body=None, stripe=None, method="POST", sec=SEC):
    api._secret.clear()
    api._secret.update(sec)
    sent = []
    with mock.patch.object(api, "stripe", side_effect=stripe or (lambda *a, **k: None)), \
            mock.patch.object(api, "send_restore", side_effect=lambda e, u: sent.append((e, u))):
        r = api.handler(event(path, body, method), None)
    return r["statusCode"], json.loads(r["body"]), sent


SUB = {"status": "trialing", "trial_end": 2000000000, "created": 5, "cancel_at_period_end": False}


@mock.patch.dict(os.environ, ENV)
class AppApi(unittest.TestCase):
    def test_tokens_are_signed_and_expire(self):
        t = api.sign({"c": "cus_1", "x": time.time() + 60}, "key")
        self.assertEqual(api.unsign(t, "key")["c"], "cus_1")
        self.assertIsNone(api.unsign(t, "other"))
        self.assertIsNone(api.unsign(t[:-2] + "AA", "key"))
        self.assertIsNone(api.unsign(api.sign({"c": "cus_1", "x": time.time() - 1}, "key"), "key"))

    def test_verify_grants_a_pass_for_this_payment_link_only(self):
        good = {"payment_link": "plink_1", "status": "complete", "customer": "cus_1", "subscription": SUB}
        code, out, _ = call("/verify", {"session_id": SID}, lambda m, p, k, q=None: good)
        self.assertEqual((code, out["active"], out["status"]), (200, True, "trialing"))
        self.assertEqual(api.unsign(out["token"], SEC["signing_key"])["c"], "cus_1")
        other = dict(good, payment_link="plink_other")
        self.assertEqual(call("/verify", {"session_id": SID}, lambda *a: other)[:2], (403, {"active": False}))
        self.assertEqual(call("/verify", {"session_id": "x"})[0], 400)

    def test_status_refreshes_and_ends_when_cancelled(self):
        token = api.sign({"c": "cus_1", "x": time.time() + 60}, SEC["signing_key"])
        code, out, _ = call("/status", {"token": token}, lambda *a: {"data": [SUB]})
        self.assertTrue(out["active"])
        code, out, _ = call("/status", {"token": token}, lambda *a: {"data": [dict(SUB, status="canceled")]})
        self.assertEqual(out, {"active": False})
        self.assertEqual(call("/status", {"token": "v1.bad.bad"})[0], 401)

    def test_restore_gives_the_same_answer_and_emails_only_subscribers(self):
        def stripe(m, path, k, q=None):
            if path == "customers":
                return {"data": [{"id": "cus_1"}]} if q["email"] == "fan@example.com" else {"data": []}
            return {"data": [SUB]}
        a = call("/restore", {"email": "fan@example.com"}, stripe)
        b = call("/restore", {"email": "nobody@example.com"}, stripe)
        self.assertEqual(a[:2], b[:2])
        self.assertEqual([e for e, _ in a[2]], ["fan@example.com"])
        self.assertEqual(b[2], [])
        link = a[2][0][1].split("restore=")[1]
        self.assertTrue(api.unsign(api.urllib.parse.unquote(link), SEC["signing_key"])["r"])

    def test_portal_refuses_restore_links(self):
        restore = api.sign({"c": "cus_1", "r": 1, "x": time.time() + 60}, SEC["signing_key"])
        self.assertEqual(call("/portal", {"token": restore})[0], 401)

    def test_not_configured_until_stripe_key_is_added(self):
        sec = {"signing_key": "k" * 64, "stripe_key": "", "_at": 1e18}
        self.assertEqual(call("/health", method="GET", sec=sec)[1], {"configured": False})
        self.assertEqual(call("/verify", {"session_id": SID}, sec=sec)[0], 503)

    def test_stripe_key_can_come_from_a_shared_secret(self):
        store = {"app": '{"signing_key": "s", "stripe_key": ""}', "shared": '{"Stripe_secret_key": "sk_live_shared"}', "plain": " sk_live_plain\n"}
        for env, want in (({"STRIPE_SECRET_ID": "shared", "STRIPE_SECRET_FIELD": "Stripe_secret_key"}, "sk_live_shared"),
                          ({"STRIPE_SECRET_ID": "plain"}, "sk_live_plain"), ({}, "")):
            with self.subTest(env), mock.patch.dict(os.environ, dict(ENV, SECRET_ID="app", **env), clear=True), \
                    mock.patch.object(api, "read_secret", side_effect=store.__getitem__):
                api._secret.clear()
                self.assertEqual(api.secret()["stripe_key"], want)
                self.assertEqual(api.secret()["signing_key"], "s")

    def test_rejects_unknown_routes_and_bad_bodies(self):
        self.assertEqual(call("/nope")[0], 404)
        api._secret.update(SEC)
        r = api.handler({"requestContext": {"http": {"path": "/status", "method": "POST"}}, "body": "{bad"}, None)
        self.assertEqual(r["statusCode"], 400)

    def test_stripe_failures_do_not_leak(self):
        def boom(*a):
            raise RuntimeError("secret details")
        code, out, _ = call("/verify", {"session_id": SID}, boom)
        self.assertEqual((code, out), (502, {"error": "unavailable"}))


if __name__ == "__main__":
    unittest.main()
