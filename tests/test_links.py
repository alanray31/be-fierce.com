import json
import re
import unittest
from pathlib import Path
from urllib.parse import urljoin, urlsplit

ROOT = Path(__file__).resolve().parent.parent
CFG = json.loads((ROOT / "deploy.json").read_text())
# Live objects that pages use but this repository does not deploy.
UNMANAGED = {"image/Mahommesrc", *CFG["protected_keys"]}
KEYS = {o["key"] for o in CFG["objects"]} | UNMANAGED
LINK = re.compile(r"""(?:href|src)\s*=\s*["']([^"'$]+)["']|url\(["']?([^"')]+)|["'](/(?:assets|image|nfl)/[^"'\s]*)["']""")


class Links(unittest.TestCase):
    def test_internal_links_are_deployed(self):
        for obj in CFG["objects"]:
            if not obj["content_type"].startswith("text/html"):
                continue
            page = "https://be-fierce.com/" + obj["key"]
            for match in LINK.finditer((ROOT / "site" / obj["file"]).read_text()):
                url = urlsplit(urljoin(page, next(filter(None, match.groups()))))
                if url.scheme == "https" and url.netloc == "be-fierce.com":
                    with self.subTest(page=obj["key"], link=url.path):
                        self.assertIn(url.path.lstrip("/") or "index.html", KEYS)

    def test_pages_do_not_use_private_s3_links(self):
        for path in (ROOT / "site").rglob("*.html"):
            with self.subTest(page=path.name):
                self.assertNotRegex(path.read_text(), r"s3[.\w-]*\.amazonaws\.com")


if __name__ == "__main__":
    unittest.main()
