"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

test("the language catalog includes 500+ entries with bundled icons and grammar assets", () => {
  require("../languages");
  const languages = globalThis.HackLanguages;
  assert.ok(languages.length >= 500);
  for (const entry of languages) {
    assert.ok(fs.existsSync(path.join(__dirname, "..", "assets", "languages", entry.icon + ".svg")), entry.name);
    if (entry.grammar.startsWith("tm:")) {
      assert.ok(fs.existsSync(path.join(__dirname, "..", "syntax", "g-" + entry.grammar.slice(3) + ".js")), entry.name);
    }
  }
});
