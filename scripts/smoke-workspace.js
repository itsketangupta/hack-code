"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const { buildConfig, createServer } = require("../server");

async function main() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "hack-code-workspace-"));
  const sessions = new Map([["workspace-test", { id: "workspace-test",
    user: { id: "workspace-user", name: "Workspace Test" }, expiresAt: Date.now() + 600000 }]]);
  const config = buildConfig({ appOrigin: "http://localhost:4173", dataDir,
    sessionSecret: "workspace-test-only", nodeEnv: "test" });
  const server = createServer({ config, sessions });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  config.appOrigin = origin;
  let browser;
  try {
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "msedge", headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.context().addCookies([{ name: "hack_code_session", value: "workspace-test", url: origin }]);
    let remote = { head: "first", files: [{ name: "src/main.js", content: "const answer = 42;" }],
      modes: { "src/main.js": "100644" }, skipped: [] };
    const pushes = [];
    await page.route("**/api/github/workspace", async (route) => {
      const body = route.request().postDataJSON();
      const result = {
        connect: { login: "example" },
        repositories: { repositories: [{ name: "example/demo", defaultBranch: "main", private: false }], hasMore: false },
        branches: { branches: ["main"], hasMore: false },
        snapshot: remote
      }[body.action];
      await route.fulfill({ json: result });
    });
    await page.route("**/api/publish/github", async (route) => {
      const body = route.request().postDataJSON();
      pushes.push(body);
      remote = { ...remote, head: "second", files: body.files };
      await route.fulfill({ json: { sha: "second", branch: "main" } });
    });
    await page.goto(origin + "/editor/");
    await page.locator(".file-item").first().waitFor();
    if (process.env.WORKSPACE_SCREENSHOT) await page.screenshot({ path: process.env.WORKSPACE_SCREENSHOT });
    await page.locator("#project-folder").click();
    assert.equal(await page.locator("#file-list").isVisible(), false);
    await page.locator("#project-folder").click();
    await page.locator("#activity-search").click();
    await page.locator("#sidebar-search").fill("project");
    await page.locator("#sidebar-search-results button").first().waitFor();
    await page.locator("#activity-source").click();
    await page.getByRole("button", { name: "Connect GitHub", exact: true }).click();
    await page.locator("#github-connect-form").waitFor();
    if (process.env.CONNECT_SCREENSHOT) await page.screenshot({ path: process.env.CONNECT_SCREENSHOT });
    await page.locator("#github-token").fill("test-token");
    await page.locator("#github-connect-submit").click();
    await page.getByRole("button", { name: "Clone repository", exact: true }).click();
    await page.locator("#github-repo-list button").filter({ hasText: "example/demo" }).click();
    await page.locator("#github-browser-submit").click();
    await page.locator("#github-browser-dialog").waitFor({ state: "hidden" });
    await page.locator(".file-item").filter({ hasText: "main.js" }).click();
    await page.locator("#code-editor").fill("const answer = 43;");
    await page.locator("#activity-source").click();
    await page.getByText("Changes · 1", { exact: true }).waitFor();
    await page.locator(".source-message").fill("Update answer");
    await page.getByRole("button", { name: "Commit and push" }).click();
    await page.getByText("Working tree is clean.").waitFor();
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].expectedHead, "first");
    assert.equal(pushes[0].files[0].name, "src/main.js");
    remote = { ...remote, head: "third", files: [{ name: "src/main.js", content: "const answer = 44;" }] };
    await page.getByRole("button", { name: "Pull latest" }).click();
    await page.getByText("Pulled the latest branch.").waitFor();
    assert.equal(await page.locator("#code-editor").inputValue(), "const answer = 44;");
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Unlink project" }).click();
    await page.getByRole("button", { name: "Link current project" }).click();
    await page.locator("#github-repo-list button").filter({ hasText: "example/demo" }).click();
    await page.locator("#github-browser-submit").click();
    await page.locator("#github-browser-dialog").waitFor({ state: "hidden" });
    await page.locator("#code-editor").fill("const answer = 45;");
    await page.getByText("Changes · 1", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Pull latest" }).click();
    await page.getByText("Push or discard local changes before pulling.").waitFor();
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Discard local changes" }).click();
    await page.getByText("Local changes discarded.").waitFor();
    assert.equal(await page.locator("#code-editor").inputValue(), "const answer = 44;");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#menu-button").click();
    await page.locator('.sidebar-mobile-tabs [data-view="source"]').click();
    await page.getByRole("button", { name: "Pull latest" }).waitFor();
    assert.deepEqual(errors, []);
    console.log("Explorer, search, GitHub clone, push and pull checks passed.");
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
