"use strict";

const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");
const getLoader = require("prismjs/dependencies");
const components = require("prismjs/components.json");

const root = path.resolve(__dirname, "..");
// Each entry contains a display name, icon, Prism grammar and file extensions.
const definitions = [
  ["JavaScript", "javascript", "javascript", "js mjs cjs"],
  ["JavaScript JSX", "react", "jsx", "jsx"],
  ["TypeScript", "typescript", "typescript", "ts mts cts"],
  ["TypeScript JSX", "react", "tsx", "tsx"],
  ["HTML", "html5", "markup", "html htm"], ["CSS", "css3", "css", "css"],
  ["Sass", "sass", "scss", "scss sass"], ["Less", "less", "less", "less"],
  ["JSON", "json", "json", "json jsonc"], ["Markdown", "markdown", "markdown", "md markdown mdx"],
  ["Python", "python", "python", "py pyw"], ["Java", "java", "java", "java"],
  ["C", "c", "c", "c h"], ["C++", "cplusplus", "cpp", "cpp cc cxx hpp hh"],
  ["C#", "csharp", "csharp", "cs csx"], ["Go", "go", "go", "go"],
  ["Rust", "rust", "rust", "rs"], ["PHP", "php", "php", "php"],
  ["Ruby", "ruby", "ruby", "rb"], ["Kotlin", "kotlin", "kotlin", "kt kts"],
  ["Swift", "swift", "swift", "swift"], ["Dart", "dart", "dart", "dart"],
  ["Bash", "bash", "bash", "sh bash zsh"], ["SQL", "sql", "sql", "sql"],
  ["YAML", "yaml", "yaml", "yaml yml"], ["XML", "xml", "markup", "xml svg"],
  ["Lua", "lua", "lua", "lua"], ["R", "r", "r", "r"],
  ["Scala", "scala", "scala", "scala sc"], ["Perl", "perl", "perl", "pl pm"],
  ["Elixir", "elixir", "elixir", "ex exs"], ["Haskell", "haskell", "haskell", "hs"],
  ["Clojure", "clojure", "clojure", "clj cljs cljc"], ["Objective-C", "objectivec", "objectivec", "m mm"],
  ["PowerShell", "powershell", "powershell", "ps1 psm1"], ["Groovy", "groovy", "groovy", "groovy gradle"],
  ["Julia", "julia", "julia", "jl"], ["Fortran", "fortran", "fortran", "f f90"],
  ["Assembly", "file", "nasm", "asm nasm"], ["Racket", "racket", "racket", "rkt"],
  ["GraphQL", "graphql", "graphql", "graphql gql"], ["TOML", "toml", "toml", "toml"],
  ["Protobuf", "protobuf", "protobuf", "proto"], ["Solidity", "solidity", "solidity", "sol"],
  ["CoffeeScript", "coffeescript", "coffeescript", "coffee"], ["Vue", "vuejs", "markup", "vue"],
  ["Svelte", "svelte", "markup", "svelte"], ["Dockerfile", "docker", "docker", "dockerfile"],
  ["Git", "git", "git", "gitignore gitattributes"], ["Plain Text", "text", "", "txt text"]
];

const aliases = { objectivec: "objective-c" };
const iconRoot = path.join(root, "assets", "languages");
fs.mkdirSync(iconRoot, { recursive: true });
function copyIcon(name) {
  const target = path.join(iconRoot, `${name}.svg`);
  if (fs.existsSync(target)) return;
  const sourceName = aliases[name] || name;
  const folder = path.join(root, "node_modules", "devicon", "icons", sourceName);
  if (!fs.existsSync(folder)) return;
  const files = fs.readdirSync(folder).filter((file) => file.endsWith(".svg"));
  const file = files.find((item) => item.endsWith("-original.svg")) ||
    files.find((item) => item.endsWith("-plain.svg")) || files[0];
  if (file) fs.copyFileSync(path.join(folder, file), target);
}
for (const [, icon] of definitions) copyIcon(icon);
const available = new Set(fs.readdirSync(iconRoot).filter((file) => file.endsWith(".svg")).map((file) => file.slice(0, -4)));
const catalog = definitions.map(([name, icon, grammar, extensions]) => ({
  name, icon: available.has(icon) ? icon : "file", grammar, extensions: extensions.split(" ")
}));
fs.writeFileSync(path.join(root, "languages.js"), `globalThis.HackLanguages = ${JSON.stringify(catalog)};\n`);
const grammars = [...new Set(catalog.map((entry) => entry.grammar).filter(Boolean))];
const loader = getLoader(components, grammars, ["markup", "css", "clike", "javascript"]);
const ordered = loader.getIds().filter((name) => !["markup", "css", "clike", "javascript"].includes(name));
const entry = [
  'const Prism = require("prismjs/components/prism-core");',
  'globalThis.Prism = Prism; Prism.manual = true;',
  'require("prismjs/components/prism-markup");',
  'require("prismjs/components/prism-css");',
  'require("prismjs/components/prism-clike");',
  'require("prismjs/components/prism-javascript");',
  ...ordered.map((name) => `require("prismjs/components/prism-${name}");`)
].join("\n");
esbuild.buildSync({ stdin: { contents: entry, resolveDir: root, sourcefile: "prism-entry.js" },
  bundle: true, minify: true, platform: "browser", outfile: path.join(root, "highlight.js") });
console.log(`Built ${catalog.length} language entries and ${grammars.length} grammars.`);
