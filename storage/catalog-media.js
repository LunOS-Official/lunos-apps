import { uploadHfFile, requireHfSecret } from "./hf-bucket.js";

const EXTENSIONS = Object.freeze({
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/avif": "avif",
  "image/gif": "gif", "image/svg+xml": "svg", "image/x-icon": "ico", "image/bmp": "bmp",
  "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/ogg": "ogg",
  "audio/flac": "flac", "audio/mp4": "m4a", "video/mp4": "mp4", "video/webm": "webm",
  "font/woff": "woff", "font/woff2": "woff2", "font/ttf": "ttf", "font/otf": "otf"
});
const invalid = message => Object.assign(Error(message), { status: 400, code: "INVALID_CATALOG_MEDIA" });

export async function catalogMedia(env, manifest, developer) {
  const uploads = new Map();
  const prefix = `media/${developer}/${manifest.id}/${manifest.appVersion}/`;
  async function walk(value, depth = 0) {
    if (depth > 32) throw invalid("Manifest nesting is too deep.");
    if (typeof value === "string") {
      if (/^blob:/i.test(value)) throw invalid("Temporary blob URLs cannot be published. Include media in the package or use a permanent HF URL.");
      if (!/^data:/i.test(value)) return value;
      const match = value.match(/^data:([^;,]+)(;base64)?,([\s\S]*)$/i);
      const mime = match?.[1].toLowerCase();
      if (!match || !Object.hasOwn(EXTENSIONS, mime)) throw invalid("Unsupported inline media. Include this file inside the package instead of the catalog.");
      requireHfSecret(env);
      let bytes;
      try {
        bytes = match[2] ? Uint8Array.from(atob(match[3]), char => char.charCodeAt(0)) : new TextEncoder().encode(decodeURIComponent(match[3]));
      } catch {
        throw invalid("Invalid inline media encoding.");
      }
      if (!bytes.length) throw invalid("Inline media is empty.");
      const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(byte => byte.toString(16).padStart(2, "0")).join("");
      const path = `${prefix}${hash}.${EXTENSIONS[mime]}`;
      if (!uploads.has(path)) uploads.set(path, new Blob([bytes], { type: mime }));
      if (uploads.size > 32) throw invalid("Too many inline media files. Include them in the package instead.");
      return { mediaPath: path };
    }
    if (Array.isArray(value)) return Promise.all(value.map(item => walk(item, depth + 1)));
    if (value && typeof value === "object") {
      const entries = await Promise.all(Object.entries(value).map(async ([key, item]) => [key, await walk(item, depth + 1)]));
      return Object.fromEntries(entries);
    }
    return value;
  }
  const prepared = await walk(manifest);
  const urls = new Map();
  for (const [path, blob] of uploads) urls.set(path, await uploadHfFile(env, path, blob));
  function replace(value) {
    if (Array.isArray(value)) return value.map(replace);
    if (value && typeof value === "object") {
      if (Object.keys(value).length === 1 && urls.has(value.mediaPath)) return urls.get(value.mediaPath);
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replace(item)]));
    }
    return value;
  }
  return { manifest: replace(prepared), assets: [...urls.values()] };
}
