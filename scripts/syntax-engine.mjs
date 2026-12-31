import { createHighlighterCore } from "@shikijs/core";
import { createJavaScriptRegexEngine } from "@shikijs/engine-javascript";
import theme from "@shikijs/themes/github-dark";

let highlighter;
let manifest;
const loaded = new Set();
const pending = new Map();

async function initialize() {
  if (!highlighter) highlighter = createHighlighterCore({
    themes: [theme], langs: [], engine: createJavaScriptRegexEngine()
  });
  if (!manifest) manifest = fetch("/syntax/manifest.json").then((response) => response.json());
  return Promise.all([highlighter, manifest]);
}

async function loadGrammar(id, visited = new Set()) {
  if (loaded.has(id) || visited.has(id)) return;
  if (pending.has(id)) return pending.get(id);
  const task = (async () => {
    const [engine, index] = await initialize();
    const entry = index[id];
    if (!entry) throw new Error("Unknown language.");
    const next = new Set(visited).add(id);
    for (const dependency of entry.dependencies) await loadGrammar(dependency, next);
    const { default: grammar } = await import(`/syntax/g-${id}.js`);
    await engine.loadLanguage({ ...grammar, name: entry.scope });
    loaded.add(id);
  })();
  pending.set(id, task);
  try { await task; } finally { pending.delete(id); }
}

export async function tokenize(source, id) {
  await loadGrammar(id);
  const [engine, index] = await initialize();
  return engine.codeToTokens(source, { lang: index[id].scope, theme: "github-dark",
    tokenizeTimeLimit: 100 }).tokens;
}
