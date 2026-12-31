"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const { buildConfig, createServer } = require("../server");

async function main() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "hack-code-panels-"));
  const sessions = new Map([["panel-test", { id: "panel-test",
    user: { id: "panel-user", name: "Panel Test" }, expiresAt: Date.now() + 600000 }]]);
  const config = buildConfig({ appOrigin: "http://localhost:4173", dataDir,
    sessionSecret: "panel-test-only", nodeEnv: "test" });
  const server = createServer({ config, sessions });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  config.appOrigin = origin;
  let browser;
  try {
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "msedge", headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.context().addCookies([{ name: "hack_code_session", value: "panel-test", url: origin }]);
    const response = await page.request.post(origin + "/api/projects", { data: {
      name: "Panel demo", folders: ["site", "site/css"],
      files: [
        { name: "site/index.html", content: '<!doctype html><link rel="stylesheet" href="css/main.css"><h1 id="title">Hello</h1><script src="main.js"></script>' },
        { name: "site/css/main.css", content: "h1 { color: rgb(12, 34, 56); }" },
        { name: "site/main.js", content: "document.querySelector('h1').textContent = 'Preview works';" }
      ]
    } });
    assert.equal(response.status(), 201);
    await page.goto(origin + "/editor/");
    await page.locator(".file-item").filter({ hasText: "index.html" }).click();
    await page.locator("#open-preview").click();
    const preview = page.locator("#preview-surface");
    await preview.locator("h1").getByText("Hello").waitFor();
    assert.equal(await preview.locator("h1").evaluate((element) => getComputedStyle(element).color), "rgb(12, 34, 56)");
    await page.locator(".file-item").filter({ hasText: "main.css" }).click();
    await page.locator("#code-editor").fill("h1 { color: rgb(65, 43, 21); }");
    await page.waitForFunction(() => getComputedStyle(document.querySelector("#preview-surface").shadowRoot.querySelector("h1")).color === "rgb(65, 43, 21)");
    await page.locator("#toggle-terminal").click();
    const input = page.locator("#terminal-input");
    async function command(value) { await input.fill(value); await input.press("Enter"); }
    await command("pwd");
    await command("cd site");
    await command("ls");
    assert.match(await page.locator("#terminal-output").innerText(), /css\/.*index.html.*main.js/);
    await command("cat css/main.css");
    assert.ok((await page.locator("#terminal-output").innerText()).includes("rgb(65, 43, 21)"));
    await input.press("ArrowUp");
    assert.equal(await input.inputValue(), "cat css/main.css");
    await command("open main.js");
    assert.equal(await page.locator("#breadcrumb-file").innerText(), "site/main.js");
    await command("clear");
    assert.equal(await page.locator("#terminal-output").innerText(), "");
    await page.locator("#tools-expand").click();
    assert.equal(await page.locator("#tools-panel.expanded").count(), 1);
    await page.locator("#tools-close").click();
    await page.keyboard.press("Control+Backquote");
    assert.equal(await page.locator("#tools-terminal").isVisible(), true);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('[data-tools-tab="preview"]').click();
    await preview.locator("h1").getByText("Hello").waitFor();
    await page.locator("#tools-close").click();
    assert.deepEqual(errors, []);
    console.log("Preview, live refresh, terminal and mobile panel checks passed.");
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
