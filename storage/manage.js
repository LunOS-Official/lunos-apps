import { hfPath, ownedHfPath } from "./policy.js";
import { deleteHfFiles, requireHfSecret } from "./hf-bucket.js";

export async function manageStoredApp(req, env, appId, action, api) {
  const { J, user, id, developerId, ownerKeyOf, getCatalog, isOwnedEntry, versionsOf, isOfficialAccount, gh, b64 } = api;
  const account = await user(req, env);
  if (!account) return J({ error: "Sign in first." }, 401, env, req);
  if (!id(appId) || !["unpublish", "delete"].includes(action)) return J({ error: "Invalid app action" }, 400, env, req);
  if (!env.GITHUB_TOKEN) return J({ error: "Publisher service is not configured" }, 503, env, req);
  const developer = developerId(account, env), ownerKey = await ownerKeyOf(account, env);
  const ownedPackage = path => !path.split("/").some(part => !part || part === "." || part === "..") &&
    ((path.startsWith(`packages/${developer}/${appId}/`) && path.endsWith(".ln")) ||
     (path.startsWith(`packs/${developer}/${appId}/`) && path.endsWith(".zip")));
  const repository = "/repos/LunOS-Official/lunos-apps";
  const write = (path, body, method = "POST") => gh(env.GITHUB_TOKEN, repository + path, {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
  try {
    const { base, cf, cat } = await getCatalog(env);
    if (!Array.isArray(cat.packages)) cat.packages = [];
    const index = cat.packages.findIndex(item => item.id === appId);
    if (index < 0) return J({ error: "Published app not found" }, 404, env, req);
    const app = cat.packages[index];
    if (!isOwnedEntry(app, account, developer, ownerKey, env)) return J({ error: "This app does not belong to the signed-in developer" }, 403, env, req);
    const paths = new Set(), bucketPaths = new Set();
    for (const version of [app, ...versionsOf(app)]) {
      for (const value of [version.package, version.url, version.file, version.downloadUrl, ...(Array.isArray(version.hfAssets) ? version.hfAssets : [])]) {
        const path = String(value || "").replace(/^lunos-apps\//, "").replace(/^\/+/, "");
        if (ownedPackage(path)) paths.add(path);
        const remote = hfPath(value);
        if (remote && (ownedHfPath(remote, developer, appId) || isOfficialAccount(account, env))) bucketPaths.add(remote);
      }
    }
    const ref = await gh(env.GITHUB_TOKEN, `${repository}/git/ref/heads/${base}`), head = ref.object.sha;
    if (action === "delete") {
      let tree;
      try { tree = await gh(env.GITHUB_TOKEN, `${repository}/git/trees/${head}?recursive=1`); } catch {}
      if (tree && !tree.truncated) for (const item of tree.tree || []) if (item.type === "blob" && ownedPackage(item.path)) paths.add(item.path);
      if (!paths.size && !bucketPaths.size) return J({ error: "No owned package files were found; nothing was changed" }, 409, env, req);
      if (bucketPaths.size) requireHfSecret(env);
    }
    cat.packages.splice(index, 1);
    const branch = `lunos-${action}-${developer}-${Date.now()}`;
    await write("/git/refs", { ref: `refs/heads/${branch}`, sha: head });
    const content = b64(new TextEncoder().encode(JSON.stringify(cat, null, 2) + "\n"));
    if (action === "delete" && paths.size) {
      const blob = await write("/git/blobs", { content, encoding: "base64" });
      const changes = [{ path: "repository/index.json", mode: "100644", type: "blob", sha: blob.sha },
        ...[...paths].map(path => ({ path, mode: "100644", type: "blob", sha: null }))];
      const tree = await write("/git/trees", { base_tree: head, tree: changes });
      const commit = await write("/git/commits", { message: `delete ${appId} by ${developer}`, tree: tree.sha, parents: [head] });
      await write(`/git/refs/heads/${branch}`, { sha: commit.sha, force: true }, "PATCH");
    } else {
      await write("/contents/repository/index.json", { message: `${action} ${appId} by ${developer}`, content, branch, sha: cf.sha }, "PUT");
    }
    const pull = await write("/pulls", {
      title: `${action === "delete" ? "Delete" : "Unpublish"} ${app.name || appId}`, head: branch, base,
      body: `Developer-requested ${action}.\nDeveloper: ${developer}\nApp ID: ${appId}\nGit history may retain previous versions.`
    });
    let merged = false, mergeError;
    try { merged = !!(await write(`/pulls/${pull.number}/merge`, { merge_method: "squash" }, "PUT")).merged; }
    catch (error) { mergeError = error.message; }
    if (!merged) return J({ accepted: true, published: false, stage: "awaiting-merge", pullRequest: pull.html_url, mergeError, historyRetained: true, storageRetained: true }, 202, env, req);
    if (action === "delete" && bucketPaths.size) {
      try { await deleteHfFiles(env, [...bucketPaths]); }
      catch {
        return J({ accepted: true, published: false, stage: "storage-cleanup-pending", catalogRemoved: true, storageCleanupPending: true,
          cleanupError: "The listing was removed, but HF file cleanup failed. Keep your local copy and remove the listed paths from the HF bucket after checking storage access.",
          hfCleanupPaths: [...bucketPaths], pullRequest: pull.html_url, historyRetained: true }, 202, env, req);
      }
    }
    return J({ accepted: true, published: false, stage: action, action, pullRequest: pull.html_url,
      removedPackages: action === "delete" ? paths.size + bucketPaths.size : 0,
      historyRetained: true, storageRetained: action === "unpublish" }, 200, env, req);
  } catch (error) {
    return J({ error: error.message || "Could not update the app listing", ...(error.code ? { code: error.code } : {}) }, error.status || 502, env, req);
  }
}
