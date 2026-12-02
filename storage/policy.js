export const HF_BUCKET = "lunos-official/lun-store";
export const HF_BASE_URL = `https://huggingface.co/buckets/${HF_BUCKET}/resolve/`;
export const GITHUB_PACKAGE_LIMIT = 5 * 1024 * 1024;
export const RESOURCE_FOLDERS = Object.freeze({
  theme: "themes", wallpaper: "wallpapers", "live-wallpaper": "live-wallpapers",
  icon: "icons", font: "fonts", cursor: "cursors", sound: "sounds"
});

export function usesHf(kind, manifest, size) {
  return Object.hasOwn(RESOURCE_FOLDERS, kind || manifest.type || "") || size >= GITHUB_PACKAGE_LIMIT;
}

export function hfUrl(path) {
  return HF_BASE_URL + path.split("/").map(encodeURIComponent).join("/");
}

export function hfPath(value) {
  if (typeof value !== "string" || !value.startsWith(HF_BASE_URL)) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash || !url.href.startsWith(HF_BASE_URL)) return null;
    const parts = value.slice(HF_BASE_URL.length).split("/").map(decodeURIComponent);
    if (parts.some(part => !part || part === "." || part === ".." || /[\\/\x00-\x1f\x7f]/.test(part))) return null;
    return parts.join("/");
  } catch {
    return null;
  }
}

export function storagePlan(kind, manifest, size, developer, sha256) {
  const extension = kind ? ".zip" : ".ln";
  if (!usesHf(kind, manifest, size)) {
    const path = `packages/${developer}/${manifest.id}/${manifest.appVersion}${extension}`;
    return { storage: "github", path, package: path, url: path };
  }
  const type = kind || manifest.type;
  const folder = Object.hasOwn(RESOURCE_FOLDERS, type) ? RESOURCE_FOLDERS[type] : "packages";
  const path = `${folder}/${developer}/${manifest.id}/${manifest.appVersion}/${sha256}${extension}`;
  const url = hfUrl(path);
  return { storage: "hf", path, package: url, url, downloadUrl: url, hfPath: path, hfBucket: HF_BUCKET, hfBaseUrl: HF_BASE_URL };
}

export function ownedHfPath(path, developer, appId) {
  const folders = [...Object.values(RESOURCE_FOLDERS), "packages", "media"];
  return folders.some(folder => path.startsWith(`${folder}/${developer}/${appId}/`)) && hfPath(hfUrl(path)) === path;
}

export function catalogStorage(plan) {
  return {
    storage: plan.storage, package: plan.package, url: plan.url,
    downloadUrl: plan.downloadUrl, hfPath: plan.hfPath,
    hfBucket: plan.hfBucket, hfBaseUrl: plan.hfBaseUrl
  };
}
