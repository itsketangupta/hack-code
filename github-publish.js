"use strict";

function publishError(status, message) {
  return Object.assign(new Error(message), { status });
}

async function publishToGitHub({ repository, branch, prefix = "", message, token, files, deletedPaths = [], expectedHead, modes = {} }, request = fetch) {
  if (typeof repository !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(repository) ||
      repository.split("/").some((part) => part === "." || part === "..")) {
    throw publishError(400, "Enter a repository as owner/name.");
  }
  if (typeof token !== "string" || !token.trim() || /[\r\n]/.test(token)) {
    throw publishError(400, "Enter a GitHub token with repository contents access.");
  }
  if (typeof prefix !== "string" || (prefix && prefix.split("/").some((part) =>
    !part || part === "." || part === ".." || /[\\\u0000-\u001f]/.test(part)))) {
    throw publishError(400, "Enter a valid destination folder path.");
  }
  if (branch && (typeof branch !== "string" || !/^[\w./-]+$/.test(branch) ||
      branch.split("/").some((part) => !part || part === "." || part === ".."))) {
    throw publishError(400, "Enter a valid branch name.");
  }
  if (typeof message !== "string" || !message.trim() || message.length > 200) {
    throw publishError(400, "Enter a commit message of up to 200 characters.");
  }
  if (!modes || typeof modes !== "object") modes = {};
  if (!Array.isArray(files) || (!files.length && !deletedPaths.length)) throw publishError(400, "Select at least one change to publish.");
  const base = `https://api.github.com/repos/${repository}`;
  async function github(path, method = "GET", body) {
    let response;
    try {
      response = await request(base + path, {
        method,
        headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token.trim()}`,
          "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "Hack-Code",
          ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(30000)
      });
    } catch {
      throw publishError(502, "Could not reach GitHub. Try again.");
    }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const messages = { 401: "GitHub did not accept the token.", 403: "GitHub denied the request or its rate limit was reached.",
        404: "Repository or branch not found, or the token cannot access it.",
        409: "The branch is empty or changed. Check the branch and try again.",
        422: "GitHub could not apply the commit. Check the branch and file paths." };
      throw publishError(response.status >= 500 ? 502 : 400, messages[response.status] || `GitHub returned ${response.status}.`);
    }
    return result;
  }
  if (!branch) branch = (await github("")).default_branch;
  if (!branch || typeof branch !== "string") throw publishError(400, "Choose an existing branch.");
  const refPath = branch.split("/").map(encodeURIComponent).join("/");
  const ref = await github(`/git/ref/heads/${refPath}`);
  const parent = ref.object.sha;
  if (expectedHead && expectedHead !== parent) throw publishError(409, "The branch changed on GitHub. Pull the latest version before pushing.");
  const commit = await github(`/git/commits/${parent}`);
  const tree = [];
  for (const file of files) {
    const entry = { path: prefix ? `${prefix}/${file.name}` : file.name, mode: modes[file.name] === "100755" ? "100755" : "100644", type: "blob" };
    if (file.encoding === "base64") {
      const blob = await github("/git/blobs", "POST", { content: file.content, encoding: "base64" });
      entry.sha = blob.sha;
    } else {
      entry.content = file.content;
    }
    tree.push(entry);
  }
  for (const name of deletedPaths) {
    tree.push({ path: prefix ? prefix + "/" + name : name, mode: modes[name] === "100755" ? "100755" : "100644", type: "blob", sha: null });
  }
  const nextTree = await github("/git/trees", "POST", { base_tree: commit.tree.sha, tree });
  if (nextTree.sha === commit.tree.sha) return { unchanged: true, branch, url: `https://github.com/${repository}/tree/${refPath}` };
  const nextCommit = await github("/git/commits", "POST", { message: message.trim(), tree: nextTree.sha, parents: [parent] });
  await github(`/git/refs/heads/${refPath}`, "PATCH", { sha: nextCommit.sha, force: false });
  return { branch, url: `https://github.com/${repository}/commit/${nextCommit.sha}`, sha: nextCommit.sha };
}

module.exports = { publishToGitHub };
