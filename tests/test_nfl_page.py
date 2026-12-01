import re
import unittest
from pathlib import Path

PAGE = Path(__file__).resolve().parent.parent / "site/nfl"


class NflPage(unittest.TestCase):
    def test_script_ids_exist_in_the_page(self):
        for page, script in (("index.html", "app.js"), ("method.html", "method.js")):
            ids = set(re.findall(r'\bid="([\w-]+)"', (PAGE / page).read_text()))
            used = set(re.findall(r"""\$\('([\w-]+)'\)""", (PAGE / script).read_text()))
            self.assertEqual(used - ids, set(), page)

    def test_menu_links_point_to_real_sections(self):
        ids = set(re.findall(r'\bid="([\w-]+)"', (PAGE / "index.html").read_text()))
        for page in ("index.html", "method.html"):
            menu = re.search(r"<nav.*?</nav>", (PAGE / page).read_text(), re.S).group(0)
            self.assertEqual(set(re.findall(r'href="(?:/nfl/)?#([\w-]+)"', menu)) - ids, set(), page)

    def test_every_drop_down_has_a_label(self):
        html = (PAGE / "index.html").read_text()
        for name in re.findall(r'<select id="([\w-]+)"', html):
            self.assertIn(f'<label for="{name}">', html)


if __name__ == "__main__":
    unittest.main()
