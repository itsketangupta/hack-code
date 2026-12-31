"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../languages");
require("../language-resolver");

test("language detection prefers the longest matching extension", () => {
  const { findEntry } = globalThis.HackLanguageResolver;
  const entries = globalThis.HackLanguages;
  assert.equal(findEntry("src/page.antlers.html", entries).name, "Antlers");
  assert.equal(findEntry("src/PAGE.HTML", entries).name, "HTML");
  assert.equal(findEntry("unknown.unlisted", entries), null);
  for (const entry of entries) {
    assert.ok(entry.extensions.some((extension) => findEntry("sample." + extension, entries)?.name === entry.name),
      entry.name + " has no detectable extension");
  }
});
