import importlib
import sys
import unittest
from pathlib import Path

SOURCE = Path(__file__).resolve().parent.parent / "backend/nfl-predictor"
sys.path.insert(0, str(SOURCE))


class NflPredictor(unittest.TestCase):
    def test_every_module_imports(self):
        for path in SOURCE.glob("*.py"):
            with self.subTest(path.name):
                importlib.import_module(path.stem)

    def test_entry_point_exports_what_other_modules_need(self):
        import handler
        import handler_impl
        for name in ("handler", "last_modified_iso", "build_payload"):
            self.assertIs(getattr(handler, name), getattr(handler_impl, name))


if __name__ == "__main__":
    unittest.main()
