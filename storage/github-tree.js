export async function commitCatalogTree(write, { head, branch, message, catalog, deletePaths = [], files = [] }) {
  const blob = await write("/git/blobs", {
    content: typeof catalog === "string" ? catalog : JSON.stringify(catalog, null, 2) + "\n",
    encoding: "utf-8"
  });
  const fileChanges = [];
  for (const file of files) {
    const fileBlob = await write("/git/blobs", { content: file.content, encoding: file.encoding || "utf-8" });
    fileChanges.push({ path: file.path, mode: "100644", type: "blob", sha: fileBlob.sha });
  }
  const changes = [
    { path: "repository/index.json", mode: "100644", type: "blob", sha: blob.sha },
    ...fileChanges,
    ...[...new Set(deletePaths)].map(path => ({ path, mode: "100644", type: "blob", sha: null }))
  ];
  const tree = await write("/git/trees", { base_tree: head, tree: changes });
  const commit = await write("/git/commits", { message, tree: tree.sha, parents: [head] });
  await write(`/git/refs/heads/${branch}`, { sha: commit.sha, force: true }, "PATCH");
  return commit;
}
