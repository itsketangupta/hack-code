"use strict";

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const crypto = require("node:crypto");
const path = require("node:path");

const APP_DIR = path.resolve(__dirname, "..");
const REMOTE_SUCCESS_MARKER = "__HACK_CODE_SYNC_OK__";
const APP_FILES = [
  "app.js",
  "formatter.js",
  "formatter-LICENSE.txt",
  "formatter-THIRD-PARTY-NOTICES.md",
  "github-publish.js",
  "github-workspace.js",
  "highlight.js",
  "languages.js",
  "language-resolver.js",
  "icon.svg",
  "index.html",
  "landing.css",
  "landing.html",
  "landing.js",
  "assets/landing/ribbon.webp",
  "manifest.json",
  "package.json",
  "README.md",
  "server.js",
  "service-worker.js",
  "styles.css",
  "error-page.css",
  "language-tools.css",
  "language-tools.js",
  "scripts/build-runtime.js",
  "scripts/language-analysis.mjs",
  "scripts/language-web.mjs",
  "scripts/language-zip.mjs",
  "scripts/language-typescript.mjs",
  "scripts/language-lua.mjs",
  "scripts/browser-globals.mjs",
  "scripts/local-terminal.js",
  "scripts/language-program.mjs",
  "tools-panel.css",
  "tools-panel.js",
  "workspace.css",
  "workspace-ui.js",
  "syntax-colors.css",
  "syntax/engine.js",
  "syntax/compat.js",
  "syntax/manifest.json",
  "syntax/GRAMMAR-NOTICES.txt",
  "package-lock.json",
  "scripts/sync-nest.js",
  "assets/languages/DEVICON-LICENSE.txt",
  "assets/languages/PRISM-LICENSE.txt",
  "assets/languages/VSCODE-ICONS-LICENSE.txt",
  ".env.example"
];
const LANGUAGE_ICON_FILES = fs.readdirSync(path.join(APP_DIR, "assets", "languages"))
  .filter((name) => /^[a-z0-9-]+\.svg$/i.test(name))
  .sort()
  .map((name) => path.posix.join("assets", "languages", name));
const SYNTAX_FILES = fs.readdirSync(path.join(APP_DIR, "syntax"))
  .filter((name) => /^g-\d+\.js$/.test(name)).sort().map((name) => `syntax/${name}`);
const DOWNLOAD_FILES = ["HackCode-Windows.exe", "HackCode-macOS.dmg", "HackCode-Android.apk"]
  .filter((name) => fs.existsSync(path.join(APP_DIR, "downloads", name))).map((name) => `downloads/${name}`);
const RUNTIME_FILES = fs.readdirSync(path.join(APP_DIR, "language-runtime"))
  .filter((name) => /^[a-zA-Z0-9_-]+\.(?:js|json)$/.test(name)).map((name) => "language-runtime/" + name);
const DEPLOY_FILES = [...APP_FILES, ...LANGUAGE_ICON_FILES, ...SYNTAX_FILES, ...DOWNLOAD_FILES, ...RUNTIME_FILES];
const USAGE = [
  "Usage: node scripts/sync-nest.js <nest-username> [--restart]",
  "Copies the Hack Code app files to ~/hack-code on hackclub.app.",
  "The script does not copy .env, data, or your SSH private key.",
  "Use --restart only after creating the hack-code.service systemd service."
].join("\n");

function parseArgs(args) {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) return { help: true };
  if (args.length < 1 || args.length > 2) throw new Error(USAGE);

  const [username, option] = args;
  if (!/^[a-zA-Z0-9._-]{1,64}$/.test(username) || username.startsWith("-")) {
    throw new Error("Provide your Nest username using letters, numbers, dots, underscores, or hyphens.");
  }
  if (option && option !== "--restart") throw new Error(USAGE);
  return { username, restart: option === "--restart" };
}

function runSsh(remote, command, input) {
  const args = ["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", remote, command];
  const runOptions = {
    cwd: APP_DIR,
    encoding: "utf8"
  };
  if (input !== undefined) runOptions.input = input;
  const result = spawnSync("ssh", args, runOptions);
  if (result.error) {
    console.error(`Could not complete ssh: ${result.error.message}. ${String(result.stderr || "").trim()}`);
    return false;
  }
  if (result.status !== 0 && !String(result.stdout || "").includes(REMOTE_SUCCESS_MARKER)) {
    console.error(`ssh failed with exit status ${result.status}.${result.stderr ? ` ${result.stderr.trim()}` : ""}`);
    return false;
  }
  return true;
}

function createArchive() {
  const result = spawnSync("tar", ["-cf", "-", "-C", APP_DIR, "-T", "-"], {
    input: DEPLOY_FILES.join("\n") + "\n", maxBuffer: 128 * 1024 * 1024
  });
  if (result.error || result.status !== 0) throw new Error(result.error?.message || String(result.stderr));
  return result.stdout;
}

function main(args) {
  let options;
  try {
    options = parseArgs(args);
  } catch (error) {
    console.error(error.message);
    return 2;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }

  const remote = `${options.username}@hackclub.app`;
  let archive;
  try { archive = createArchive(); } catch (error) {
    console.error(`Could not package the app: ${error.message}`);
    return 1;
  }
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "hack-code-sync-"));
  const archivePath = path.join(temporary, "app.tar");
  const remoteArchive = `hack-code-upload-${Date.now()}-${process.pid}.tar`;
  try {
    fs.writeFileSync(archivePath, archive);
    console.log("Copying the app files over SSH (excluding .env and data)...");
    const copy = spawnSync("scp", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15",
      archivePath, `${remote}:${remoteArchive}`], { encoding: "utf8" });
    const digest = crypto.createHash("sha256").update(archive).digest("hex");
    const verified = runSsh(remote, `test "$(sha256sum ~/${remoteArchive} | cut -d ' ' -f 1)" = "${digest}" && printf ${REMOTE_SUCCESS_MARKER}`);
    if (!verified) {
      console.error(`Could not verify the copied archive: ${copy.error?.message || copy.stderr || copy.status}`);
      return 1;
    }
    const deploy = `if [ -d ~/hack-code ]; then cp -a ~/hack-code ~/hack-code-backup-$(date +%Y%m%d-%H%M%S); fi && mkdir -p ~/hack-code && tar -xf ~/${remoteArchive} -C ~/hack-code && rm -f ~/${remoteArchive} && printf ${REMOTE_SUCCESS_MARKER}`;
    if (!runSsh(remote, deploy)) return 1;
  } finally {
    if (fs.existsSync(archivePath)) fs.unlinkSync(archivePath);
    fs.rmdirSync(temporary);
  }
  if (options.restart && !runSsh(remote, `systemctl restart hack-code.service && printf ${REMOTE_SUCCESS_MARKER}`)) return 1;
  console.log(options.restart
    ? "Hack Code files synced and the systemd service restarted."
    : "Hack Code files synced. Set up .env and hack-code.service on Nest.");
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { DEPLOY_FILES, parseArgs };
