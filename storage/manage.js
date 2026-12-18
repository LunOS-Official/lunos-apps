import { hfPath, ownedHfPath } from "./policy.js";
import { deleteHfFiles, listOwnedHfFiles, requireHfSecret } from "./hf-bucket.js";
import { commitCatalogTree } from "./github-tree.js";

export async function manageStoredApp(req, env, appId, action, api) {
  const { J, user, id, developerId, ownerKeyOf, getCatalog, getDeletedApps, DELETED_APPS_PATH, isOwnedEntry, versionsOf, isOfficialAccount, gh } = api;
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
    const { base, cat } = await getCatalog(env);
    if (!Array.isArray(cat.packages)) cat.packages = [];
    const index = cat.packages.findIndex(item => item.id === appId);
    if (index < 0) return J({ error: "Published app not found" }, 404, env, req);
    const app = cat.packages[index];
    if (!isOwnedEntry(app, account, developer, ownerKey, env)) return J({ error: "This app does not belong to the signed-in developer" }, 403, env, req);
    const paths = new Set(), bucketPaths = new Set();
    for (const version of [app, ...versionsOf(app)]) {
      const refs = ["package", "url", "file", "downloadUrl", "hfPath"].map(field => [field, version[field]]);
      for (const asset of Array.isArray(version.hfAssets) ? version.hfAssets : []) refs.push(["hfAssets", asset]);
      for (const [field, value] of refs) {
        const path = String(value || "").replace(/^lunos-apps\//, "").replace(/^\/+/, "");
        if (ownedPackage(path)) paths.add(path);
        const declaredHfPath = field === "hfPath" || field === "hfAssets" || version.storage === "hf";
        const remote = hfPath(value) || (declaredHfPath && typeof value === "string" && ownedHfPath(value, developer, appId) ? value : null);
        if (remote && (ownedHfPath(remote, developer, appId) || isOfficialAccount(account, env))) bucketPaths.add(remote);
      }
    }
    const ref = await gh(env.GITHUB_TOKEN, `${repository}/git/ref/heads/${base}`), head = ref.object.sha;
    let deletionRegistry, closedPublishPullRequests = 0;
    if (action === "delete") {
      // Catalog metadata can be stale or omit older package URLs. Enumerate the
      // authoritative Bucket tree and delete every file under this publisher/app.
      requireHfSecret(env);
      for (const path of await listOwnedHfFiles(env, developer, appId)) bucketPaths.add(path);
      let tree;
      try { tree = await gh(env.GITHUB_TOKEN, `${repository}/git/trees/${head}?recursive=1`); } catch {}
      if (tree && !tree.truncated) for (const item of tree.tree || []) if (item.type === "blob" && ownedPackage(item.path)) paths.add(item.path);
      if (!paths.size && !bucketPaths.size) return J({ error: "No owned package files were found; nothing was changed" }, 409, env, req);
      if (bucketPaths.size) requireHfSecret(env);

      // A previously-open Publish PR can be merged after Delete and recreate the
      // package. Close every matching publisher branch before committing deletion.
      const openPulls = await gh(env.GITHUB_TOKEN, `${repository}/pulls?state=open&base=${encodeURIComponent(base)}&per_page=100`);
      const publishPrefix = `lunos-publish/${developer}-${appId}-`;
      for (const pending of Array.isArray(openPulls) ? openPulls : []) {
        if (!String(pending?.head?.ref || "").startsWith(publishPrefix)) continue;
        await write(`/pulls/${pending.number}`, { state: "closed" }, "PATCH");
        closedPublishPullRequests++;
      }
      deletionRegistry = await getDeletedApps(env, head);
      deletionRegistry.deleted = deletionRegistry.deleted.filter(item => item?.id !== appId);
      deletionRegistry.deleted.push({ id: appId, developer, deletedAt: new Date().toISOString() });
    }
    cat.packages.splice(index, 1);
    const branch = `lunos-${action}-${developer}-${Date.now()}`;
    await write("/git/refs", { ref: `refs/heads/${branch}`, sha: head });
    await commitCatalogTree(write, {
      head, branch, message: `${action} ${appId} by ${developer}`,
      catalog: JSON.stringify(cat, null, 2) + "\n",
      files: action === "delete" ? [{ path: DELETED_APPS_PATH, content: JSON.stringify(deletionRegistry, null, 2) + "\n" }] : [],
      deletePaths: action === "delete" ? [...paths] : []
    });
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
      ...(action === "delete" ? { closedPublishPullRequests } : {}),
      historyRetained: true, storageRetained: action === "unpublish" }, 200, env, req);
  } catch (error) {
    return J({ error: error.message || "Could not update the app listing", ...(error.code ? { code: error.code } : {}) }, error.status || 502, env, req);
  }
}
