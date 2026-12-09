import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


class ProfessorPortal(unittest.TestCase):
    def test_php_security_and_routing_cases(self):
        subprocess.run(
            ["php", str(ROOT / "tests" / "professor_portal_test.php")],
            cwd=ROOT,
            check=True,
            capture_output=True,
            text=True,
        )


if __name__ == "__main__":
    unittest.main()
