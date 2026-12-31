"use strict";
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const folder = path.resolve(process.argv[2] || process.cwd());
if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
  console.error("Choose an existing project folder.");
  process.exit(1);
}
const shell = process.platform === "win32" ? (process.env.ComSpec || "cmd.exe") : (process.env.SHELL || "/bin/sh");
const terminal = spawn(shell, [], { cwd: folder, stdio: "inherit" });
terminal.on("error", (error) => { console.error(error.message); process.exitCode = 1; });
terminal.on("exit", (code) => { process.exitCode = code ?? 1; });
