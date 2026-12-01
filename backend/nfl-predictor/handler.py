"""Lambda entry point. context.py and rosters.py also import from this module."""
from handler_impl import build_payload, handler, last_modified_iso  # noqa: F401
