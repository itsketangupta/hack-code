import { createHighlighterCore } from "@shikijs/core";
import theme from "@shikijs/themes/github-dark";

export function createTokenizer(createEngine) {
  let highlighter;
  let manifest;
  let queue = Promise.resolve();
  const loaded = new Set();

  async function initialize() {
    if (!highlighter) highlighter = Promise.resolve(createEngine()).then((engine) =>
      createHighlighterCore({ themes: [theme], langs: [], engine }));
    if (!manifest) manifest = fetch("/syntax/manifest.json").then((response) => {
      if (!response.ok) throw new Error("Could not load the language catalog.");
      return response.json();
    });
    return Promise.all([highlighter, manifest]);
  }

  async function loadGrammar(id, engine, index, visited = new Set()) {
    if (loaded.has(id) || visited.has(id)) return;
    const entry = index[id];
    if (!entry) throw new Error("Unknown language.");
    const next = new Set(visited).add(id);
    for (const dependency of entry.dependencies) await loadGrammar(dependency, engine, index, next);
    const { default: grammar } = await import("/syntax/g-" + id + ".js");
    await engine.loadLanguage({ ...grammar, name: entry.scope });
    loaded.add(id);
  }

  return function tokenize(source, id) {
    // Serialize grammar loading so simultaneous split views cannot deadlock on dependencies.
    const task = queue.then(async () => {
      const [engine, index] = await initialize();
      await loadGrammar(id, engine, index);
      return engine.codeToTokens(source, { lang: index[id].scope, theme: "github-dark",
        tokenizeTimeLimit: 100 }).tokens;
    });
    queue = task.catch(() => {});
    return task;
  };
}
