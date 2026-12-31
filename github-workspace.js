"use strict";

function workspaceError(status, message) {
  return Object.assign(new Error(message), { status });
}

function repositoryPath(repository) {
  if (typeof repository !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(repository) ||
      repository.split("/").some((part) => part === "." || part === "..")) {
    throw workspaceError(400, "Choose a GitHub repository.");
  }
  return "/repos/" + repository.split("/").map(encodeURIComponent).join("/");
}

async function githubWorkspace(input, request = fetch) {
  const { action, token } = input;
  if (typeof token !== "string" || !token.trim() || /[\r\n]/.test(token)) {
    throw workspaceError(400, "Connect a GitHub token first.");
  }
  async function get(path) {
    let response;
    try {
      response = await request("https://api.github.com" + path, {
        headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + token.trim(),
          "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "Hack-Code" },
        signal: AbortSignal.timeout(30000)
      });
    } catch { throw workspaceError(502, "Could not reach GitHub. Try again."); }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const messages = { 401: "GitHub did not accept the token.", 403: "GitHub denied the request or its rate limit was reached.",
        404: "Repository or branch not found, or it is not available to this token.", 409: "This repository is empty." };
      throw workspaceError(response.status >= 500 ? 502 : 400, messages[response.status] || "GitHub returned " + response.status + ".");
    }
    return data;
  }
  if (action === "connect") {
    const user = await get("/user");
    return { login: user.login, avatar: user.avatar_url };
  }
  const page = Number.isInteger(input.page) && input.page > 0 && input.page <= 100 ? input.page : 1;
  if (action === "repositories") {
    const repos = await get("/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member&page=" + page);
    return { repositories: repos.map((repo) => ({ name: repo.full_name, defaultBranch: repo.default_branch,
      private: repo.private, description: repo.description || "" })), hasMore: repos.length === 100 };
  }
  const base = repositoryPath(input.repository);
  if (action === "branches") {
    const branches = await get(base + "/branches?per_page=100&page=" + page);
    return { branches: branches.map((branch) => branch.name), hasMore: branches.length === 100 };
  }
  if (action !== "snapshot") throw workspaceError(400, "Unknown GitHub action.");
  const branch = input.branch;
  if (typeof branch !== "string" || !/^[\w./-]+$/.test(branch) ||
      branch.split("/").some((part) => !part || part === "." || part === "..")) {
    throw workspaceError(400, "Choose a valid branch.");
  }
  const commit = await get(base + "/commits/" + encodeURIComponent(branch));
  const tree = await get(base + "/git/trees/" + commit.commit.tree.sha + "?recursive=1");
  if (tree.truncated) throw workspaceError(400, "This repository tree is too large to import.");
  const entries = tree.tree.filter((entry) => entry.type === "blob" && ["100644", "100755"].includes(entry.mode));
  const skipped = tree.tree.filter((entry) => entry.type === "commit" || entry.mode === "120000").map((entry) => entry.path);
  if (entries.length > 500 || entries.some((entry) => entry.size > 600 * 1024) ||
      entries.reduce((total, entry) => total + (entry.size || 0), 0) > 3 * 1024 * 1024) {
    throw workspaceError(400, "Import supports up to 500 files, 600 KiB per file and 3 MiB total.");
  }
  const files = new Array(entries.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(6, entries.length) }, async () => {
    while (next < entries.length) {
      const index = next++;
      const entry = entries[index];
      const blob = await get(base + "/git/blobs/" + entry.sha);
      const content = String(blob.content || "").replace(/\s/g, "");
      const bytes = Buffer.from(content, "base64");
      try {
        if (bytes.includes(0)) throw new Error("Binary");
        files[index] = { name: entry.path, content: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) };
      } catch { files[index] = { name: entry.path, content: bytes.toString("base64"), encoding: "base64" }; }
    }
  }));
  const modes = Object.fromEntries(entries.map((entry) => [entry.path, entry.mode]));
  return { head: commit.sha, files, skipped, modes };
}

module.exports = { githubWorkspace };
