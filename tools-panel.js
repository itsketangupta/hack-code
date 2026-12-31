(function () {
  "use strict";

  function init({ getState, openFile, revealMatch }) {
    const find = (selector) => document.querySelector(selector);
    const panel = find("#tools-panel");
    const previewButton = find("#open-preview");
    const terminalButton = find("#toggle-terminal");
    const previewView = find("#tools-preview");
    const terminalView = find("#tools-terminal");
    const entry = find("#preview-entry");
    const surface = find("#preview-surface");
    const shadow = surface.attachShadow({ mode: "open" });
    const empty = find("#preview-empty");
    const output = find("#terminal-output");
    const input = find("#terminal-input");
    const prompt = find("#terminal-prompt");
    const refreshButton = find("#preview-refresh");
    let tab = "terminal";
    let selectedEntry = "";
    let lastProject;
    let cwd = "";
    let history = [];
    let historyIndex = 0;
    let timer = 0;
    let expanded = false;
    let worker = null;
    const stopButton = find("#terminal-stop");
    const stdin = find("#terminal-stdin");
    const inputToggle = find("#terminal-input-toggle");
    const problemsView = find("#tools-problems");
    const problemsButton = find("#problems-button");
    let currentProblems = [], problemFile = "", problemIndex = -1;

    function write(line, kind = "") {
      const row = document.createElement("div");
      row.className = "terminal-line" + (kind ? " " + kind : "");
      row.textContent = String(line).slice(0, 12000);
      output.append(row);
      while (output.childElementCount > 2000) output.firstElementChild.remove();
      output.scrollTop = output.scrollHeight;
    }

    function stopProgram() {
      if (!worker) return;
      worker.terminate();
      worker = null;
      stopButton.hidden = true;
      write("Program stopped.", "muted");
    }
    function runProgram(language, name) {
      const state = getState();
      const file = state.files.find((item) => item.name === name && item.encoding !== "base64");
      if (!file) { write("File not found: " + (name || ""), "error"); return; }
      if (worker) stopProgram();
      try {
        const running = new Worker("/language-runtime/program.js", { type: "module" });
        worker = running;
        stopButton.hidden = false;
        write("Running " + name + "?", "muted");
        running.onmessage = ({ data }) => {
          if (worker !== running) return;
          if (data.type === "done") {
            write("Process exited with code " + data.code + ".", "muted");
            running.terminate(); worker = null; stopButton.hidden = true;
          } else write(data.text || "", data.type === "stderr" ? "error" : "");
        };
        running.onerror = (event) => {
          if (worker !== running) return;
          write("Runtime error: " + (event.message || "Unable to start runtime."), "error");
          running.terminate(); worker = null; stopButton.hidden = true;
        };
        running.postMessage({ type: "run", language, name, code: file.content, files: state.files, stdin: stdin.value });
      } catch (error) { write(String(error.message || error), "error"); }
    }
    async function downloadZip() {
      try {
        const { zipSync, strToU8 } = await import("/language-runtime/zip.js");
        const state = getState();
        const entries = Object.create(null);
        for (const folder of state.folders || []) entries[folder + "/"] = new Uint8Array();
        for (const file of state.files) {
          entries[file.name] = file.encoding === "base64"
            ? Uint8Array.from(atob(file.content), (char) => char.charCodeAt(0)) : strToU8(file.content);
        }
        const blob = new Blob([zipSync(entries, { level: 6 })], { type: "application/zip" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = (state.name || "project").replace(/[^a-zA-Z0-9_.-]+/g, "-") + ".zip";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (error) { write("Could not download ZIP: " + (error.message || error), "error"); }
    }
    function runFile(name = getState().active) {
      show("terminal");
      const ext = (name || "").split(".").pop().toLowerCase();
      if (ext === "py") runProgram("python", name);
      else if (["js", "ts", "mjs", "cjs"].includes(ext)) runProgram("javascript", name);
      else if (ext === "lua") runProgram("lua", name);
      else write("Run supports Python, JavaScript, TypeScript and Lua.", "error");
    }
    function navigateProblem(direction) {
      if (!currentProblems.length) { show("problems"); return; }
      problemIndex = (problemIndex + direction + currentProblems.length) % currentProblems.length;
      const problem = currentProblems[problemIndex];
      revealMatch(problemFile, problem.start, problem.length);
    }
    function setProblems(name, problems) {
      if (problemFile !== name) problemIndex = -1;
      problemFile = name;
      currentProblems = problems;
      if (problemIndex >= problems.length) problemIndex = -1;
      problemsButton.textContent = "Problems " + problems.length;
      problemsButton.classList.toggle("has-errors", problems.length > 0);
      problemsView.replaceChildren();
      if (!problems.length) { problemsView.textContent = "No problems in the current file."; return; }
      for (const problem of problems) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "problem-item";
        const mark = document.createElement("span");
        mark.className = "problem-mark"; mark.textContent = "?";
        button.append(mark, problem.message + " ? " + name + ":" + problem.line + ":" + problem.column);
        button.addEventListener("click", () => revealMatch(name, problem.start, problem.length));
        problemsView.append(button);
      }
    }
    function resetTerminal() {
      if (worker) { worker.terminate(); worker = null; stopButton.hidden = true; }
      cwd = "";
      history = [];
      historyIndex = 0;
      output.replaceChildren();
      write("Workspace terminal. Type help to see available commands.", "muted");
      updatePrompt();
    }

    function clearTerminal() {
      output.replaceChildren();
      input.value = "";
      write("Terminal cleared.", "muted");
    }

    function updatePrompt() {
      prompt.textContent = "/" + (cwd ? cwd + "/" : "") + " $";
    }

    function normalize(path, base = "") {
      const parts = path.startsWith("/") ? [] : base.split("/").filter(Boolean);
      for (const part of path.replace(/\\/g, "/").split("/")) {
        if (!part || part === ".") continue;
        if (part === "..") parts.pop();
        else parts.push(part);
      }
      return parts.join("/");
    }

    function folders(state) {
      const result = new Set(["", ...(state.folders || [])]);
      for (const file of state.files) {
        const parts = file.name.split("/");
        parts.pop();
        while (parts.length) {
          result.add(parts.join("/"));
          parts.pop();
        }
      }
      return result;
    }

    function tokenize(line) {
      return (line.match(/"[^"]*"|'[^']*'|\S+/g) || []).map((part) =>
        (part.startsWith('"') && part.endsWith('"')) || (part.startsWith("'") && part.endsWith("'"))
          ? part.slice(1, -1) : part);
    }

    function run(line) {
      const state = getState();
      const [command, ...args] = tokenize(line);
      if (!command) return;
      const path = normalize(args[0] || "", cwd);
      const dirs = folders(state);
      const file = state.files.find((item) => item.name === path);
      const runners = { python: "python", python3: "python", py: "python", node: "javascript",
        js: "javascript", javascript: "javascript", ts: "javascript", lua: "lua" };
      if (command === "run") {
        if (!args[0]) write("Usage: run <file>", "error");
        else runFile(path);
        return;
      }
      if (command === "node") {
        write("Node.js requires the local terminal. Use js for the browser interpreter.", "muted");
        return;
      }
      if (Object.hasOwn(runners, command)) {
        if (!args[0]) { write("Usage: " + command + " <file>", "error"); return; }
        runProgram(runners[command], path);
        return;
      }
      switch (command) {
        case "help":
          write("help  pwd  ls [path]  cd [folder]  cat <file>  open <file>  run <file>  echo <text>  clear\npython[3] / py / js / ts / lua <file>");
          write("Programs run in browser interpreters. System programs are unavailable.", "muted");
          break;
        case "pwd": write("/" + cwd); break;
        case "ls": {
          if (file) { write(file.name.split("/").pop()); break; }
          if (!dirs.has(path)) { write("ls: folder not found: " + (args[0] || "/"), "error"); break; }
          const prefix = path ? path + "/" : "";
          const children = new Map();
          for (const dir of dirs) {
            if (dir && dir.startsWith(prefix)) {
              const rest = dir.slice(prefix.length);
              if (rest && !rest.includes("/")) children.set(rest, true);
            }
          }
          for (const item of state.files) {
            if (item.name.startsWith(prefix)) {
              const rest = item.name.slice(prefix.length);
              if (rest && !rest.includes("/")) children.set(rest, false);
            }
          }
          write([...children].sort(([a], [b]) => a.localeCompare(b))
            .map(([name, dir]) => name + (dir ? "/" : "")).join("  ") || "(empty)");
          break;
        }
        case "cd":
          if (dirs.has(path)) { cwd = path; updatePrompt(); }
          else write("cd: folder not found: " + (args[0] || ""), "error");
          break;
        case "cat":
          if (!args.length) write("Usage: cat <file>", "error");
          else if (!file) write("cat: file not found: " + args[0], "error");
          else if (file.encoding === "base64") write("Binary file cannot be displayed.", "muted");
          else write(file.content);
          break;
        case "open":
          if (!file) write("open: file not found: " + (args[0] || ""), "error");
          else { openFile(file.name); write("Opened " + file.name, "muted"); }
          break;
        case "echo": write(args.join(" ")); break;
        case "clear": output.replaceChildren(); break;
        default: write(command + ": command not found. Type help for available commands.", "error");
      }
    }

    function mimeFor(name) {
      const ext = name.split(".").pop().toLowerCase();
      return ({ css: "text/css", js: "text/javascript", mjs: "text/javascript",
        html: "text/html", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg",
        jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif",
        ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf",
        mp3: "audio/mpeg", mp4: "video/mp4" })[ext] || "application/octet-stream";
    }

    function assetUrl(file) {
      if (file.encoding === "base64") return "data:" + mimeFor(file.name) + ";base64," + file.content;
      return "data:" + mimeFor(file.name) + ";charset=utf-8," + encodeURIComponent(file.content);
    }

    function renderPreview() {
      if (panel.hidden || tab !== "preview") return;
      const state = getState();
      const files = new Map(state.files.map((file) => [file.name, file]));
      const htmlFiles = state.files.filter((file) => /\.html?$/i.test(file.name) && file.encoding !== "base64")
        .map((file) => file.name).sort();
      if (!htmlFiles.includes(selectedEntry)) {
        selectedEntry = htmlFiles.includes(state.active) ? state.active
          : htmlFiles.includes("index.html") ? "index.html" : htmlFiles[0] || "";
      }
      entry.replaceChildren(...htmlFiles.map((name) => {
        const option = document.createElement("option");
        option.value = name;
        option.textContent = name;
        return option;
      }));
      entry.value = selectedEntry;
      entry.disabled = !selectedEntry;
      refreshButton.disabled = !selectedEntry;
      empty.hidden = Boolean(selectedEntry);
      surface.hidden = !selectedEntry;
      shadow.replaceChildren();
      shadow.adoptedStyleSheets = [];
      if (!selectedEntry) return;
      const parent = (name) => name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "";
      function lookup(url, base) {
        if (!url || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(url)) return null;
        let path = url.split(/[?#]/)[0];
        try { path = decodeURIComponent(path); } catch {}
        return files.get(normalize(path, base)) || null;
      }
      function cssAssets(css, base) {
        return css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (match, quote, url) => {
          const file = lookup(url.trim(), base);
          return file ? 'url("' + assetUrl(file) + '")' : match;
        });
      }
      const doc = new DOMParser().parseFromString(files.get(selectedEntry).content, "text/html");
      const base = parent(selectedEntry);
      const css = [];
      for (const node of doc.querySelectorAll("style, link[rel=stylesheet]")) {
        if (node.tagName === "STYLE") css.push(cssAssets(node.textContent, base));
        else {
          const file = lookup(node.getAttribute("href"), base);
          if (file && file.encoding !== "base64") css.push(cssAssets(file.content, parent(file.name)));
        }
      }
      const tags = new Set("a abbr address article aside b blockquote br button caption code col colgroup dd details div dl dt em fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr i img input label legend li main nav ol option p pre section select small span strong sub summary sup table tbody td textarea th thead tr ul".split(" "));
      const attrs = new Set("class id title alt width height type value placeholder name checked selected disabled multiple rows cols colspan rowspan open".split(" "));
      function copy(node) {
        if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent);
        if (node.nodeType !== Node.ELEMENT_NODE || !tags.has(node.localName)) return null;
        const el = document.createElement(node.localName);
        for (const attr of node.attributes) {
          if (attrs.has(attr.name)) el.setAttribute(attr.name, attr.value);
          if (attr.name === "style") el.style.cssText = cssAssets(attr.value, base);
          if (attr.name === "src" && node.localName === "img") {
            const file = lookup(attr.value, base);
            if (file) el.src = assetUrl(file);
          }
        }
        for (const child of node.childNodes) {
          const result = copy(child);
          if (result) el.append(result);
        }
        return el;
      }
      const body = document.createElement("body");
      body.className = doc.body.className;
      body.id = doc.body.id;
      body.style.cssText = cssAssets(doc.body.getAttribute("style") || "", base);
      for (const node of doc.body.childNodes) {
        const result = copy(node);
        if (result) body.append(result);
      }
      const defaults = new CSSStyleSheet();
      defaults.replaceSync(":host { display: block; color: black; background: white; }");
      const sheets = [defaults];
      for (const text of css) {
        try {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(text.replace(/:root\b/g, ":host"));
          sheets.push(sheet);
        } catch {}
      }
      shadow.adoptedStyleSheets = sheets;
      const html = document.createElement("html");
      html.className = doc.documentElement.className;
      html.append(body);
      shadow.append(html);
    }

    function refresh() {
      const state = getState();
      if (state.id !== lastProject) {
        lastProject = state.id;
        selectedEntry = "";
        resetTerminal();
      }
      if (!panel.hidden && tab === "preview") {
        clearTimeout(timer);
        timer = setTimeout(renderPreview, 350);
      }
    }

    function show(next) {
      tab = next;
      panel.hidden = false;
      previewView.hidden = next !== "preview";
      terminalView.hidden = next !== "terminal";
      problemsView.hidden = next !== "problems";
      for (const button of panel.querySelectorAll("[data-tools-tab]")) {
        button.setAttribute("aria-selected", String(button.dataset.toolsTab === next));
      }
      previewButton.setAttribute("aria-pressed", String(next === "preview"));
      terminalButton.setAttribute("aria-pressed", String(next === "terminal"));
      if (next === "preview") renderPreview();
      else if (next === "terminal") input.focus();
    }

    function close() {
      panel.hidden = true;
      panel.classList.remove("expanded");
      expanded = false;
      find("#tools-expand").setAttribute("aria-pressed", "false");
      previewButton.setAttribute("aria-pressed", "false");
      terminalButton.setAttribute("aria-pressed", "false");
      clearTimeout(timer);
      shadow.replaceChildren();
      shadow.adoptedStyleSheets = [];
    }

    find("#download-workspace").addEventListener("click", downloadZip);
    stopButton.addEventListener("click", stopProgram);
    inputToggle.addEventListener("click", () => {
      stdin.hidden = !stdin.hidden;
      inputToggle.setAttribute("aria-expanded", String(!stdin.hidden));
      if (!stdin.hidden) stdin.focus();
    });
    find("#run-file").addEventListener("click", () => runFile());
    problemsButton.addEventListener("click", () => show("problems"));
    previewButton.addEventListener("click", () => show("preview"));
    terminalButton.addEventListener("click", () => panel.hidden || tab !== "terminal" ? show("terminal") : close());
    panel.querySelectorAll("[data-tools-tab]").forEach((button) =>
      button.addEventListener("click", () => show(button.dataset.toolsTab)));
    find("#tools-close").addEventListener("click", close);
    find("#tools-expand").addEventListener("click", (event) => {
      expanded = !expanded;
      panel.classList.toggle("expanded", expanded);
      event.currentTarget.setAttribute("aria-pressed", String(expanded));
    });
    refreshButton.addEventListener("click", renderPreview);
    entry.addEventListener("change", () => { selectedEntry = entry.value; renderPreview(); });
    find("#code-editor").addEventListener("input", refresh);
    find("#terminal-form").addEventListener("submit", (event) => {
      event.preventDefault();
      const line = input.value.trim();
      write(prompt.textContent + " " + line, "command");
      if (line) { history.push(line); historyIndex = history.length; run(line); }
      input.value = "";
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        historyIndex = Math.max(0, Math.min(history.length, historyIndex + (event.key === "ArrowUp" ? -1 : 1)));
        input.value = history[historyIndex] || "";
        input.setSelectionRange(input.value.length, input.value.length);
      }
    });
    document.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.code === "Backquote") {
        event.preventDefault();
        event.stopPropagation();
        if (!panel.hidden && tab === "terminal") close();
        else show("terminal");
      }
    }, true);
    const grip = find("#tools-resize");
    grip.addEventListener("pointerdown", (event) => {
      if (expanded) return;
      event.preventDefault();
      grip.setPointerCapture(event.pointerId);
    });
    grip.addEventListener("pointermove", (event) => {
      if (!grip.hasPointerCapture(event.pointerId)) return;
      const column = panel.parentElement.getBoundingClientRect();
      const height = Math.max(130, Math.min(column.height - 95, panel.getBoundingClientRect().bottom - event.clientY));
      panel.style.setProperty("--tools-height", height + "px");
    });
    resetTerminal();
    lastProject = getState().id;
    return { refresh, show, close, setProblems, runFile, navigateProblem, downloadZip, clearTerminal };
  }

  window.HackToolsPanel = { init };
})();
