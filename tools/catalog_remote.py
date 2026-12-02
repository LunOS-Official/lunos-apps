from urllib.parse import urlsplit

HF_BUCKET = "lunos-official/lun-store"
HF_BASE_URL = f"https://huggingface.co/buckets/{HF_BUCKET}/resolve/"


def remote_url(row):
    for key in ("downloadUrl", "package", "url", "file"):
        value = str(row.get(key) or "").strip()
        parsed = urlsplit(value)
        if parsed.scheme in ("https", "http") and parsed.netloc:
            if "raw.githubusercontent.com" == parsed.netloc and "/lunos-apps/" in parsed.path:
                continue
            return value
    return ""


def version_rows(item):
    inherited = {key: item[key] for key in ("id", "name", "type", "publisher") if key in item}
    versions = [dict(inherited, **row) for row in item.get("versions", []) if isinstance(row, dict)]
    versions.append({key: value for key, value in item.items() if key != "versions"})
    return versions


def version_id(row):
    return str(row.get("id") or ""), str(row.get("version") or row.get("appVersion") or "")


def preserve_remote_versions(previous, fresh):
    merged = {version_id(row): row for row in fresh}
    kept = set()
    for item in previous:
        for row in version_rows(item):
            url = remote_url(row)
            key = version_id(row)
            if not url or not all(key) or not row.get("type"):
                continue
            row = dict(row, downloadUrl=url, package=url, url=url)
            merged[key] = row
            kept.add(key)
    return list(merged.values()), len(kept)
