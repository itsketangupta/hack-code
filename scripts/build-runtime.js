"use strict";
const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");
const root = path.resolve(__dirname, "..");
const out = path.join(root, "language-runtime");
fs.mkdirSync(out, { recursive: true });
async function main() {
  for (const name of fs.readdirSync(out)) {
    if (/^(?:analysis\.js|program\.js|zip\.js|chunk-[A-Z0-9]+\.js|typescript-libs\.json|third-party-notices\.json)$/.test(name)) {
      fs.unlinkSync(path.join(out, name));
    }
  }
  const build = await esbuild.build({ metafile: true, absWorkingDir: root, entryPoints: {
    analysis: "scripts/language-analysis.mjs", program: "scripts/language-program.mjs", zip: "scripts/language-zip.mjs"
  }, outdir: out, bundle: true, splitting: true, format: "esm", platform: "browser",
  target: "es2022", minify: true, chunkNames: "chunk-[hash]",
  inject: ["scripts/browser-globals.mjs"],
  plugins: [{ name: "browser-builtins", setup(build) {
    build.onLoad({ filter: /fengari[\\/]src[\\/].*\.js$/ }, (args) => ({
      contents: fs.readFileSync(args.path, "utf8").replace(/typeof process/g, '"undefined"'), loader: "js"
    }));
    build.onResolve({ filter: /^(fs|path|os|child_process|crypto|readline|vm)$/ }, (args) => ({ path: args.path, namespace: "browser-builtins" }));
    build.onLoad({ filter: /.*/, namespace: "browser-builtins" }, (args) => ({
      contents: args.path === "os"
        ? "module.exports = { constants: { errno: { EBADF: 9, ENOENT: 2 } }, platform: () => 'browser', arch: () => 'wasm', homedir: () => '/workspace', tmpdir: () => '/tmp', EOL: '\\n' };"
        : args.path === "fs"
          ? "module.exports = { constants: { O_RDONLY: 0, O_WRONLY: 1, O_RDWR: 2, O_CREAT: 64, O_TRUNC: 512, O_APPEND: 1024 } };"
          : "module.exports = {};", loader: "js"
    }));
  } }],
  external: ["util"],
  logLevel: "warning" });
  const lib = path.join(root, "node_modules/typescript/lib");
  const declarations = {};
  for (const name of fs.readdirSync(lib).filter((name) => /^lib(?:\..+)?\.d\.ts$/.test(name))) {
    declarations[name] = fs.readFileSync(path.join(lib, name), "utf8");
  }
  fs.writeFileSync(path.join(out, "typescript-libs.json"), JSON.stringify(declarations));
  const notices = {};
  for (const input of Object.keys(build.metafile.inputs)) {
    const parts = input.split("/");
    const index = parts.lastIndexOf("node_modules");
    if (index < 0 || !parts[index + 1]) continue;
    const count = parts[index + 1].startsWith("@") ? 2 : 1;
    const dir = path.resolve(root, ...parts.slice(0, index + 1 + count));
    if (notices[dir]) continue;
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
      const texts = {};
      for (const file of fs.readdirSync(dir).filter((name) => /^(?:license(?:\.txt|\.md)?|notice(?:\.txt|\.md)?|thirdpartynotices\.txt|thirdpartynoticetext\.txt)$/i.test(name))) {
        texts[file] = fs.readFileSync(path.join(dir, file), "utf8");
      }
      notices[dir] = { name: pkg.name, version: pkg.version, license: pkg.license, texts };
    } catch {}
  }
  fs.writeFileSync(path.join(out, "third-party-notices.json"), JSON.stringify(Object.values(notices)));
  console.log("Built language analysis and program runtimes.");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
