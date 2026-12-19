"""Absolute script path for Windows logon and manual background launch."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from review.windows import background  # noqa: E402

background()
