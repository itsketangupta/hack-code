"use strict";

const path = require("node:path");
const fs = require("node:fs");
require("esbuild").buildSync({
  entryPoints: [path.join(__dirname, "formatter-entry.js")],
  outfile: path.join(__dirname, "..", "formatter.js"),
  bundle: true, minify: true, format: "esm", platform: "browser", target: "es2022",
  legalComments: "eof", logLevel: "warning"
});
for (const [source, target] of [["LICENSE", "formatter-LICENSE.txt"], ["THIRD-PARTY-NOTICES.md", "formatter-THIRD-PARTY-NOTICES.md"]]) {
  fs.copyFileSync(require.resolve("prettier/package.json").replace(/package\.json$/, source), path.join(__dirname, "..", target));
}
console.log("Built the local formatter.");
