#!/usr/bin/env python3
import hashlib
import json
import os
import re
import sys
from pathlib import Path
from urllib.parse import quote

BUCKET = os.environ.get("LUN_STORE_BUCKET", "lunos-official/lun-store")
MAILBOX = {
    "theme": "themes", "wallpaper": "wallpapers", "live-wallpaper": "live-wallpapers",
    "icon": "icons", "font": "fonts", "cursor": "cursors", "sound": "sounds",
}
TYPES = set(MAILBOX) | {"gui", "cli", "widget", "runtime", "image", "audio", "video"}


def remote_path(ptype, pid, version, extension, sha256):
    folder = MAILBOX.get(ptype, "media" if ptype in {"image", "audio", "video"} else "packages")
    return f"{folder}/{pid}/{version}/{sha256}{extension}"


def main():
    if len(sys.argv) != 5:
        print("Usage: python hf/upload.py <local-file> <type> <id> <version>")
        print("Set HF_VAULT_SECRET (or HF_TOKEN for this local script). Install huggingface_hub>=1.5.0.")
        return 2
    local, ptype, pid, version = sys.argv[1:]
    ptype = ptype.strip().lower()
    path = Path(local)
    if ptype not in TYPES or not re.fullmatch(r"[a-z0-9][a-z0-9._-]{1,63}", pid) or not re.fullmatch(r"\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?", version):
        print("Invalid type, package id, or semantic version.")
        return 2
    if not path.is_file() or not path.stat().st_size:
        print("Choose an existing, non-empty file.")
        return 1
    token = (os.environ.get("HF_VAULT_SECRET") or os.environ.get("HF_TOKEN") or "").strip()
    if not token:
        print("HF_VAULT_SECRET / HF_TOKEN environment variable is missing.")
        return 1
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    sha = digest.hexdigest()
    remote = remote_path(ptype, pid, version, path.suffix.lower() or ".bin", sha)
    from huggingface_hub import HfApi
    api = HfApi(token=token)
    api.batch_bucket_files(bucket_id=BUCKET, add=[(path, remote)])
    metadata = api.get_bucket_file_metadata(BUCKET, remote)
    if metadata.size != path.stat().st_size:
        raise RuntimeError("HF size verification failed; do not update the catalog.")
    url = f"https://huggingface.co/buckets/{BUCKET}/resolve/{quote(remote, safe='/')}"
    print(json.dumps({
        "id": pid, "type": ptype, "version": version, "sha256": sha,
        "sizeBytes": path.stat().st_size, "storage": "hf", "hfBucket": BUCKET,
        "hfPath": remote, "downloadUrl": url, "package": url, "url": url,
    }, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
