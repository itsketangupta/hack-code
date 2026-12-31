"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const { createServer } = require("../server");

async function main() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "hack-code-browser-"));
  const server = createServer({ appOrigin: "http://localhost:4173", dataDir,
    sessionSecret: "browser-test-only", nodeEnv: "test" });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "msedge", headless: true });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => { if (message.type() === "warning" || message.type() === "error") console.log(message.text()); });
    await page.goto(origin);
    await page.locator(".language-card").first().waitFor();
    assert.equal(await page.locator(".language-card").count(), 12);
    await page.locator("#language-toggle").click();
    assert.ok(await page.locator(".language-card").count() >= 500);
    if (process.env.SCREENSHOT_DIR) {
      await fs.mkdir(process.env.SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, "landing.png"), fullPage: true });
    }
    await page.goto(origin + "/editor/");
    await page.locator(".file-item").filter({ hasText: "main.js" }).click();
    assert.ok(await page.locator("#syntax-code .token.keyword").count());
    await page.locator("#code-editor").fill("const answer = 42;\n");
    assert.match(await page.locator("#syntax-code").innerText(), /answer/);
    await page.locator("#file-input").setInputFiles({
      name: "picture.png", mimeType: "image/png", buffer: Buffer.from([137, 80, 78, 71, 0, 255])
    });
    await page.locator("#file-input").setInputFiles({
      name: "example.abap", mimeType: "text/plain", buffer: Buffer.from("DATA value TYPE i.")
    });
    await page.locator(".file-item").filter({ hasText: "example.abap" }).click();
    await page.locator("#syntax-code span[class^='tm-']").first().waitFor({ timeout: 15000 });
    await page.locator(".file-item").filter({ hasText: "picture.png" }).click();
    assert.equal(await page.locator("#binary-state").isVisible(), true);
    await page.locator(".file-item").filter({ hasText: "main.js" }).click();
    if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, "editor.png") });
    await page.route("**/api/publish/github", async (route) => {
      const body = route.request().postDataJSON();
      assert.equal(body.repository, "example/project");
      assert.equal(body.files.find((file) => file.name === "picture.png").encoding, "base64");
      await route.fulfill({ json: { branch: "main", sha: "test" } });
    });
    await page.locator("#publish-button").click();
    await page.locator("#publish-repository").fill("example/project");
    await page.locator("#publish-token").fill("test-token");
    await page.locator("#publish-submit").click();
    await page.locator("#publish-dialog").waitFor({ state: "hidden" });
    assert.deepEqual(errors, []);
    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await mobile.goto(origin + "/editor/");
    await mobile.locator("#menu-button").click();
    await mobile.locator(".file-item").filter({ hasText: "main.js" }).click();
    await mobile.waitForFunction(() => getComputedStyle(document.querySelector("#sidebar")).transform !== "none" &&
      !document.querySelector("#sidebar").classList.contains("open") &&
      document.querySelector("#sidebar").getBoundingClientRect().right <= 0);
    assert.equal(await mobile.locator("#code-editor").isVisible(), true);
    assert.equal(await mobile.locator("#sidebar").evaluate((el) => el.classList.contains("open")), false);
    if (process.env.SCREENSHOT_DIR) await mobile.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, "mobile-editor.png") });
    console.log("Browser smoke checks passed.");
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
