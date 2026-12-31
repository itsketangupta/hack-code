"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const { buildConfig, createServer } = require("../server");

const samples = {
  JavaScript: 'const answer = 42;\nfunction greet(name) { return "Hello " + name; }',
  "JavaScript JSX": 'const greeting = <p>Hello</p>;',
  TypeScript: 'type Greeting = string;\nconst greeting: Greeting = "Hello";',
  "TypeScript JSX": 'const greeting: string = "Hello";\nconst view = <p>{greeting}</p>;',
  HTML: '<main class="greeting">Hello</main>',
  CSS: '.greeting { color: red; font-size: 16px; }',
  JSON: '{"greeting": "Hello", "count": 42}',
  Markdown: '# Hello\n\nA **small** project.',
  Python: 'def greet(name):\n    return "Hello " + name\nprint(greet("Ada"))',
  Java: 'class Hello { static int count = 42; }',
  C: 'int main(void) { return 42; }',
  "C++": 'int answer() { return 42; }',
  "C#": 'class Hello { public int Count = 42; }',
  Go: 'package main\nfunc answer() int { return 42 }',
  Rust: 'fn answer() -> i32 { 42 }',
  PHP: '<?php $answer = 42; echo $answer; ?>',
  Ruby: 'def answer\n  42\nend',
  Kotlin: 'fun answer(): Int = 42',
  Swift: 'let answer: Int = 42',
  Dart: 'int answer() => 42;',
  Bash: 'name="Ada"\necho "Hello $name"',
  SQL: 'SELECT name FROM people WHERE count = 42;',
  YAML: 'greeting: Hello\ncount: 42',
  XML: '<greeting count="42">Hello</greeting>',
  Nim: 'let answer = 42\necho "Hello " & $answer',
  Bqn: 'Square ← ×˜\nSquare 4',
  Postscript: '%!PS\n/answer 42 def\nanswer',
  "Regular-Expression": '^[a-z]+\\d{2}$',
  Verse: 'answer:int = 42\nGreeting():string = "Hello"',
  Restructuredtext: 'Hello\n=====\n\nA **small** project.'
};

async function main() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "hack-code-languages-"));
  const sessions = new Map([["language-test", { id: "language-test",
    user: { id: "language-user", name: "Language Test" }, expiresAt: Date.now() + 600000 }]]);
  const config = buildConfig({ appOrigin: "http://localhost:4173", dataDir,
    sessionSecret: "language-test-only", nodeEnv: "test" });
  const server = createServer({ config, sessions });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  config.appOrigin = origin;
  let browser;
  try {
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "msedge", headless: true });
    const page = await browser.newPage();
    await page.goto(origin);
    await page.addScriptTag({ url: origin + "/highlight.js" });
    await page.addScriptTag({ url: origin + "/language-resolver.js" });
    const results = await page.evaluate(async (samples) => {
      const { tokenize } = await import("/syntax/engine.js");
      const failures = [];
      let tested = 0;
      let sampled = 0;
      for (const entry of HackLanguages) {
        tested++;
        const reachable = entry.extensions.some((ext) =>
          HackLanguageResolver.findEntry("sample." + ext, HackLanguages)?.name === entry.name);
        if (!reachable) failures.push(entry.name + ": no detectable extension");
        const source = samples[entry.name] || "example 42\nsecond line";
        if (samples[entry.name]) sampled++;
        try {
          if (entry.grammar.startsWith("tm:")) {
            const lines = await tokenize(source, Number(entry.grammar.slice(3)));
            const text = lines.map((line) => line.map((token) => token.content).join("")).join("\n");
            if (text !== source) failures.push(entry.name + ": token text differs");
            if (samples[entry.name] && new Set(lines.flat().map((token) => token.color)).size < 2) {
              failures.push(entry.name + ": sample has no distinct syntax colors");
            }
          } else if (entry.grammar) {
            const grammar = Prism.languages[entry.grammar];
            if (!grammar) throw new Error("Missing Prism grammar");
            const el = document.createElement("div");
            el.innerHTML = Prism.highlight(source, grammar, entry.grammar);
            if (el.textContent !== source) failures.push(entry.name + ": token text differs");
            if (samples[entry.name] && !el.querySelector(".token")) failures.push(entry.name + ": sample has no tokens");
          }
        } catch (error) { failures.push(entry.name + ": " + String(error)); }
      }
      return { tested, sampled, failures };
    }, samples);
    console.log(JSON.stringify(results, null, 2));
    assert.deepEqual(results.failures, []);
    await page.context().addCookies([{ name: "hack_code_session", value: "language-test", url: origin }]);
    await page.goto(origin + "/editor/");
    await page.locator(".file-item").filter({ hasText: "main.js" }).click();
    await page.locator("#language-label").click();
    await page.locator("#quick-input").fill("Nim");
    await page.locator(".quick-result").filter({ hasText: /^Nim/ }).first().click();
    assert.equal(await page.locator("#language-label").innerText(), "Nim");
    await page.locator("#code-editor").fill('let answer = 42\necho "Hello " & $answer');
    await page.waitForFunction(() => document.querySelector("#syntax-code span[class^='tm-']"));
    await page.locator("#language-label").click();
    await page.locator(".quick-result").filter({ hasText: "Auto detect" }).click();
    assert.equal(await page.locator("#language-label").innerText(), "JavaScript");
    console.log("Language mode editor checks passed.");
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
