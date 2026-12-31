import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
for (const [entry, output] of [["syntax-engine.mjs", "engine.js"], ["syntax-compat.mjs", "compat.js"]]) {
  await build({ entryPoints: [path.join(root, "scripts", entry)], bundle: true, minify: true,
    platform: "browser", format: "esm", target: "es2022",
    external: ["/syntax/*"], outfile: path.join(root, "syntax", output) });
}
