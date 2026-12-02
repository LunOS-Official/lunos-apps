# HF Bucket — Lun Store files

Bucket: [`lunos-official/lun-store`](https://huggingface.co/buckets/lunos-official/lun-store), public read.

## Automatic Publisher uploads

The Cloudflare Worker uses **`HF_VAULT_SECRET`**, a server-only Hugging Face write token.
The browser only sends its LunOS session token to the Publisher, never an HF credential.

| Upload | Destination |
| --- | --- |
| Theme, wallpaper, live wallpaper, icon, font, cursor, sound pack | HF, regardless of size |
| LNPK application of 5 MiB or more | HF |
| Smaller LNPK application | Existing GitHub package path |
| Inline image/audio/video/font data in catalog metadata | HF; catalog stores public URLs |
| Catalog and listing metadata | GitHub `repository/index.json` |

Media inside a resource ZIP stays inside that ZIP, which is stored in HF; the Worker does not unpack/rewrite package binaries. The existing maximum package size is **25 MiB**.

Worker paths are immutable by content hash:

```text
themes/<publisher>/<id>/<version>/<sha256>.zip
wallpapers/<publisher>/<id>/<version>/<sha256>.zip
live-wallpapers/<publisher>/<id>/<version>/<sha256>.zip
icons/<publisher>/<id>/<version>/<sha256>.zip
fonts/<publisher>/<id>/<version>/<sha256>.zip
cursors/<publisher>/<id>/<version>/<sha256>.zip
sounds/<publisher>/<id>/<version>/<sha256>.zip
packages/<publisher>/<id>/<version>/<sha256>.ln
media/<publisher>/<id>/<version>/<sha256>.<extension>
```

Downloads use `/buckets/lunos-official/lun-store/resolve/<path>` — **no `main` revision**.
The catalog retains `downloadUrl`, `package`, `url`, SHA-256, size, and all prior versions.
HF failures stop publishing; resource bytes are never retried against GitHub.

See `HF-STORAGE-SETUP.md` in the repository root for Worker deployment.

## Manual file upload

Run this only when you intend to publish a file to the public bucket:

```sh
python -m pip install 'huggingface_hub>=1.5.0'
python hf/upload.py pack.zip theme example-theme 1.0.0
```

Supply `HF_VAULT_SECRET` or, for this local Python script only, `HF_TOKEN` through the environment. Do not put a token in source, command arguments, a public `.env` file, or chat.

The script uses the real `batch_bucket_files` API, verifies remote size, and prints the public URL, SHA-256, and catalog fields. Its manually managed paths omit the automatic publisher segment: `<type-folder>/<id>/<version>/<sha256>.<extension>`. Types `image`, `audio`, and `video` are supported for individual media files.

Previously misplaced GitHub files are **not automatically moved or deleted** by this patch. For an existing release, upload the unchanged bytes, verify the resulting public URL and SHA-256, then update the matching catalog version. Review a separate cleanup change before deleting old files. Git history is not rewritten.
