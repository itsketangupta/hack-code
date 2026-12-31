"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const { buildConfig, createServer } = require("../server");

async function main() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "hack-code-browser-"));
  const sessions = new Map([["browser-session", { id: "browser-session",
    user: { id: "browser-user", name: "Browser User" }, expiresAt: Date.now() + 600000 }]]);
  const config = buildConfig({ appOrigin: "http://localhost:4173", dataDir,
    sessionSecret: "browser-test-only", nodeEnv: "test" });
  const server = createServer({ config, sessions });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  config.appOrigin = `http://127.0.0.1:${server.address().port}`;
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
    assert.equal(page.url(), origin + "/");
    await page.locator("[data-editor-link]").first().waitFor();
    assert.match(await page.locator("[data-editor-link]").first().getAttribute("href"), /auth\/hackclub/);
    await page.context().addCookies([{ name: "hack_code_session", value: "browser-session", url: origin }]);
    await page.goto(origin);
    await page.locator('[data-editor-link][href="/editor/"]').first().waitFor();
    const projectCreated = page.waitForResponse((response) => response.url().endsWith("/api/projects") && response.request().method() === "POST");
    await page.goto(origin + "/editor/");
    assert.equal((await projectCreated).status(), 201);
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
    const noLocalStorage = await browser.newPage();
    await noLocalStorage.context().addCookies([{ name: "hack_code_session", value: "browser-session", url: origin }]);
    await noLocalStorage.addInitScript(() => {
      Storage.prototype.setItem = () => { throw new DOMException("Storage unavailable", "QuotaExceededError"); };
    });
    await noLocalStorage.goto(origin + "/editor/");
    await noLocalStorage.locator(".file-item").filter({ hasText: "main.js" }).click();
    const cloudSave = noLocalStorage.waitForResponse((response) => response.url().includes("/api/projects/") &&
      response.request().method() === "PUT" && response.request().postData().includes("storageFallbackTest"));
    await noLocalStorage.locator("#code-editor").fill("const storageFallbackTest = true;\n");
    assert.equal((await cloudSave).status(), 200);
    await noLocalStorage.getByText("Synced to your account", { exact: true }).waitFor();
    await noLocalStorage.close();
    const firstEditor = await browser.newPage();
    const secondEditor = await browser.newPage();
    for (const editor of [firstEditor, secondEditor]) {
      await editor.context().addCookies([{ name: "hack_code_session", value: "browser-session", url: origin }]);
    }
    const heartbeats = [];
    await firstEditor.route("**/api/me", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), hackatimeConnected: true } });
    });
    await firstEditor.route("**/api/hackatime/heartbeat", async (route) => {
      heartbeats.push(route.request().postDataJSON());
      await route.fulfill({ status: 202, json: { accepted: true } });
    });
    for (const editor of [firstEditor, secondEditor]) {
      await editor.goto(origin + "/editor/");
      await editor.locator(".file-item").filter({ hasText: "main.js" }).click();
    }
    const firstSave = firstEditor.waitForResponse((response) => response.request().method() === "PUT" &&
      response.url().includes("/api/projects/") && response.request().postData().includes("firstDevice"));
    await firstEditor.locator("#code-editor").fill("const firstDevice = true;\n");
    assert.equal((await firstSave).status(), 200);
    assert.equal(heartbeats.length, 1);
    assert.equal(heartbeats[0].file, "main.js");
    assert.equal(Object.values(heartbeats[0]).some((value) => String(value).includes("firstDevice")), false);
    await firstEditor.locator("#code-editor").fill("const firstDevice = false;\n");
    const secondSave = firstEditor.waitForResponse((response) => response.request().method() === "PUT" &&
      response.url().includes("/api/projects/") && response.request().postData().includes("firstDevice = false"));
    assert.equal((await secondSave).status(), 200);
    assert.equal(heartbeats.length, 1);
    await secondEditor.locator("#code-editor").fill("const secondDevice = true;\n");
    await secondEditor.locator("#sync-conflict-dialog").waitFor();
    const copy = secondEditor.waitForResponse((response) => response.url().endsWith("/api/projects") && response.request().method() === "POST");
    await secondEditor.locator("#conflict-copy").click();
    assert.equal((await copy).status(), 201);
    await secondEditor.locator("#sync-conflict-dialog").waitFor({ state: "hidden" });
    await firstEditor.close();
    await secondEditor.close();
    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await mobile.context().addCookies([{ name: "hack_code_session", value: "browser-session", url: origin }]);
    await mobile.goto(origin + "/editor/");
    await mobile.locator("#menu-button").click();
    await mobile.locator(".file-item").filter({ hasText: "main.js" }).click();
    await mobile.waitForFunction(() => getComputedStyle(document.querySelector("#sidebar")).transform !== "none" &&
      !document.querySelector("#sidebar").classList.contains("open") &&
      document.querySelector("#sidebar").getBoundingClientRect().right <= 0);
    assert.equal(await mobile.locator("#code-editor").isVisible(), true);
    assert.equal(await mobile.locator("#sidebar").evaluate((el) => el.classList.contains("open")), false);
    if (process.env.SCREENSHOT_DIR) await mobile.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, "mobile-editor.png") });
    await page.goto(origin);
    await page.locator("#landing-sign-out").click();
    await page.locator('[data-editor-link][href="/auth/hackclub"]').first().waitFor();
    await page.goto(origin + "/editor/");
    assert.equal(page.url(), origin + "/");
    console.log("Browser smoke checks passed.");
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
