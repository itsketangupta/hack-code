"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { publishToGitHub } = require("../github-publish");
const { validateFiles } = require("../server");

test("publishing creates a commit with text and binary files while keeping the base tree", async () => {
  const calls = [];
  const responses = [
    { object: { sha: "parent" } }, { tree: { sha: "base" } },
    { sha: "blob" }, { sha: "tree" }, { sha: "commit" }, { object: { sha: "commit" } }
  ];
  const request = async (url, options) => {
    calls.push({ url, method: options.method, body: options.body && JSON.parse(options.body) });
    return { ok: true, json: async () => responses.shift() };
  };
  const result = await publishToGitHub({ repository: "example/project", branch: "main",
    prefix: "src", message: "Update", token: "test",
    files: [{ name: "main.js", content: "const x = 1;" }, { name: "image.png", content: "AP8=", encoding: "base64" }]
  }, request);
  assert.equal(result.sha, "commit");
  assert.deepEqual(calls[3].body, { base_tree: "base", tree: [
    { path: "src/main.js", mode: "100644", type: "blob", content: "const x = 1;" },
    { path: "src/image.png", mode: "100644", type: "blob", sha: "blob" }
  ] });
  assert.equal(calls[5].body.force, false);
});

test("binary project files round-trip and invalid encodings are rejected", () => {
  const [file] = validateFiles([{ name: "image.png", content: "AP8=", encoding: "base64" }]);
  assert.equal(file.encoding, "base64");
  assert.equal(file.content, "AP8=");
  assert.throws(() => validateFiles([{ name: "bad.png", content: "invalid!", encoding: "base64" }]));
});
