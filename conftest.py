"""Test isolation: every pytest run gets its own throw-away database and encryption key."""
import os
import tempfile
from pathlib import Path

from cryptography.fernet import Fernet

_tmp = Path(tempfile.mkdtemp(prefix="anchor-test-"))
os.environ["ANCHOR_DB"] = str(_tmp / "anchor.db")
os.environ["ANCHOR_SECRET_KEY"] = Fernet.generate_key().decode()

# coded by adhyayan kiran kumar
