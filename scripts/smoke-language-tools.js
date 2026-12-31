"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const { buildConfig, createServer } = require("../server");
async function main() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "hack-code-languages-"));
  const sessions = new Map([["language-test", { id: "language-test",
    user: { id: "language-user", name: "Language Test" }, expiresAt: Date.now() + 600000 }]]);
  const config = buildConfig({ appOrigin: "http://localhost:4173", dataDir, sessionSecret: "test-only", nodeEnv: "test" });
  const server = createServer({ config, sessions });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  config.appOrigin = origin;
  let browser;
  try {
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "msedge", headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(30000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.context().addCookies([{ name: "hack_code_session", value: "language-test", url: origin }]);
    const response = await page.request.post(origin + "/api/projects", { data: { name: "Language demo", files: [
      { name: "main.py", content: "from helper import answer\nprint(answer + 1)\n" },
      { name: "helper.py", content: "answer = 41\n" },
      { name: "main.js", content: "const x = 6; console.log(x * 7);\n" },
      { name: "main.ts", content: "const answer: number = 'wrong';\n" },
      { name: "main.lua", content: "print(6 * 7)\n" },
      { name: "run.ts", content: "const answer: number = 42; console.log(answer);\n" },
      { name: "style.css", content: "body { color: red; }" },
      { name: "index.html", content: "<div>Hello</div>" },
      { name: "data.json", content: "{ broken }" },
      { name: "input.py", content: "name = input()\nprint(name)\n" },
      { name: "module.ts", content: "export const answer = 42;\n" },
      { name: "use.ts", content: "import { answer } from './module';\nconsole.log(answer);\n" },
      { name: "bad.py", content: "def broken(:\n    pass\n" }
    ] } });
    assert.equal(response.status(), 201);
    await page.goto(origin + "/editor/");
    const select = (name) => page.locator(".file-item").filter({ hasText: name }).click();
    await select("main.ts");
    await page.locator("#problems-button").filter({ hasText: /Problems [1-9]/ }).waitFor();
    await page.locator("#problems-button").click();
    await page.locator(".problem-item").first().waitFor();
    await page.locator("#tools-close").click();
    await page.locator("#code-editor").fill("const value = Math.");
    await page.locator("#code-editor").press("Control+Space");
    await page.locator("#suggestions").getByText("abs", { exact: true }).waitFor();
    await select("style.css");
    await page.locator("#code-editor").fill("body { col");
    await page.locator("#code-editor").press("Control+Space");
    await page.locator("#suggestions").getByText("color", { exact: true }).waitFor();
    await select("index.html");
    await page.locator("#code-editor").fill("<di");
    await page.locator("#code-editor").press("Control+Space");
    await page.locator("#suggestions").getByText("div", { exact: true }).waitFor();
    await select("use.ts");
    await page.locator("#code-editor").evaluate((el) => {
      const offset = el.value.lastIndexOf("answer") + 2;
      el.setSelectionRange(offset, offset);
    });
    await page.locator("#code-editor").press("F12");
    await page.locator("#breadcrumb-file").getByText("module.ts", { exact: true }).waitFor();
    await page.locator("#code-editor").evaluate((el) => el.setSelectionRange(14, 14));
    await page.keyboard.press("Control+Shift+P");
    await page.locator("#quick-input").fill("Show type information");
    await page.keyboard.press("Enter");
    await page.locator("#type-info-dialog").waitFor();
    assert.match(await page.locator("#type-info-content").innerText(), /answer/);
    await page.locator("#type-info-close").click();
    await select("bad.py");
    await page.locator("#problems-button").filter({ hasText: /Problems [1-9]/ }).waitFor();
    await select("data.json");
    await page.locator("#problems-button").filter({ hasText: /Problems [1-9]/ }).waitFor();
    async function run(name) {
      await select(name);
      const output = page.locator("#terminal-output");
      const previous = await output.textContent();
      const before = await output.locator(".terminal-line").count().catch(() => 0);
      await page.locator("#run-file").click();
      try { await page.waitForFunction((n) => {
        const lines = document.querySelector("#terminal-output").children;
        return lines.length > n && lines[lines.length - 1].textContent.includes("Process exited");
      }, before, { timeout: 15000 }); } catch (error) { console.log("Terminal:", await output.innerText()); throw error; }
      const text = (await output.textContent()).slice(previous.length);
      assert.match(text, /Process exited with code 0/);
      assert.match(text, /42/);
      await page.locator("#tools-close").click();
    }
    await run("main.py");
    await run("main.js");
    await run("main.lua");
    await run("run.ts");
    await page.locator("#toggle-terminal").click();
    await page.locator("#terminal-input-toggle").click();
    await page.locator("#terminal-stdin").fill("42");
    await page.locator("#tools-close").click();
    await run("input.py");
    await page.locator("#toggle-terminal").click();
    const downloadPromise = page.waitForEvent("download");
    await page.locator("#download-workspace").click();
    const download = await downloadPromise;
    const { unzipSync, strFromU8 } = require("fflate");
    const archive = unzipSync(await fs.readFile(await download.path()));
    assert.match(strFromU8(archive["main.py"]), /from helper import answer/);
    assert.deepEqual(errors, []);
    console.log("TypeScript diagnostics, completions, Python, JavaScript and Lua checks passed.");
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
