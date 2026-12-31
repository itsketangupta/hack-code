"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { githubWorkspace } = require("../github-workspace");
const { publishToGitHub } = require("../github-publish");

test("GitHub workspace lists repositories and branches", async () => {
  const urls = [];
  const request = async (url) => {
    urls.push(url);
    const data = url.includes("/user/repos") ? [{ full_name: "owner/demo", default_branch: "main", private: true }]
      : [{ name: "main" }, { name: "work" }];
    return { ok: true, json: async () => data };
  };
  const repos = await githubWorkspace({ action: "repositories", token: "test" }, request);
  const branches = await githubWorkspace({ action: "branches", token: "test", repository: "owner/demo" }, request);
  assert.equal(repos.repositories[0].name, "owner/demo");
  assert.deepEqual(branches.branches, ["main", "work"]);
  assert.ok(urls[1].includes("/repos/owner/demo/branches"));
});

test("GitHub snapshots preserve text, binary data and file modes", async () => {
  const request = async (url) => {
    let data;
    if (url.includes("/commits/")) data = { sha: "head", commit: { tree: { sha: "tree" } } };
    else if (url.includes("/git/trees/")) data = { tree: [
      { path: "src/main.js", type: "blob", mode: "100755", size: 3, sha: "text" },
      { path: "image.png", type: "blob", mode: "100644", size: 2, sha: "binary" },
      { path: "vendor", type: "commit", mode: "160000", sha: "sub" }
    ] };
    else data = { content: url.endsWith("/text") ? Buffer.from("abc").toString("base64") : "AP8=" };
    return { ok: true, json: async () => data };
  };
  const result = await githubWorkspace({ action: "snapshot", token: "test", repository: "owner/demo", branch: "main" }, request);
  assert.equal(result.head, "head");
  assert.deepEqual(result.files[0], { name: "src/main.js", content: "abc" });
  assert.deepEqual(result.files[1], { name: "image.png", content: "AP8=", encoding: "base64" });
  assert.equal(result.modes["src/main.js"], "100755");
  assert.deepEqual(result.skipped, ["vendor"]);
});

test("push checks the branch head and can delete tracked files", async () => {
  const calls = [];
  const responses = [{ object: { sha: "old" } }, { tree: { sha: "base" } },
    { sha: "tree" }, { sha: "new" }, { object: { sha: "new" } }];
  const request = async (url, options) => {
    calls.push({ url, body: options.body && JSON.parse(options.body) });
    return { ok: true, json: async () => responses.shift() };
  };
  const input = { repository: "owner/demo", branch: "main", token: "test", message: "Remove file",
    files: [], deletedPaths: ["run.sh"], modes: { "run.sh": "100755" }, expectedHead: "old" };
  const result = await publishToGitHub(input, request);
  assert.equal(result.sha, "new");
  assert.deepEqual(calls[2].body.tree, [{ path: "run.sh", mode: "100755", type: "blob", sha: null }]);
  await assert.rejects(publishToGitHub({ ...input, expectedHead: "different" }, async () =>
    ({ ok: true, json: async () => ({ object: { sha: "old" } }) })), /branch changed/);
});
