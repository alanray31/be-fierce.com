import email
import email.policy
import importlib
import io
import json
import os
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend/mail-forwarder"))
fwd = importlib.import_module("forwarder")

RAW = (b"From: Jane Doe <jane@example.org>\r\nTo: FierceFam@be-fierce.com\r\nSubject: Hello\r\n"
       b"Message-ID: <1@example.org>\r\nDKIM-Signature: v=1; a=rsa-sha256\r\nReturn-Path: <jane@example.org>\r\n"
       b"Content-Type: text/plain\r\n\r\nHi family\r\n")
ENV = {
    "MAIL_BUCKET": "mail-bucket",
    "MAIL_PREFIX": "inbound/fiercefam/",
    "FORWARD_MAP": json.dumps({"fiercefam@be-fierce.com": {"label": "FierceFam", "to": ["family@example.com"]}}),
}


def event(recipient="fiercefam@be-fierce.com", spam="PASS", virus="PASS"):
    return {"Records": [{"ses": {
        "mail": {"messageId": "abc123"},
        "receipt": {"recipients": [recipient], "spamVerdict": {"status": spam}, "virusVerdict": {"status": virus}},
    }}]}


class Fakes:
    def __init__(self):
        self.s3 = mock.Mock()
        self.s3.get_object.return_value = {"Body": io.BytesIO(RAW)}
        self.ses = mock.Mock()
        self.ses.send_email.return_value = {"MessageId": "out-1"}

    def __call__(self, name):
        return {"s3": self.s3, "sesv2": self.ses}[name]


@mock.patch.dict(os.environ, ENV)
class MailForwarder(unittest.TestCase):
    def run_handler(self, ev):
        fakes = Fakes()
        with mock.patch.object(fwd, "client", fakes):
            out = fwd.handler(ev, None)
        return out, fakes

    def test_rewrites_sender_and_keeps_reply_path(self):
        msg = email.message_from_bytes(fwd.rewrite(RAW, "fiercefam@be-fierce.com", "FierceFam"), policy=email.policy.SMTP)
        self.assertEqual(msg["From"], "Jane Doe via FierceFam <fiercefam@be-fierce.com>")
        self.assertEqual(msg["Reply-To"], "Jane Doe <jane@example.org>")
        self.assertEqual(msg["Subject"], "Hello")
        for header in ("DKIM-Signature", "Return-Path", "Message-ID"):
            self.assertIsNone(msg[header], header)
        self.assertIn("Hi family", msg.get_content())

    def test_keeps_an_existing_reply_to(self):
        raw = RAW.replace(b"Subject:", b"Reply-To: replies@example.org\r\nSubject:")
        msg = email.message_from_bytes(fwd.rewrite(raw, "fiercefam@be-fierce.com", "FierceFam"), policy=email.policy.SMTP)
        self.assertEqual(msg["Reply-To"], "replies@example.org")

    def test_forwards_to_the_mapped_address_from_the_receiving_address(self):
        out, fakes = self.run_handler(event("FierceFam@be-fierce.com"))
        self.assertEqual(out, {"forwarded": 1})
        fakes.s3.get_object.assert_called_once_with(Bucket="mail-bucket", Key="inbound/fiercefam/abc123")
        kwargs = fakes.ses.send_email.call_args.kwargs
        self.assertEqual(kwargs["FromEmailAddress"], "fiercefam@be-fierce.com")
        self.assertEqual(kwargs["Destination"], {"ToAddresses": ["family@example.com"]})

    def test_drops_spam_and_viruses(self):
        for verdicts in ({"spam": "FAIL"}, {"virus": "FAIL"}):
            with self.subTest(verdicts):
                out, fakes = self.run_handler(event(**verdicts))
                self.assertEqual(out, {"forwarded": 0})
                fakes.ses.send_email.assert_not_called()

    def test_ignores_unmapped_recipients(self):
        out, fakes = self.run_handler(event("someone@be-fierce.com"))
        self.assertEqual(out, {"forwarded": 0})
        fakes.ses.send_email.assert_not_called()


if __name__ == "__main__":
    unittest.main()
