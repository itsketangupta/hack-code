import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { all } from "@wooorm/starry-night";
import { build } from "esbuild";
import { tokenColors } from "./syntax-palette.mjs";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const syntaxDir = path.join(root, "syntax");
const iconsDir = path.join(root, "assets", "languages");
const iconSet = require("@iconify-json/vscode-icons/icons.json");
const baseSource = await fs.readFile(path.join(root, "languages.js"), "utf8");
const base = JSON.parse(baseSource.slice(baseSource.indexOf("[") , baseSource.lastIndexOf("]") + 1));
const scopes = new Map(all.map((grammar, id) => [grammar.scopeName, id]));
const manifest = {};
const extra = [];
const names = new Set(base.map((item) => item.name.toLowerCase()));
const usedExtensions = new Set(base.flatMap((item) => item.extensions));
const iconKeys = Object.keys(iconSet.icons);
const iconLookup = new Map(iconKeys.filter((key) => key.startsWith("file-type-"))
  .map((key) => [key.slice(10), key]));
await fs.mkdir(syntaxDir, { recursive: true });

function svgFor(icon) {
  const width = icon.width || iconSet.width || 16;
  const height = icon.height || iconSet.height || 16;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${icon.body}</svg>`;
}

function genericIcon(id) {
  const colors = ["#79b8ff", "#b392f0", "#85e89d", "#ffab70", "#f97583", "#9ecbff"];
  const color = colors[id % colors.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path fill="#24292e" stroke="${color}" stroke-width="2" d="M7 2h13l6 6v22H7z"/><path fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="m13 15-4 4 4 4m7-8 4 4-4 4m-3-10-2 12"/></svg>`;
}

for (let id = 0; id < all.length; id += 1) {
  const grammar = all[id];
  manifest[id] = { scope: grammar.scopeName,
    dependencies: (grammar.dependencies || []).map((scope) => scopes.get(scope)).filter((value) => value !== undefined) };
  await fs.writeFile(path.join(syntaxDir, `g-${id}.js`), `export default ${JSON.stringify(grammar)};\n`);
  if (!/^(source|text)\./.test(grammar.scopeName) || !grammar.names?.length || !grammar.extensions?.length) continue;
  const name = grammar.names[0];
  if (names.has(name.toLowerCase())) continue;
  names.add(name.toLowerCase());
  const extensions = grammar.extensions.map((ext) => ext.replace(/^\./, "").toLowerCase())
    .filter((ext) => /^[a-z0-9][a-z0-9.+_-]*$/.test(ext) && !usedExtensions.has(ext));
  if (!extensions.length) continue;
  extensions.forEach((ext) => usedExtensions.add(ext));
  const iconKey = iconLookup.get(name.toLowerCase()) || extensions.map((ext) => iconLookup.get(ext)).find(Boolean);
  const icon = `extra-${id}`;
  await fs.writeFile(path.join(iconsDir, `${icon}.svg`), iconKey ? svgFor(iconSet.icons[iconKey]) : genericIcon(id));
  extra.push({ name: name.replace(/(^|[- ])\w/g, (part) => part.toUpperCase()),
    icon, grammar: `tm:${id}`, extensions });
}
await fs.writeFile(path.join(syntaxDir, "manifest.json"), JSON.stringify(manifest));
await fs.writeFile(path.join(root, "languages.js"), `globalThis.HackLanguages = ${JSON.stringify([...base, ...extra])};\n`);
await fs.copyFile(path.join(root, "node_modules", "@wooorm", "starry-night", "notice"), path.join(syntaxDir, "GRAMMAR-NOTICES.txt"));
await fs.writeFile(path.join(root, "syntax-colors.css"), tokenColors());
await build({ entryPoints: [path.join(root, "scripts", "syntax-engine.mjs")], bundle: true, minify: true,
  platform: "browser", format: "esm", target: "es2022", outfile: path.join(syntaxDir, "engine.js") });
console.log(`Built ${extra.length + base.length} language entries and ${all.length} grammar assets.`);
