import { hfPath, hfUrl } from "./policy.js";

const githubBase = "https://raw.githubusercontent.com/LunOS-Official/lunos-apps/main/";

export async function downloadStoredPackage(req, env, url, { J, C }) {
  const path = url.searchParams.get("path") || "";
  const bucketPath = hfPath(path);
  const githubPath = /^(?:packages\/[A-Za-z0-9._\/-]+\.ln|packs\/[A-Za-z0-9._\/-]+\.zip)$/.test(path) && !path.split("/").some(part => !part || part === "." || part === "..");
  if (!bucketPath && !githubPath) return J({ error: "Invalid package path" }, 400, env, req);
  const target = bucketPath ? hfUrl(bucketPath) : githubBase + path;
  const headers = new Headers();
  for (const key of ["Range", "If-None-Match", "If-Modified-Since"]) {
    if (req.headers.has(key)) headers.set(key, req.headers.get(key));
  }
  try {
    const response = await fetch(target, { headers, redirect: "follow" });
    if (!response.ok && response.status !== 304 && response.status !== 416) {
      return J({ error: "Package download unavailable", status: response.status }, response.status === 404 ? 404 : 502, env, req);
    }
    const output = new Headers(response.headers);
    for (const [key, value] of Object.entries(C(env, req))) output.set(key, value);
    output.set("Access-Control-Expose-Headers", "Content-Length,Content-Range,Accept-Ranges,ETag,Content-Disposition");
    const filename = (bucketPath || path).split("/").pop().replace(/[^A-Za-z0-9._ -]/g, "_");
    output.set("Content-Disposition", `attachment; filename="${filename}"`);
    output.set("Cache-Control", "public, max-age=300");
    return new Response(response.body, { status: response.status, headers: output });
  } catch {
    return J({ error: "Package download failed. Retry when storage is available." }, 502, env, req);
  }
}
