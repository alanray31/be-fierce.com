import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import deploy  # noqa: E402

HTML = {"key": "index.html", "file": "index.html", "content_type": "text/html"}


class Manifest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        (self.root / "site").mkdir()
        (self.root / "site/index.html").write_text("hi")
        self.cfg = {"objects": [dict(HTML)], "functions": [], "protected_keys": ["nfl/data.json"]}

    def test_repository_manifest_is_valid(self):
        self.assertEqual(deploy.check(deploy.load()), [])

    def test_accepts_a_valid_manifest(self):
        self.assertEqual(deploy.check(self.cfg, self.root), [])

    def test_rejects_protected_and_duplicate_keys(self):
        self.cfg["objects"] += [dict(HTML), {**HTML, "key": "nfl/data.json"}]
        errors = "\n".join(deploy.check(self.cfg, self.root))
        self.assertIn("duplicate key: index.html", errors)
        self.assertIn("protected key", errors)

    def test_rejects_missing_unlisted_and_outside_files(self):
        (self.root / "site/extra.txt").write_text("x")
        self.cfg["objects"] += [{**HTML, "key": "a", "file": "nope"}, {**HTML, "key": "b", "file": "../x"}]
        errors = "\n".join(deploy.check(self.cfg, self.root))
        for text in ("missing file: nope", "outside site/: ../x", "not in the manifest: extra.txt"):
            self.assertIn(text, errors)


class Deploy(unittest.TestCase):
    cfg = {"bucket": "b", "account": "1", "distribution": "D", "protected_keys": ["nfl/data.json"],
           "objects": [], "functions": [], "smoke_tests": []}

    def test_never_writes_a_protected_key(self):
        with mock.patch.object(deploy, "aws") as aws, self.assertRaises(deploy.DeployError):
            deploy.put_object(self.cfg, {**HTML, "key": "nfl/data.json"})
        aws.assert_not_called()

    def test_zip_is_repeatable_and_complete(self):
        files = {"b.py": b"2", "handler.py": b"1"}
        self.assertEqual(deploy.build_zip(files), deploy.build_zip(dict(reversed(files.items()))))
        self.assertEqual(deploy.zip_files(deploy.build_zip(files)), files)

    def test_php_package_preserves_relative_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "public/assets").mkdir(parents=True)
            (root / "public/index.php").write_text("<?php")
            (root / "public/assets/app.js").write_text("ok")
            files = deploy.sources(root, "php")
        self.assertEqual(set(files), {"public/index.php", "public/assets/app.js"})
        self.assertEqual(deploy.zip_files(deploy.build_zip(files)), files)

    def test_no_changes_means_no_writes(self):
        with mock.patch.object(deploy, "plan", return_value=([], [])), \
                mock.patch.object(deploy, "aws") as aws:
            deploy.apply(self.cfg)
        aws.assert_not_called()

    def test_uploads_html_last(self):
        css = {"key": "a.css", "file": "a.css", "content_type": "text/css"}
        order = []
        with mock.patch.object(deploy, "plan", side_effect=[([HTML, css], []), ([], [])]), \
                mock.patch.object(deploy, "put_object", side_effect=lambda c, o: order.append(o["key"])), \
                mock.patch.object(deploy, "aws", return_value={"Invalidation": {"Id": "I"}}):
            deploy.apply(self.cfg)
        self.assertEqual(order, ["a.css", "index.html"])

    def test_fails_if_aws_still_differs(self):
        with mock.patch.object(deploy, "plan", return_value=([HTML], [])), \
                mock.patch.object(deploy, "put_object"), \
                mock.patch.object(deploy, "aws", return_value={"Invalidation": {"Id": "I"}}), \
                self.assertRaises(deploy.DeployError):
            deploy.apply(self.cfg)

    def test_invalidates_exact_paths(self):
        paths = deploy.invalidation_paths([HTML, {"key": "nfl"}, {"key": "nfl/"}, {"key": "a b"}])
        self.assertEqual(paths, ["/", "/a%20b", "/index.html", "/nfl", "/nfl/"])

    def test_has_no_delete_calls(self):
        text = (ROOT / "scripts/deploy.py").read_text()
        for word in ("delete-object", "delete-function", '"--delete"', '"sync"'):
            self.assertNotIn(word, text)

    def test_manifest_uses_the_expected_account(self):
        cfg = json.loads((ROOT / "deploy.json").read_text())
        self.assertEqual((cfg["account"], cfg["region"]), ("856551316572", "us-east-1"))


if __name__ == "__main__":
    unittest.main()
