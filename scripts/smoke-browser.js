"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const { buildConfig, createServer } = require("../server");

async function fillEditor(page, value) {
  await page.locator("#code-editor").fill(value);
}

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
    await page.route("**/api/me", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({ response, json: { ...body, user: { ...body.user, slackId: "U00000001" } } });
    });
    await page.route("https://cachet.hackclub.com/users/U00000001/r", (route) => route.fulfill({
      status: 200, contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="12" fill="#ec3750"/></svg>'
    }));
    await page.goto(origin);
    await page.locator('[data-editor-link][href="/editor/"]').first().waitFor();
    const projectCreated = page.waitForResponse((response) => response.url().endsWith("/api/projects") && response.request().method() === "POST");
    await page.goto(origin + "/editor/");
    assert.equal((await projectCreated).status(), 201);
    await page.locator("#activity-profile").waitFor({ state: "visible" });
    await page.locator("#profile-image").waitFor({ state: "visible" });
    assert.match(await page.locator("#profile-image").getAttribute("src"), /cachet\.hackclub\.com\/users\/U00000001\/r/);
    await page.locator("#activity-profile").click();
    assert.equal(await page.locator("#profile-popover").isVisible(), true);
    assert.equal(await page.locator("#profile-name").innerText(), "Browser User");
    await page.locator("#project-name").click();
    assert.equal(await page.locator("#profile-popover").isVisible(), false);
    await page.locator(".file-item").filter({ hasText: "main.js" }).click();
    assert.ok(await page.locator("#syntax-code .token.keyword").count());
    await fillEditor(page, "const answer = 42;\n");
    assert.match(await page.locator("#syntax-code").innerText(), /answer/);
    await fillEditor(page, "const answer={value:42}");
    await page.keyboard.press("Alt+Shift+F");
    await page.waitForFunction(() => document.querySelector("#code-editor").value.includes("value: 42"));
    await fillEditor(page, "const answer = 42;\n");
    await page.keyboard.press("ControlOrMeta+P");
    await page.locator("#quick-input").fill("README");
    await page.keyboard.press("Enter");
    await page.locator('#tab-strip [role="tab"]').filter({ hasText: "README.md" }).waitFor();
    assert.equal(await page.locator('#tab-strip [role="tab"]').count(), 2);
    await page.locator('#tab-strip [role="tab"]').filter({ hasText: "main.js" }).click();
    assert.match(await page.locator("#syntax-code").innerText(), /answer/);
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await page.locator("#quick-input").fill("answer");
    await page.locator(".quick-result").filter({ hasText: "main.js" }).first().click();
    await page.keyboard.press("ControlOrMeta+Shift+P");
    await page.locator("#quick-input").fill("Replace in file");
    await page.keyboard.press("Enter");
    await page.locator("#replace-input").fill("result");
    await page.locator("#find-input").fill("answer");
    await page.locator("#replace-all").click();
    assert.match(await page.locator("#code-editor").inputValue(), /result/);
    await page.locator("#find-close").click();
    await page.locator('#tab-strip [aria-label="Close README.md"]').click();
    assert.equal(await page.locator('#tab-strip [role="tab"]').count(), 1);
    await fillEditor(page, "const item = 1;\nconsole.log(item);\n");
    await page.keyboard.press("ControlOrMeta+Home");
    for (let index = 0; index < 7; index++) await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ControlOrMeta+D");
    await page.keyboard.press("ControlOrMeta+D");
    await page.keyboard.insertText("value");
    assert.equal(await page.locator("#code-editor").inputValue(), "const value = 1;\nconsole.log(value);\n");
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+Home");
    for (let index = 0; index < 8; index++) await page.keyboard.press("ArrowRight");
    await page.keyboard.press("F12");
    await page.waitForFunction(() => {
      const editor = document.querySelector("#code-editor");
      return editor.selectionStart < editor.selectionEnd && editor.value.slice(editor.selectionStart, editor.selectionEnd) === "value";
    });
    await page.locator("#activity-settings").click();
    await page.locator("#setting-indent").selectOption("4");
    assert.equal(await page.locator("#editor-wrap.indent-4").count(), 1);
    await page.locator("#setting-indent").selectOption("2");
    await page.locator("#settings-close").click();
    await page.keyboard.press("ControlOrMeta+G");
    await page.locator("#quick-input").fill("2");
    await page.keyboard.press("Enter");
    assert.equal(await page.locator("#cursor-position").innerText(), "Ln 2, Col 1");
    await page.locator("#split-button").click();
    await page.locator("#split-file").selectOption("README.md");
    await page.locator("#split-editor").fill("# Updated in split\n");
    assert.match(await page.locator("#code-editor").inputValue(), /console.log/);
    await page.locator("#split-close").click();
    await page.keyboard.press("ControlOrMeta+P");
    await page.locator("#quick-input").fill("README.md");
    await page.keyboard.press("Enter");
    assert.equal(await page.locator("#code-editor").inputValue(), "# Updated in split\n");
    await page.locator('#tab-strip [role="tab"]').filter({ hasText: "main.js" }).click();
    await fillEditor(page, "const history = 1;\n");
    await page.waitForTimeout(650);
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.insertText("// change");
    await page.locator('#tab-strip [role="tab"]').filter({ hasText: "README.md" }).click();
    await page.locator('#tab-strip [role="tab"]').filter({ hasText: "main.js" }).click();
    await page.keyboard.press("ControlOrMeta+Z");
    assert.equal(await page.locator("#code-editor").inputValue(), "const history = 1;\n");
    await page.keyboard.press("ControlOrMeta+Shift+Z");
    assert.match(await page.locator("#code-editor").inputValue(), /change/);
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
    assert.equal(await page.locator("#file-back").isEnabled(), true);
    await page.locator("#file-back").click();
    assert.equal(await page.locator("#breadcrumb-file").innerText(), "picture.png");
    await page.locator("#file-forward").click();
    assert.equal(await page.locator("#breadcrumb-file").innerText(), "main.js");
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
    assert.deepEqual(await page.locator("#app-menu-bar > .app-menu > summary").allTextContents(),
      ["File", "Edit", "Selection", "View", "Go", "Run", "Terminal", "Help"]);
    await page.locator('[data-menu="file"] > summary').click();
    const menuFolderPrompt = page.waitForEvent("dialog").then((dialog) => dialog.accept("menu-folder"));
    await page.locator('[data-command="new-folder"]').click();
    await menuFolderPrompt;
    await page.locator(".folder-item").filter({ hasText: "menu-folder" }).waitFor();
    await page.locator("#empty-state").evaluate((element) => { element.hidden = false; });
    const welcomeFolderPrompt = page.waitForEvent("dialog").then((dialog) => dialog.accept("welcome-folder"));
    await page.locator("#empty-new-folder").click();
    await welcomeFolderPrompt;
    await page.locator(".folder-item").filter({ hasText: "welcome-folder" }).waitFor();
    await page.locator('[data-menu="help"] > summary').click();
    await page.locator('[data-command="shortcuts"]').click();
    await page.locator("#shortcuts-dialog").waitFor({ state: "visible" });
    await page.locator("#shortcuts-close").click();
    assert.equal(await page.locator("#file-forward").isVisible(), true);
    await page.waitForFunction(() => document.querySelector("#save-state-label").textContent === "Synced to your account");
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
    await fillEditor(noLocalStorage, "const storageFallbackTest = true;\n");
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
    await fillEditor(firstEditor, "const firstDevice = true;\n");
    assert.equal((await firstSave).status(), 200);
    assert.equal(heartbeats.length, 1);
    assert.equal(heartbeats[0].file, "main.js");
    assert.equal(Object.values(heartbeats[0]).some((value) => String(value).includes("firstDevice")), false);
    await fillEditor(firstEditor, "const firstDevice = false;\n");
    const secondSave = firstEditor.waitForResponse((response) => response.request().method() === "PUT" &&
      response.url().includes("/api/projects/") && response.request().postData().includes("firstDevice = false"));
    assert.equal((await secondSave).status(), 200);
    assert.equal(heartbeats.length, 1);
    await fillEditor(secondEditor, "const secondDevice = true;\n");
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
    assert.equal(await mobile.locator("#app-menu-bar").isVisible(), true);
    await mobile.locator('[data-menu="help"] > summary').click();
    await mobile.locator('[data-command="shortcuts"]').click();
    await mobile.locator("#shortcuts-dialog").waitFor({ state: "visible" });
    await mobile.locator("#shortcuts-close").click();
    if (process.env.SCREENSHOT_DIR) await mobile.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, "mobile-editor.png") });
    await mobile.setViewportSize({ width: 800, height: 900 });
    assert.equal(await mobile.locator(".topbar").evaluate((element) => element.scrollWidth <= element.clientWidth), true);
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
