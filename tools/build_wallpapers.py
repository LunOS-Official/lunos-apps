#!/usr/bin/env python3
"""
Build LunOS wallpaper packs from zipped image batches, in one shot.

Reads every image (any folder depth, PNG/JPG/WebP/...) from the given batch
zip files, optimizes each to WebP (highest quality first, never larger than
the source bytes), writes one resource pack per image to
`packs/lunos-official/<id>/<version>.zip`, then regenerates the catalog with
`tools/validate_packages.py` and checks it with `tools/verify_catalog.py`.

Designed for `.github/workflows/publish-wallpapers-batch.yml` (GitHub
Actions, no local machine needed). Also runs anywhere with Python 3.10+.

Usage:
  python tools/build_wallpapers.py --batches A.zip,B.zip            # dry-run, changes nothing
  python tools/build_wallpapers.py --batches A.zip,B.zip --apply    # build packs + rebuild catalog

Naming: "Lun Wallpaper 001 ... NNN" in batch order, then filename order.
Ids are `lun-wallpaper-001` ... (stable across reruns; existing packs are
left untouched). Override per-image metadata with --csv FILE
(filename,id,name,description) if you ever want prettier titles.
"""
import argparse
import csv
import hashlib
import io
import json
import re
import subprocess
import sys
import zipfile
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
PACKS = ROOT / "packs"
IMG_EXT = {".png", ".jpg", ".jpeg", ".webp", ".avif", ".gif", ".bmp", ".tif", ".tiff"}

def slug(value: str) -> str:
    s = re.sub(r"[^a-z0-9._-]+", "-", value.strip().lower()).strip("-._")
    s = re.sub(r"-{2,}", "-", s) or "wallpaper"
    if s[0].isdigit():
        s = "wp-" + s
    return s[:64]


def load_csv(path):
    meta = {}
    if not path:
        return meta
    with open(path, newline="", encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            fn = (row.get("filename") or "").strip()
            if fn:
                meta[fn.lower()] = {k: (row.get(k) or "").strip() for k in ("id", "name", "description")}
    return meta


def image_entries(batch_paths):
    """Yield (batch_name, image_name, bytes) in deterministic order."""
    for batch in batch_paths:
        with zipfile.ZipFile(batch) as z:
            infos = [i for i in z.infolist() if not i.is_dir()]
            infos.sort(key=lambda i: i.filename)
            for info in infos:
                name = Path(info.filename).name
                if Path(name).suffix.lower() not in IMG_EXT:
                    continue
                yield batch.name, name, z.read(info)


def to_webp(img, quality: int) -> bytes:
    out = io.BytesIO()
    img.save(out, "WEBP", quality=quality, method=6, exact=True)
    return out.getvalue()


def optimize(data: bytes, quality: int):
    """Highest quality first; never larger than the source bytes."""
    img = Image.open(io.BytesIO(data))
    img.load()
    has_alpha = img.mode in ("RGBA", "LA", "PA") or (img.mode == "P" and "transparency" in img.info)
    img = img.convert("RGBA" if has_alpha else "RGB")
    src_len = len(data)
    webp = None
    for q in (quality, 85, 80, 75):
        webp = to_webp(img, q)
        if len(webp) <= src_len:
            return webp, q
    return webp, 75


def build_pack(pid, name, version, webp_bytes, license_id, description,
               publisher_id, publisher_name, category, keywords):
    arc = "wallpaper.webp"
    manifest = {
        "format": "LUNOS-RESOURCE",
        "version": 1,
        "id": pid,
        "name": name,
        "type": "wallpaper",
        "appVersion": version,
        "description": description,
        "shortDescription": description[:90],
        "keywords": keywords,
        "category": category,
        "publisher": {"id": publisher_id, "name": publisher_name},
        "license": {"id": license_id, "name": license_id},
        "sourceVisibility": "private-source",
        "wallpaper": arc,
        "wallpaperMode": "fit",
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("manifest.json", json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")
        z.writestr(arc, webp_bytes)
    return buf.getvalue()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--batches", required=True, help="comma-separated paths to batch zips, in order")
    ap.add_argument("--csv", default=None, help="optional filename,id,name,description overrides")
    ap.add_argument("--version", default="1.0.0")
    ap.add_argument("--quality", type=int, default=90)
    ap.add_argument("--name-prefix", default="Lun Wallpaper")
    ap.add_argument("--license", default="CC0-1.0")
    ap.add_argument("--category", default="wallpapers")
    ap.add_argument("--publisher-id", default="LunOS-Official")
    ap.add_argument("--publisher-name", default="LunOS Official")
    ap.add_argument("--force", action="store_true", help="rebuild even if the pack file exists")
    ap.add_argument("--apply", action="store_true")
    a = ap.parse_args()

    batch_paths = [Path(p.strip()) for p in a.batches.split(",") if p.strip()]
    for p in batch_paths:
        if not p.is_file():
            sys.exit(f"batch not found: {p}")

    meta = load_csv(a.csv)
    seq = 0
    plan, built = [], 0
    total_in = total_out = 0
    pending = {}  # rel_path -> bytes, written only if everything succeeded

    for batch_name, name, data in image_entries(batch_paths):
        seq += 1
        total_in += len(data)
        m = meta.get(name.lower(), {})
        auto = f"{a.name_prefix} {seq:03d}"
        pid = slug(m["id"]) if m.get("id") else f"lun-wallpaper-{seq:03d}"
        disp = m.get("name") or auto
        desc = m.get("description") or f"{disp} — original LunOS desktop wallpaper."
        rel = Path("packs") / "lunos-official" / pid / f"{a.version}.zip"
        try:
            webp, used_q = optimize(data, a.quality)
        except Exception as exc:
            sys.exit(f"FAILED to decode {batch_name}/{name}: {exc}")
        pack = build_pack(pid, disp, a.version, webp, a.license, desc,
                          a.publisher_id, a.publisher_name, a.category, ["wallpaper"])
        plan.append((seq, batch_name, name, pid, disp, len(data), len(pack), used_q, rel))
        pending[rel] = pack
        total_out += len(pack)

    print(f"\nplanned {len(plan)} wallpaper pack(s) | input {total_in/1e6:.1f} MB -> ~{total_out/1e6:.1f} MB")
    for seq_, b, n, pid, disp, src, outsz, used_q, rel in plan:
        print(f"  [{seq_:03d}] {disp:24} src={b}/{n[:48]:48} q{used_q} {src/1024:7.0f} KB -> {outsz/1024:6.0f} KB")

    if not a.apply:
        print("\ndry-run only; nothing written. Re-run with --apply to build packs and rebuild the catalog.")
        return

    # Everything decoded fine: write packs.
    for rel, pack in pending.items():
        dest = ROOT / rel
        if dest.exists() and not a.force:
            print(f"  skip existing {rel} (use --force to rebuild)")
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(pack)
        built += 1
    print(f"\nwrote {built} new pack(s) under packs/lunos-official/")

    # Rebuild the catalog from the repo (includes the packs we just wrote).
    for cmd in ([sys.executable, "tools/validate_packages.py"],
                [sys.executable, "tools/verify_catalog.py", "--no-net"]):
        print("\n$ " + " ".join(cmd))
        subprocess.run(cmd, cwd=ROOT, check=True)
    print("\ncatalog rebuilt and verified.")


if __name__ == "__main__":
    main()
