# Map wheel transports from a uv-exported PEP 751 lock to verified local bytes.
# This runs inside the already verified managed interpreter. uv still selects
# the platform wheel, verifies its locked hash, and installs it into the venv.
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import tomllib
from urllib.parse import unquote, urlsplit

lock, shared, cache = map(Path, sys.argv[1:])
text = lock.read_text(encoding="utf-8")
count = 0
for package in tomllib.loads(text)["packages"]:
    for wheel in package.get("wheels", []):
        url = wheel.get("url", "")
        digest = wheel.get("hashes", {}).get("sha256", "")
        name = unquote(urlsplit(url).path.rsplit("/", 1)[-1])
        if not name.endswith(".whl") or Path(name).name != name:
            continue
        if len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest):
            continue
        original = shared / name
        if not original.is_file():
            continue
        target = cache / "verified-wheels" / digest / name
        if not target.is_file():
            target.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as output:
                tmp = Path(output.name)
                try:
                    hasher = hashlib.sha256()
                    with original.open("rb") as source:
                        while block := source.read(1024*1024):
                            hasher.update(block)
                            output.write(block)
                    if hasher.hexdigest() != digest:
                        raise ValueError(f"shared wheel checksum mismatch: {name}")
                    output.flush()
                    os.fsync(output.fileno())
                    output.close()
                    os.replace(tmp, target)
                finally:
                    output.close()
                    tmp.unlink(missing_ok=True)
        before = "url = " + json.dumps(url, ensure_ascii=False)
        after = "url = " + json.dumps(target.absolute().as_uri(), ensure_ascii=False)
        if before in text:
            text = text.replace(before, after)
            count += 1
if count:
    lock.write_text(text, encoding="utf-8")
print(count)
