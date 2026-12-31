(() => {
  "use strict";

  const STORAGE_KEY = "hack-code.project.v1";
  const DRAFT_PREFIX = "hack-code.draft.v1.";
  let draftTabId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    draftTabId = sessionStorage.getItem("hack-code.draft-tab") || draftTabId;
    sessionStorage.setItem("hack-code.draft-tab", draftTabId);
  } catch {}
  const draftKey = (projectId) => `${DRAFT_PREFIX}${projectId}.${draftTabId}`;
  const DEFAULT_PROJECT = {
    name: "my-first-project",
    folders: [],
    files: [
      {
        name: "main.js",
        content: `// Your first little program
const idea = "something cool";

function build(thing) {
  return \`Made with Hack Code: \${thing} ✨\`;
}

console.log(build(idea));
`
      },
      {
        name: "README.md",
        content: `# My first project

Made with Hack Code, a tiny editor by Hack Club.

## Try this

Change the idea in \`main.js\`, then save with Ctrl+S.
Your project is saved on this device. Export a backup to move it.
`
      }
    ]
  };

  function cloneDefaultProject() {
    return {
      name: DEFAULT_PROJECT.name,
      folders: [],
      files: DEFAULT_PROJECT.files.map((file) => ({ name: file.name, content: file.content }))
    };
  }

  const $ = (selector) => document.querySelector(selector);
  const editor = $("#code-editor");
  const syntaxLayer = $("#syntax-layer");
  const syntaxCode = $("#syntax-code");
  const fileList = $("#file-list");
  const lineNumbers = $("#line-numbers");
  const nestDialog = $("#nest-sync-dialog");
  const workbench = $(".workbench");
  const toast = $("#toast");
  let project = loadProject();
  const collapsedFolders = new Set();
  let activeFolder = "";
  let activeName = null;
  let dirty = false;
  let toastTimer;
  let trackingTimer = 0;
  let autosaveTimer = 0;
  let backendSaveTimer = 0;
  let backendRetryTimer = 0;
  let backendRetryDelay = 2000;
  let cloudSaveFailed = false;
  let backendSaveChain = Promise.resolve();
  const projectRevisions = new Map();
  const conflictedProjects = new Set();
  let sessionUser = null;
  let backendInfo = null;
  let backendMode = false;
  let activeProjectId = null;
  let hackatimeConnected = false;
  let lastHeartbeat = 0;
  let pendingHeartbeat = null;
  let heartbeatInFlight = false;
  let heartbeatFailureShown = false;
  let highlightVersion = 0;
  let highlightTimer = 0;

  function loadProject() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (!saved) return cloneDefaultProject();
      const value = JSON.parse(saved);
      if (!value || typeof value.name !== "string" || !Array.isArray(value.files)) {
        throw new Error("The saved project has an invalid format.");
      }
      const files = value.files
        .filter((file) => file && typeof file.name === "string" && typeof file.content === "string")
        .map((file) => ({ ...file, name: safeRelativePath(file.name) }))
        .filter((file) => file.name);
      return { name: safeProjectName(value.name), files, folders: normalizeProjectFolders(value.folders, files) };
    } catch (error) {
      console.error("Could not load the saved project:", error);
      return cloneDefaultProject();
    }
  }

  function safeProjectName(name) {
    return String(name).trim().replace(/[\\/:*?"<>|]/g, "-").slice(0, 48) || "my-project";
  }

  function safeRelativePath(value) {
    const name = String(value).trim().replace(/\\/g, "/");
    const segments = name.split("/");
    if (!name || name.length > 200 || name.startsWith("/") || segments.some((segment) =>
      !segment || segment === "." || segment === ".." || /[\u0000-\u001f:*?"<>|]/.test(segment)
    )) return null;
    return segments.join("/");
  }

  function normalizeProjectFolders(value, files = []) {
    const folders = new Map();
    const addPath = (path) => {
      const clean = safeRelativePath(path);
      if (!clean) return;
      const segments = clean.split("/");
      for (let index = 1; index <= segments.length; index += 1) {
        const folder = segments.slice(0, index).join("/");
        const key = folder.toLowerCase();
        if (!files.some((file) => file.name.toLowerCase() === key) && !folders.has(key)) folders.set(key, folder);
      }
    };
    if (Array.isArray(value)) value.forEach(addPath);
    files.forEach((file) => {
      const segments = file.name.split("/");
      for (let index = 1; index < segments.length; index += 1) addPath(segments.slice(0, index).join("/"));
    });
    return Array.from(folders.values()).sort((a, b) => a.localeCompare(b));
  }

  function hasPathConflict(files) {
    const names = new Set(files.map((file) => file.name.toLowerCase()));
    return files.some((file) => {
      const segments = file.name.toLowerCase().split("/");
      return segments.slice(1).some((_, index) => names.has(segments.slice(0, index + 1).join("/")));
    });
  }

  function hasProjectPathConflict(files, folders) {
    if (hasPathConflict(files)) return true;
    const fileNames = new Set(files.map((file) => file.name.toLowerCase()));
    return folders.some((folder) => {
      const key = folder.toLowerCase();
      return fileNames.has(key) || Array.from(fileNames).some((name) => key.startsWith(`${name}/`));
    });
  }

  function saveProject() {
    let savedLocally = false;
    const canSync = backendMode && Boolean(activeProjectId);
    try {
      if (canSync) {
        localStorage.setItem(draftKey(activeProjectId), JSON.stringify({
          revision: projectRevisions.get(activeProjectId) || 0, snapshot: projectPayload()
        }));
      } else localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
      savedLocally = true;
    } catch (error) {
      console.warn("Could not save the project locally:", error);
    }
    if (savedLocally || canSync) {
      if (savedLocally) {
        dirty = false;
        $("#unsaved-dot").classList.remove("visible");
      }
      $("#status-project").textContent = project.name;
      $("#save-state-label").textContent = canSync
        ? (conflictedProjects.has(activeProjectId) ? "Sync paused · newer version" : "Syncing to your account…")
        : "Saved on this device";
      if (canSync) queueBackendSave();
      return true;
    }
    dirty = true;
    $("#save-state-label").textContent = "Not saved";
    showToast("Couldn't save on this device. Export a project backup instead.");
    return false;
  }

  async function apiRequest(url, options = {}) {
    const response = await fetch(url, { credentials: "same-origin", ...options });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(result.error || `Request failed (${response.status}).`);
      error.status = response.status;
      throw error;
    }
    return result;
  }

  function projectPayload() {
    return JSON.stringify({
      name: project.name,
      folders: project.folders,
      files: project.files.map(({ name, content, encoding }) => ({ name, content, encoding }))
    });
  }

  async function persistBackendSnapshot(projectId, snapshot) {
    if (conflictedProjects.has(projectId)) throw new Error("Resolve the project sync conflict first.");
    let result;
    try {
      result = await apiRequest(`/api/projects/${projectId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...JSON.parse(snapshot), revision: projectRevisions.get(projectId) || 0 })
      });
    } catch (error) {
      if (error.status === 409) {
        markProjectConflict(projectId);
      }
      throw error;
    }
    projectRevisions.set(projectId, result.project.revision);
    if (activeProjectId === projectId) {
      cloudSaveFailed = false;
      backendRetryDelay = 2000;
    }
    try {
      const key = draftKey(projectId);
      const draft = JSON.parse(localStorage.getItem(key) || "null");
      if (draft && draft.snapshot === snapshot) localStorage.removeItem(key);
      else if (draft) localStorage.setItem(key, JSON.stringify({ ...draft, revision: result.project.revision }));
    } catch {}
    if (activeProjectId === projectId && projectPayload() === snapshot) {
      dirty = false;
      $("#unsaved-dot").classList.remove("visible");
      $("#save-state-label").textContent = "Synced to your account";
    }
  }

  function markProjectConflict(projectId) {
    conflictedProjects.add(projectId);
    if (activeProjectId !== projectId) return;
    $("#save-state-label").textContent = "Sync paused · newer version";
    $("#resolve-sync").hidden = false;
    const dialog = $("#sync-conflict-dialog");
    if (!dialog.open) dialog.showModal();
  }

  function queueBackendSave() {
    if (!backendMode || !activeProjectId || conflictedProjects.has(activeProjectId)) return;
    clearTimeout(backendSaveTimer);
    clearTimeout(backendRetryTimer);
    const projectId = activeProjectId;
    const snapshot = projectPayload();
    backendSaveTimer = setTimeout(() => {
      backendSaveChain = backendSaveChain.catch(() => {}).then(() => persistBackendSnapshot(projectId, snapshot))
        .catch((error) => {
          if (conflictedProjects.has(projectId) || activeProjectId !== projectId) return;
          cloudSaveFailed = true;
          $("#save-state-label").textContent = "Cloud sync failed";
          showToast(`Cloud save failed: ${error.message}`);
          if (!error.status || error.status === 429 || error.status >= 500) {
            backendRetryTimer = setTimeout(queueBackendSave, backendRetryDelay);
            backendRetryDelay = Math.min(30000, backendRetryDelay * 2);
          }
        });
    }, 650);
  }

  async function flushBackendSave() {
    clearTimeout(backendSaveTimer);
    clearTimeout(backendRetryTimer);
    if (conflictedProjects.has(activeProjectId)) throw new Error("Resolve the project sync conflict first.");
    if (backendMode && activeProjectId) {
      const projectId = activeProjectId;
      const snapshot = projectPayload();
      backendSaveChain = backendSaveChain.catch(() => {}).then(() => persistBackendSnapshot(projectId, snapshot));
    }
    await backendSaveChain;
  }

  const LANGUAGE_TYPES = {
    js: ["JS", "JavaScript", "javascript", "js"], cjs: ["JS", "JavaScript", "javascript", "js"],
    mjs: ["JS", "JavaScript", "javascript", "js"], jsx: ["JSX", "JavaScript JSX", "react", "js"],
    ts: ["TS", "TypeScript", "typescript", "ts"], cts: ["TS", "TypeScript", "typescript", "ts"],
    mts: ["TS", "TypeScript", "typescript", "ts"], tsx: ["TSX", "TypeScript JSX", "react", "ts"],
    html: ["HTML", "HTML", "html5", "html"], htm: ["HTML", "HTML", "html5", "html"],
    css: ["CSS", "CSS", "css3", "css"], scss: ["SCSS", "SCSS", "css3", "css"],
    sass: ["SASS", "Sass", "css3", "css"], less: ["LESS", "Less", "css3", "css"],
    json: ["{}", "JSON", "json", "json"], jsonc: ["{}", "JSON with Comments", "json", "json"],
    md: ["M", "Markdown", "markdown", "md"], mdx: ["MDX", "MDX", "markdown", "md"],
    py: ["PY", "Python", "python", "python"], pyw: ["PY", "Python", "python", "python"],
    ipynb: ["PY", "Jupyter Notebook", "python", "python"], txt: ["TXT", "Plain Text", "text", ""],
    svg: ["SVG", "SVG Image", "image", "html"], java: ["JAVA", "Java", "java", "java"],
    c: ["C", "C", "c", "c"], h: ["C", "C Header", "c", "c"],
    cc: ["C++", "C++", "cplusplus", "cpp"], cpp: ["C++", "C++", "cplusplus", "cpp"],
    cxx: ["C++", "C++", "cplusplus", "cpp"], hpp: ["C++", "C++ Header", "cplusplus", "cpp"],
    cs: ["C#", "C#", "csharp", "cs"], go: ["GO", "Go", "go", "go"], rs: ["RS", "Rust", "rust", "rust"],
    php: ["PHP", "PHP", "php", "php"], rb: ["RB", "Ruby", "ruby", "ruby"],
    kt: ["KT", "Kotlin", "kotlin", "kotlin"], kts: ["KT", "Kotlin Script", "kotlin", "kotlin"],
    swift: ["SW", "Swift", "swift", "swift"], dart: ["DART", "Dart", "dart", "dart"],
    vue: ["VUE", "Vue", "vuejs", "html"], svelte: ["SV", "Svelte", "svelte", "html"],
    sh: ["SH", "Shell Script", "bash", "bash"], bash: ["SH", "Bash", "bash", "bash"],
    zsh: ["SH", "Zsh", "bash", "bash"], sql: ["SQL", "SQL", "sql", "sql"],
    yaml: ["YML", "YAML", "yaml", "yaml"], yml: ["YML", "YAML", "yaml", "yaml"],
    xml: ["XML", "XML", "xml", "html"], dockerfile: ["DOCKER", "Dockerfile", "docker", "docker"],
    dockerignore: ["DOCKER", "Docker Ignore", "docker", "docker"], gitignore: ["GIT", "Git Ignore", "git", "git"],
    env: ["ENV", "Environment", "file", ""], toml: ["TOML", "TOML", "text", ""]
  };

  function languageInfo(name) {
    const fileName = name.split("/").pop().toLowerCase();
    if (fileName === "dockerfile") return ["DOCKER", "Dockerfile", "docker", "docker"];
    if (fileName === ".gitignore") return ["GIT", "Git Ignore", "git", "git"];
    if (fileName === "tailwind.config.js") return ["TW", "JavaScript", "tailwindcss", "javascript"];
    const extension = fileName.includes(".") ? fileName.split(".").pop() : fileName;
    const entry = window.HackLanguages?.find((item) => item.extensions.some((suffix) =>
      fileName === suffix || fileName.endsWith("." + suffix)));
    if (entry) return [extension.toUpperCase(), entry.name, entry.icon, entry.grammar];
    return LANGUAGE_TYPES[extension] || [extension.slice(0, 3).toUpperCase() || "FILE", "Plain Text", "file", ""];
  }

  function iconFor(name) {
    const [label, , icon, style] = languageInfo(name);
    return [label, style, `/assets/languages/${icon}.svg`];
  }

  function languageFor(name) {
    return languageInfo(name)[1];
  }

  function renderFiles() {
    fileList.replaceChildren();
    project.folders = normalizeProjectFolders(project.folders, project.files);
    const root = { path: "", folders: new Map(), files: [] };
    const ensureFolder = (path) => {
      let node = root;
      let currentPath = "";
      for (const segment of path.split("/")) {
        currentPath = currentPath ? `${currentPath}/${segment}` : segment;
        const key = segment.toLowerCase();
        if (!node.folders.has(key)) node.folders.set(key, { name: segment, path: currentPath, folders: new Map(), files: [] });
        node = node.folders.get(key);
      }
      return node;
    };

    project.folders.forEach(ensureFolder);
    project.files.forEach((file) => {
      const segments = file.name.split("/");
      const parent = segments.length > 1 ? ensureFolder(segments.slice(0, -1).join("/")) : root;
      parent.files.push(file);
    });

    const makeFolderIcon = () => {
      const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.setAttribute("viewBox", "0 0 24 24");
      icon.setAttribute("aria-hidden", "true");
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", "m3 6 7 0 2 2h9v10H3z");
      icon.append(path);
      return icon;
    };

    const renderFile = (file, depth) => {
      const button = document.createElement("button");
      const [, style, iconPath] = iconFor(file.name);
      button.type = "button";
      button.className = `file-item${file.name === activeName ? " active" : ""}`;
      button.setAttribute("role", "listitem");
      button.setAttribute("aria-current", file.name === activeName ? "page" : "false");
      button.setAttribute("aria-label", file.name);
      button.style.paddingLeft = `${19 + depth * 14}px`;
      const icon = document.createElement("img");
      icon.className = `file-type-icon language-icon ${style}`;
      icon.src = iconPath;
      icon.alt = "";
      icon.title = languageFor(file.name);
      icon.setAttribute("aria-hidden", "true");
      const name = document.createElement("span");
      name.textContent = file.name.split("/").pop();
      button.append(icon, name);
      button.addEventListener("click", () => selectFile(file.name));
      fileList.append(button);
    };

    const renderFolder = (node, depth) => {
      const collapsed = collapsedFolders.has(node.path);
      const row = document.createElement("div");
      row.className = "folder-row";
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = `folder-item${activeFolder === node.path ? " selected" : ""}`;
      toggle.style.paddingLeft = `${7 + depth * 14}px`;
      toggle.setAttribute("role", "listitem");
      toggle.setAttribute("aria-expanded", String(!collapsed));
      toggle.setAttribute("aria-label", `${node.path} folder`);
      const chevron = document.createElement("span");
      chevron.className = `folder-chevron${collapsed ? " collapsed" : ""}`;
      chevron.setAttribute("aria-hidden", "true");
      chevron.textContent = "›";
      const icon = makeFolderIcon();
      icon.classList.add("folder-symbol");
      const label = document.createElement("span");
      label.className = "folder-label";
      label.textContent = node.name;
      toggle.append(chevron, icon, label);
      toggle.addEventListener("click", () => {
        activeFolder = node.path;
        if (collapsedFolders.has(node.path)) collapsedFolders.delete(node.path);
        else collapsedFolders.add(node.path);
        renderFiles();
      });

      const rename = document.createElement("button");
      rename.type = "button";
      rename.className = "folder-action";
      rename.setAttribute("aria-label", `Rename ${node.path}`);
      rename.title = "Rename folder";
      rename.textContent = "✎";
      rename.addEventListener("click", (event) => {
        event.stopPropagation();
        renameFolder(node.path);
      });
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "folder-action danger-button";
      remove.setAttribute("aria-label", `Delete ${node.path}`);
      remove.title = "Delete folder and its contents";
      remove.textContent = "×";
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        deleteFolder(node.path);
      });
      const publish = document.createElement("button");
      publish.type = "button";
      publish.className = "folder-action";
      publish.title = "Publish folder to GitHub";
      publish.setAttribute("aria-label", `Publish ${node.path}`);
      publish.textContent = "↑";
      publish.addEventListener("click", () => openPublish(`folder:${node.path}`));
      row.append(toggle, publish, rename, remove);
      fileList.append(row);

      if (collapsed) return;
      Array.from(node.folders.values())
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
        .forEach((folder) => renderFolder(folder, depth + 1));
      node.files
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
        .forEach((file) => renderFile(file, depth + 1));
    };

    Array.from(root.folders.values())
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
      .forEach((folder) => renderFolder(folder, 0));
    root.files
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
      .forEach((file) => renderFile(file, 0));
    updateProjectLabels();
  }

  function updateProjectLabels() {
    $("#project-name").textContent = project.name;
    $("#folder-label").textContent = project.name.toUpperCase();
    $("#breadcrumb-project").textContent = project.name;
    $("#status-project").textContent = project.name;
  }

  function selectFile(name) {
    const next = project.files.find((file) => file.name === name);
    if (!next) return;
    if (activeName && dirty) {
      commitEditor();
    }
    activeFolder = name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "";
    let parent = activeFolder;
    while (parent) {
      collapsedFolders.delete(parent);
      parent = parent.includes("/") ? parent.slice(0, parent.lastIndexOf("/")) : "";
    }
    activeName = name;
    editor.value = next.encoding === "base64" ? "" : next.content;
    editor.hidden = next.encoding === "base64";
    $("#editor-wrap").classList.toggle("binary-mode", editor.hidden);
    $("#binary-state").hidden = next.encoding !== "base64";
    const preview = $("#binary-preview");
    preview.hidden = true;
    preview.removeAttribute("src");
    if (next.encoding === "base64") {
      const extension = name.split(".").pop().toLowerCase();
      const mime = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif" }[extension];
      if (mime) {
        preview.src = `data:${mime};base64,${next.content}`;
        preview.hidden = false;
      }
      $("#binary-description").textContent = "Binary file · Download or publish it with your project.";
    }
    $("#editor-wrap").classList.remove("welcome-mode");
    $("#tabs-bar").hidden = false;
    $("#breadcrumb").hidden = false;
    $("#empty-state").hidden = true;
    $("#active-tab").hidden = false;
    const [, style, iconPath] = iconFor(name);
    $("#tab-icon").src = iconPath;
    $("#tab-icon").className = `file-type-icon language-icon ${style}`;
    $("#tab-name").textContent = name;
    $("#breadcrumb-file").textContent = name;
    $("#language-label").textContent = languageFor(name);
    $("#unsaved-dot").classList.remove("visible");
    dirty = false;
    renderFiles();
    updateLines();
    updateCursor();
    $("#sidebar").classList.remove("open");
    $("#menu-button").setAttribute("aria-expanded", "false");
    if (!editor.hidden) editor.focus();
  }

  function updateHighlight() {
    const version = ++highlightVersion;
    clearTimeout(highlightTimer);
    const grammarName = activeName ? languageInfo(activeName)[3] : "";
    const grammar = window.Prism?.languages[grammarName];
    syntaxLayer.hidden = editor.hidden;
    if (editor.hidden) return;
    if (grammarName.startsWith("tm:")) {
      const source = editor.value;
      syntaxCode.textContent = source + "\n";
      if (source.length < 100000) {
        highlightTimer = setTimeout(async () => {
          try {
            const { tokenize } = await import("/syntax/engine.js");
            const lines = await tokenize(source, Number(grammarName.slice(3)));
            if (version !== highlightVersion) return;
            const fragment = document.createDocumentFragment();
            lines.forEach((line, index) => {
              if (index) fragment.append("\n");
              line.forEach((token) => {
                const span = document.createElement("span");
                if (/^#[0-9a-f]{6}$/i.test(token.color || "")) span.className = "tm-" + token.color.slice(1).toLowerCase();
                span.textContent = token.content;
                fragment.append(span);
              });
            });
            fragment.append("\n");
            syntaxCode.replaceChildren(fragment);
            syntaxLayer.scrollTop = editor.scrollTop;
            syntaxLayer.scrollLeft = editor.scrollLeft;
          } catch (error) {
            console.warn("Language highlighting unavailable:", error);
            // Keep the plain-text editor available if a grammar cannot load.
          }
        }, 120);
      }
      syntaxLayer.scrollTop = editor.scrollTop;
      syntaxLayer.scrollLeft = editor.scrollLeft;
      return;
    }
    if (grammar && editor.value.length < 100000) {
      try {
        syntaxCode.innerHTML = window.Prism.highlight(editor.value, grammar, grammarName) + "\n";
      } catch {
        syntaxCode.textContent = editor.value + "\n";
      }
    } else {
      syntaxCode.textContent = editor.value + "\n";
    }
    syntaxLayer.scrollTop = editor.scrollTop;
    syntaxLayer.scrollLeft = editor.scrollLeft;
  }

  function updateLines() {
    const count = Math.max(1, editor.value.split("\n").length);
    lineNumbers.textContent = Array.from({ length: count }, (_, i) => i + 1).join("\n");
    lineNumbers.scrollTop = editor.scrollTop;
    updateHighlight();
  }

  function updateCursor() {
    const before = editor.value.slice(0, editor.selectionStart);
    const lines = before.split("\n");
    $("#cursor-position").textContent = `Ln ${lines.length}, Col ${lines[lines.length - 1].length + 1}`;
  }

  function commitEditor() {
    if (!activeName) return;
    const file = project.files.find((item) => item.name === activeName);
    if (file && file.encoding !== "base64") file.content = editor.value;
    if (dirty) saveProject();
  }

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add("visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("visible"), 3000);
  }

  function addFile(name, content = "") {
    const raw = String(name).trim().replace(/\\/g, "/");
    const withFolder = raw.includes("/") || !activeFolder ? raw : `${activeFolder}/${raw}`;
    const clean = safeRelativePath(withFolder);
    if (!clean) {
      showToast("Choose a valid relative file path.");
      return;
    }
    const key = clean.toLowerCase();
    if (project.files.some((file) => file.name.toLowerCase() === key)) {
      showToast("A file with that name already exists.");
      return;
    }
    if (project.folders.some((folder) => folder.toLowerCase() === clean.toLowerCase())) {
      showToast("A folder already exists at that path.");
      return;
    }
    if (project.files.some((file) => file.name.toLowerCase().startsWith(`${key}/`) || key.startsWith(`${file.name.toLowerCase()}/`))) {
      showToast("A file path cannot also be a folder.");
      return;
    }
    if (project.folders.some((folder) => folder.toLowerCase() === key)) {
      showToast("A folder already exists at that path.");
      return;
    }
    project.files.push({ name: clean, content });
    project.folders = normalizeProjectFolders(project.folders, project.files);
    saveProject();
    selectFile(clean);
    showToast(`${clean} added to your project.`);
  }

  function addFolder(name) {
    const raw = String(name).trim().replace(/\\/g, "/");
    const withFolder = raw.includes("/") || !activeFolder ? raw : `${activeFolder}/${raw}`;
    const clean = safeRelativePath(withFolder);
    if (!clean) {
      showToast("Choose a valid relative folder path.");
      return;
    }
    const key = clean.toLowerCase();
    if (project.files.some((file) => file.name.toLowerCase() === key || key.startsWith(`${file.name.toLowerCase()}/`))) {
      showToast("A file already uses part of that folder path.");
      return;
    }
    if (project.folders.some((folder) => folder.toLowerCase() === key)) {
      showToast("That folder already exists.");
      return;
    }
    project.folders = normalizeProjectFolders([...project.folders, clean], project.files);
    activeFolder = clean;
    saveProject();
    renderFiles();
    showToast(`${clean} folder added.`);
  }

  function renameFolder(folderPath) {
    const parent = folderPath.includes("/") ? folderPath.slice(0, folderPath.lastIndexOf("/")) : "";
    const currentName = folderPath.slice(folderPath.lastIndexOf("/") + 1);
    const entered = prompt("Rename folder:", currentName);
    if (entered === null) return;
    const raw = entered.trim().replace(/\\/g, "/");
    const target = safeRelativePath(raw.includes("/") || !parent ? raw : `${parent}/${raw}`);
    if (!target) {
      showToast("Choose a valid relative folder path.");
      return;
    }
    if (target === folderPath) return;
    if (target.startsWith(`${folderPath}/`)) {
      showToast("A folder cannot be moved inside itself.");
      return;
    }
    commitEditor();
    const oldPrefix = `${folderPath}/`;
    const newPrefix = `${target}/`;
    const remainingFolders = project.folders.filter((folder) => folder !== folderPath && !folder.startsWith(oldPrefix));
    if (remainingFolders.some((folder) => folder.toLowerCase() === target.toLowerCase())) {
      showToast("A folder already exists at that path.");
      return;
    }
    const changedFiles = project.files.map((file) => ({
      ...file,
      name: file.name.startsWith(oldPrefix) ? `${newPrefix}${file.name.slice(oldPrefix.length)}` : file.name
    }));
    const changedFolders = normalizeProjectFolders([
      ...remainingFolders,
      target,
      ...project.folders.filter((folder) => folder.startsWith(oldPrefix))
        .map((folder) => `${newPrefix}${folder.slice(oldPrefix.length)}`)
    ], changedFiles);
    const uniqueNames = new Set(changedFiles.map((file) => file.name.toLowerCase()));
    if (uniqueNames.size !== changedFiles.length || hasProjectPathConflict(changedFiles, changedFolders)) {
      showToast("That folder path conflicts with an existing file or folder.");
      return;
    }
    const priorActiveName = activeName;
    project.files = changedFiles;
    project.folders = changedFolders;
    for (const folder of Array.from(collapsedFolders)) {
      if (folder === folderPath || folder.startsWith(oldPrefix)) {
        collapsedFolders.delete(folder);
        collapsedFolders.add(folder === folderPath ? target : `${newPrefix}${folder.slice(oldPrefix.length)}`);
      }
    }
    if (priorActiveName && priorActiveName.startsWith(oldPrefix)) activeName = `${newPrefix}${priorActiveName.slice(oldPrefix.length)}`;
    if (activeFolder === folderPath) {
      activeFolder = target;
    } else if (activeFolder.startsWith(oldPrefix)) {
      activeFolder = `${newPrefix}${activeFolder.slice(oldPrefix.length)}`;
    }
    saveProject();
    renderFiles();
    if (activeName && activeName !== priorActiveName) selectFile(activeName);
    showToast(`Folder renamed to ${target}.`);
  }

  function deleteFolder(folderPath) {
    if (!confirm(`Delete the “${folderPath}” folder and all of its files?`)) return;
    commitEditor();
    const prefix = `${folderPath}/`;
    const removedActiveFile = activeName && activeName.startsWith(prefix);
    project.files = project.files.filter((file) => !file.name.startsWith(prefix));
    project.folders = project.folders.filter((folder) => folder !== folderPath && !folder.startsWith(prefix));
    for (const folder of collapsedFolders) {
      if (folder === folderPath || folder.startsWith(prefix)) collapsedFolders.delete(folder);
    }
    activeFolder = folderPath.includes("/") ? folderPath.slice(0, folderPath.lastIndexOf("/")) : "";
    if (removedActiveFile) {
      activeName = null;
      showWelcome();
    }
    saveProject();
    renderFiles();
    showToast(`${folderPath} folder deleted.`);
  }

  function download(name, text, type = "text/plain;charset=utf-8") {
    const link = document.createElement("a");
    const url = URL.createObjectURL(new Blob([text], { type }));
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function downloadProjectFile(file) {
    if (file.encoding !== "base64") return download(file.name.split("/").pop(), file.content);
    const bytes = Uint8Array.from(atob(file.content), (character) => character.charCodeAt(0));
    download(file.name.split("/").pop(), bytes, "application/octet-stream");
  }

  const publishDialog = $("#publish-dialog");
  const publishScope = $("#publish-scope");

  function filesForScope(scope) {
    if (scope === "project") return project.files;
    if (scope === "file") return project.files.filter((file) => file.name === activeName);
    if (scope.startsWith("folder:")) {
      const folder = scope.slice(7);
      return project.files.filter((file) => file.name.startsWith(folder + "/"));
    }
    return [];
  }

  function updatePublishSummary() {
    const count = filesForScope(publishScope.value).length;
    $("#publish-summary").textContent = `${count} file${count === 1 ? "" : "s"} selected. Paths are kept relative to the project. Existing files at those paths will be updated. Other repository files are kept.`;
    $("#publish-submit").disabled = !count;
  }

  function openPublish(scope = "project") {
    commitEditor();
    publishScope.replaceChildren();
    const addOption = (value, text) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = text;
      publishScope.append(option);
    };
    addOption("project", `Entire project · ${project.name}`);
    if (activeName) addOption("file", `Current file · ${activeName}`);
    project.folders.forEach((folder) => addOption(`folder:${folder}`, `Folder · ${folder}`));
    publishScope.value = Array.from(publishScope.options).some((option) => option.value === scope) ? scope : "project";
    updatePublishSummary();
    publishDialog.showModal();
  }

  $("#publish-button").addEventListener("click", () => openPublish());
  $("#publish-file-button").addEventListener("click", () => openPublish("file"));
  $("#publish-close").addEventListener("click", () => publishDialog.close());
  publishDialog.addEventListener("close", () => { $("#publish-token").value = ""; });
  publishScope.addEventListener("change", updatePublishSummary);
  $("#publish-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = $("#publish-submit");
    const files = filesForScope(publishScope.value).map(({ name, content, encoding }) => ({ name, content, encoding }));
    submit.disabled = true;
    submit.textContent = "Publishing…";
    try {
      const result = await apiRequest("/api/publish/github", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repository: $("#publish-repository").value.trim(),
          branch: $("#publish-branch").value.trim(),
          prefix: $("#publish-prefix").value.trim().replace(/^\/+|\/+$/g, ""),
          message: $("#publish-message").value.trim(),
          token: $("#publish-token").value.trim(), files
        })
      });
      publishDialog.close();
      showToast(result.unchanged ? "GitHub already has these files." : `Published to GitHub on ${result.branch}.`);
    } catch (error) {
      $("#publish-summary").textContent = error.message;
    } finally {
      submit.textContent = "Publish commit";
      submit.disabled = false;
    }
  });

  function exportProject() {
    commitEditor();
    download(`${project.name}.hackcode.json`, JSON.stringify({
      format: "hack-code-project",
      version: 1,
      name: project.name,
      folders: project.folders,
      files: project.files
    }, null, 2), "application/json;charset=utf-8");
    showToast("Project backup downloaded.");
  }

  function importProjectFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result));
        if (!data || !Array.isArray(data.files)) throw new Error("This is not a Hack Code project backup.");
        const files = data.files.map((item) => {
          if (!item || typeof item.name !== "string" || typeof item.content !== "string") {
            throw new Error("The project backup contains an invalid file.");
          }
          const name = safeRelativePath(item.name);
          if (!name) throw new Error("The project backup contains an unsafe file path.");
          if (item.encoding !== undefined && item.encoding !== "base64") throw new Error("Unsupported file encoding.");
          if (item.encoding === "base64") atob(item.content);
          return { ...item, name };
        });
        if (files.length === 0) throw new Error("The project backup has no readable files.");
        if (new Set(files.map((item) => item.name.toLowerCase())).size !== files.length) {
          throw new Error("The project backup contains duplicate file paths.");
        }
        const folders = normalizeProjectFolders(data.folders, files);
        if (hasProjectPathConflict(files, folders)) throw new Error("The project backup has incompatible file and folder paths.");
        commitEditor();
        project = {
          name: safeProjectName(data.name || "imported-project"),
          files,
          folders
        };
        activeFolder = "";
        activeName = null;
        saveProject();
        renderFiles();
        selectFile(files[0].name);
        showToast("Project backup opened.");
      } catch (error) {
        showToast(error.message || "Couldn't read that project backup.");
      }
    };
    reader.onerror = () => showToast("Couldn't read that project backup.");
    reader.readAsText(file);
  }

  async function readBrowserFile(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const name = file.webkitRelativePath || file.name;
    try {
      if (bytes.includes(0)) throw new Error("Binary file");
      return { name, content: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) };
    } catch {
      let binary = "";
      for (let index = 0; index < bytes.length; index += 8192) {
        binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
      }
      return { name, content: btoa(binary), encoding: "base64" };
    }
  }

  async function readFiles(files) {
    try {
      const imported = await Promise.all(Array.from(files, readBrowserFile));
      const merged = new Map(project.files.map((file) => [file.name.toLowerCase(), file]));
      for (const item of imported) {
        const name = safeRelativePath(item.name);
        if (!name) throw new Error(`Couldn't use an unsafe file path from ${item.name}.`);
        const key = name.toLowerCase();
        merged.set(key, { name, content: item.content, encoding: item.encoding });
      }
      const nextFiles = Array.from(merged.values());
      const nextFolders = normalizeProjectFolders(project.folders, nextFiles);
      if (hasProjectPathConflict(nextFiles, nextFolders)) throw new Error("A file path cannot also be a folder.");
      commitEditor();
      project.files = nextFiles;
      project.folders = nextFolders;
      saveProject();
      renderFiles();
      if (activeName && project.files.some((file) => file.name === activeName)) selectFile(activeName);
      else if (imported.length) selectFile(safeRelativePath(imported[0].name));
      showToast(`${imported.length} file${imported.length === 1 ? "" : "s"} imported. Folder structure is preserved.`);
    } catch (error) {
      showToast(error.message || "Couldn't import those files.");
    }
  }

  function setTrackingStatus(connected) {
    hackatimeConnected = connected;
    if (!connected) {
      clearTimeout(trackingTimer);
      pendingHeartbeat = null;
    }
    $("#hackatime-label").textContent = connected ? "Hackatime connected" : "Connect Hackatime";
    $("#hackatime-dot").classList.toggle("connected", connected);
    $("#hackatime-button").title = connected ? "Hackatime is connected" : "Connect your Hackatime account";
  }

  function showWelcome() {
    activeName = null;
    editor.hidden = true;
    syntaxLayer.hidden = true;
    $("#binary-state").hidden = true;
    $("#editor-wrap").classList.remove("binary-mode");
    $("#editor-wrap").classList.add("welcome-mode");
    $("#tabs-bar").hidden = true;
    $("#breadcrumb").hidden = true;
    $("#active-tab").hidden = true;
    $("#empty-state").hidden = false;
    $("#language-label").textContent = "Plain Text";
    lineNumbers.textContent = "";
    $("#cursor-position").textContent = "Ln 1, Col 1";
  }

  function openServerProject(serverProject) {
    clearTimeout(backendSaveTimer);
    clearTimeout(backendRetryTimer);
    cloudSaveFailed = false;
    backendRetryDelay = 2000;
    activeProjectId = serverProject.id;
    projectRevisions.set(serverProject.id, serverProject.revision || 0);
    conflictedProjects.delete(serverProject.id);
    project = {
      name: safeProjectName(serverProject.name),
      files: serverProject.files.map((file) => ({ id: file.id, name: file.name, content: file.content, encoding: file.encoding })),
      folders: normalizeProjectFolders(serverProject.folders, serverProject.files)
    };
    activeFolder = "";
    showWelcome();
    renderFiles();
    dirty = false;
    $("#resolve-sync").hidden = true;
    $("#save-state-label").textContent = "Synced to your account";
    try {
      const draft = JSON.parse(localStorage.getItem(draftKey(serverProject.id)) || "null");
      if (draft && typeof draft.snapshot === "string") {
        const restored = JSON.parse(draft.snapshot);
        if (typeof restored.name === "string" && Array.isArray(restored.files) && Array.isArray(restored.folders)) {
          project = restored;
          renderFiles();
          if (draft.revision !== (serverProject.revision || 0)) markProjectConflict(serverProject.id);
          else saveProject();
        }
      }
    } catch (error) { console.warn("Could not restore the local draft:", error); }
  }

  function updateAccountButton() {
    const button = $("#account-button");
    if (sessionUser) {
      button.textContent = `${sessionUser.name} · Sign out`;
      button.title = "Sign out of Hack Club";
      return;
    }
    button.textContent = backendInfo && backendInfo.authConfigured ? "Sign in with Hack Club" : "Hack Club sign-in setup";
    button.title = backendInfo && backendInfo.authConfigured
      ? "Sign in to sync projects across devices"
      : "Set HACKCLUB_CLIENT_ID and HACKCLUB_CLIENT_SECRET in .env";
  }

  async function initializeBackend() {
    try {
      backendInfo = await apiRequest("/api/me");
      sessionUser = backendInfo.user;
      updateAccountButton();
      if (!sessionUser) {
        location.replace("/");
        return;
      } else {
        document.body.classList.remove("awaiting-account");
        backendMode = true;
        const { projects } = await apiRequest("/api/projects");
        if (projects.length) {
          const { project: firstProject } = await apiRequest(`/api/projects/${projects[0].id}`);
          openServerProject(firstProject);
        } else {
          const { project: newProject } = await apiRequest("/api/projects", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: projectPayload()
          });
          openServerProject(newProject);
        }
        setTrackingStatus(backendInfo.hackatimeConnected);
      }
      if (backendInfo.notice) showToast(backendInfo.notice);
    } catch (error) {
      if (!sessionUser) {
        location.replace("/");
        return;
      }
      backendMode = false;
      sessionUser = null;
      activeProjectId = null;
      updateAccountButton();
      setTrackingStatus(false);
      console.warn("Could not initialize Hack Code account services:", error);
    }
  }

  async function handleAccountButton() {
    if (!sessionUser) {
      if (!backendInfo || !backendInfo.authConfigured) {
        showToast("Add Hack Club OAuth credentials to .env; see README for setup.");
        return;
      }
      location.assign("/auth/hackclub");
      return;
    }
    try {
      commitEditor();
      await flushBackendSave();
      await apiRequest("/auth/logout", { method: "POST" });
      location.replace("/");
    } catch (error) {
      showToast(`Couldn't sign out: ${error.message}`);
    }
  }

  function connectHackatime() {
    if (!sessionUser) {
      if (backendInfo && backendInfo.authConfigured) location.assign("/auth/hackclub");
      else showToast("Configure Hack Club OAuth first; see README.");
      return;
    }
    if (!backendInfo || !backendInfo.hackatimeConfigured) {
      showToast("Configure the Hackatime OAuth client in .env; see README.");
      return;
    }
    location.assign("/auth/hackatime");
  }

  function findFile() {
    const name = prompt(`Open a file:\n${project.files.map((file) => file.name).join("\n")}`);
    if (name) selectFile(name);
  }

  async function chooseServerProject() {
    commitEditor();
    await flushBackendSave();
    const { projects } = await apiRequest("/api/projects");
    const names = projects.map((item) => item.name).join("\n");
    const name = prompt(`Type a project name to open or create.${names ? `\n\nYour projects:\n${names}` : ""}`);
    if (name === null || !name.trim()) return;
    const existing = projects.find((item) => item.name.toLowerCase() === name.trim().toLowerCase());
    if (existing) {
      const { project: selected } = await apiRequest(`/api/projects/${existing.id}`);
      openServerProject(selected);
      return;
    }
    const { project: created } = await apiRequest("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, files: [] })
    });
    openServerProject(created);
  }

  function scheduleHeartbeat() {
    clearTimeout(trackingTimer);
    if (!pendingHeartbeat || heartbeatInFlight || !backendMode || !sessionUser || !hackatimeConnected) return;
    const delay = Math.max(0, 60000 - (Date.now() - lastHeartbeat));
    trackingTimer = setTimeout(sendHeartbeat, delay);
  }

  async function sendHeartbeat() {
    if (!pendingHeartbeat || heartbeatInFlight || !hackatimeConnected) return;
    const activity = pendingHeartbeat;
    pendingHeartbeat = null;
    if (Date.now() - activity.editedAt > 120000) return;
    heartbeatInFlight = true;
    lastHeartbeat = Date.now();
    try {
      await apiRequest("/api/hackatime/heartbeat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(activity.payload)
      });
      heartbeatFailureShown = false;
    } catch (error) {
      if (!heartbeatFailureShown) {
        showToast(error.message || "Couldn't send a Hackatime heartbeat.");
        heartbeatFailureShown = true;
      }
      if (error.status === 409) setTrackingStatus(false);
      else if ((!error.status || error.status === 429 || error.status >= 500) && !pendingHeartbeat) pendingHeartbeat = activity;
    } finally {
      heartbeatInFlight = false;
      scheduleHeartbeat();
    }
  }

  function changedEditor() {
    const file = project.files.find((item) => item.name === activeName);
    if (file) file.content = editor.value;
    dirty = true;
    $("#unsaved-dot").classList.add("visible");
    updateLines();
    updateCursor();
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(() => {
      if (dirty) saveProject();
    }, 650);
    if (activeName && editor.value.trim() && hackatimeConnected) {
      pendingHeartbeat = {
        editedAt: Date.now(),
        payload: { file: activeName, project: project.name, language: languageFor(activeName), lines: editor.value.split("\n").length }
      };
      scheduleHeartbeat();
    }
  }

  function deleteActiveFile() {
    if (!activeName || !confirm(`Delete ${activeName} from this project?`)) return;
    commitEditor();
    const previousIndex = project.files.findIndex((file) => file.name === activeName);
    project.files = project.files.filter((file) => file.name !== activeName);
    activeName = null;
    saveProject();
    renderFiles();
    const next = project.files[Math.min(previousIndex, project.files.length - 1)];
    if (next) selectFile(next.name);
    else showWelcome();
  }

  function renameActiveFile() {
    if (!activeName) return;
    const name = prompt("Rename this file:", activeName);
    if (name === null) return;
    const clean = safeRelativePath(name);
    if (!clean) {
      showToast("Choose a valid relative file path.");
      return;
    }
    if (project.files.some((file) => file.name.toLowerCase() === clean.toLowerCase() && file.name !== activeName)) {
      showToast("A file with that name already exists.");
      return;
    }
    const renamedFiles = project.files.map((item) => item.name === activeName ? { ...item, name: clean } : item);
    if (hasProjectPathConflict(renamedFiles, normalizeProjectFolders(project.folders, renamedFiles))) {
      showToast("That file path conflicts with an existing folder or file.");
      return;
    }
    const file = project.files.find((item) => item.name === activeName);
    if (!file) return;
    file.name = clean;
    activeName = clean;
    project.folders = normalizeProjectFolders(project.folders, project.files);
    saveProject();
    renderFiles();
    const [, style, iconPath] = iconFor(clean);
    $("#tab-icon").src = iconPath;
    $("#tab-icon").className = `file-type-icon language-icon ${style}`;
    $("#tab-name").textContent = clean;
    $("#breadcrumb-file").textContent = clean;
    $("#language-label").textContent = languageFor(clean);
  }

  async function deleteCurrentProject() {
    if (!confirm(`Delete the project “${project.name}” and all its files?`)) return;
    commitEditor();
    if (!backendMode || !activeProjectId) {
      project.files = [];
      project.folders = [];
      activeFolder = "";
      showWelcome();
      renderFiles();
      saveProject();
      return;
    }
    try {
      await flushBackendSave();
      await apiRequest(`/api/projects/${activeProjectId}`, { method: "DELETE" });
      const { projects } = await apiRequest("/api/projects");
      if (projects.length) {
        const { project: next } = await apiRequest(`/api/projects/${projects[0].id}`);
        openServerProject(next);
      } else {
        const { project: created } = await apiRequest("/api/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "my-first-project", files: [] })
        });
        openServerProject(created);
      }
      showToast("Project deleted.");
    } catch (error) {
      showToast(`Couldn't delete project: ${error.message}`);
    }
  }

  $("#new-file-button").addEventListener("click", () => {
    const location = activeFolder ? ` inside ${activeFolder}` : "";
    const name = prompt(`Name a file${location} (or enter a project path like src/app.js):`);
    if (name !== null) addFile(name);
  });
  $("#new-folder-button").addEventListener("click", () => {
    const location = activeFolder ? ` inside ${activeFolder}` : "";
    const name = prompt(`Name a folder${location} (or enter a project path like src/components):`);
    if (name !== null) addFolder(name);
  });
  $("#empty-new-file").addEventListener("click", () => $("#new-file-button").click());
  $("#welcome-import-files").addEventListener("click", () => $("#import-button").click());
  $("#welcome-open-project").addEventListener("click", () => $("#import-project-button").click());
  $("#import-button").addEventListener("click", () => $("#file-input").click());
  $("#file-input").addEventListener("change", (event) => {
    if (event.target.files.length) readFiles(event.target.files);
    event.target.value = "";
  });
  $("#import-folder-button").addEventListener("click", () => $("#folder-input").click());
  $("#folder-input").addEventListener("change", (event) => {
    if (event.target.files.length) readFiles(event.target.files);
    event.target.value = "";
  });
  $("#import-project-button").addEventListener("click", () => $("#project-input").click());
  $("#project-input").addEventListener("change", (event) => {
    if (event.target.files[0]) importProjectFile(event.target.files[0]);
    event.target.value = "";
  });
  $("#export-button").addEventListener("click", exportProject);
  $("#download-button").addEventListener("click", () => {
    if (!activeName) return;
    commitEditor();
    const file = project.files.find((item) => item.name === activeName);
    if (file) downloadProjectFile(file);
    showToast(`${activeName} downloaded.`);
  });
  $("#rename-file-button").addEventListener("click", renameActiveFile);
  $("#delete-file-button").addEventListener("click", deleteActiveFile);
  $("#delete-project-button").addEventListener("click", () => {
    deleteCurrentProject().catch((error) => showToast(`Couldn't delete project: ${error.message}`));
  });
  $("#account-button").addEventListener("click", handleAccountButton);
  $("#hackatime-button").addEventListener("click", handleHackatimeButton);
  $("#sidebar-hackatime-button").addEventListener("click", handleHackatimeButton);
  $("#nest-sync-button").addEventListener("click", () => nestDialog.showModal());
  $("#activity-nest-button").addEventListener("click", () => nestDialog.showModal());
  $("#activity-explorer").addEventListener("click", (event) => {
    const collapsed = workbench.classList.toggle("explorer-collapsed");
    event.currentTarget.setAttribute("aria-pressed", String(!collapsed));
  });
  $("#activity-find-file").addEventListener("click", findFile);
  async function handleHackatimeButton() {
    if (!hackatimeConnected) {
      connectHackatime();
      return;
    }
    if (!confirm("Disconnect Hackatime?")) return;
    try {
      const result = await apiRequest("/api/hackatime", { method: "DELETE" });
      setTrackingStatus(false);
      showToast(result.notice || "Hackatime disconnected.");
    } catch (error) {
      showToast("Couldn't disconnect Hackatime: " + error.message);
    }
  }
  $("#menu-button").addEventListener("click", () => {
    workbench.classList.remove("explorer-collapsed");
    $("#activity-explorer").setAttribute("aria-pressed", "true");
    const open = $("#sidebar").classList.toggle("open");
    $("#menu-button").setAttribute("aria-expanded", String(open));
  });
  $("#project-folder").addEventListener("click", () => {
    if (backendMode) {
      chooseServerProject().catch((error) => showToast(`Couldn't open project: ${error.message}`));
      return;
    }
    const name = prompt("Project name:", project.name);
    if (name === null) return;
    project.name = safeProjectName(name);
    saveProject();
    renderFiles();
  });
  $("#rename-project-button").addEventListener("click", () => {
    const name = prompt("Rename this project:", project.name);
    if (name === null) return;
    project.name = safeProjectName(name);
    saveProject();
    renderFiles();
  });
  editor.addEventListener("input", changedEditor);
  editor.addEventListener("scroll", () => {
    lineNumbers.scrollTop = editor.scrollTop;
    syntaxLayer.scrollTop = editor.scrollTop;
    syntaxLayer.scrollLeft = editor.scrollLeft;
  });
  editor.addEventListener("click", updateCursor);
  editor.addEventListener("keyup", updateCursor);
  editor.addEventListener("keydown", (event) => {
    if (event.key === "Tab") {
      event.preventDefault();
      const start = editor.selectionStart;
      const end = editor.selectionEnd;
      editor.setRangeText("  ", start, end, "end");
      changedEditor();
    } else if (event.key === "Enter") {
      const start = editor.selectionStart;
      const currentLine = editor.value.slice(0, start).split("\n").pop();
      const indent = (currentLine.match(/^\s*/) || [""])[0];
      if (indent) {
        event.preventDefault();
        editor.setRangeText(`\n${indent}`, start, editor.selectionEnd, "end");
        changedEditor();
      }
    }
  });
  document.addEventListener("keydown", (event) => {
    const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
    const mod = isMac ? event.metaKey : event.ctrlKey;
    if (mod && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (event.shiftKey) exportProject();
      else {
        commitEditor();
        if (backendMode && activeProjectId) {
          flushBackendSave().then(() => showToast("Synced to your account."))
            .catch((error) => showToast(`Cloud save failed: ${error.message}`));
        } else if (!dirty) showToast("Saved on this device.");
      }
    } else if (mod && event.key.toLowerCase() === "n") {
      event.preventDefault();
      $("#new-file-button").click();
    } else if (mod && event.key.toLowerCase() === "p") {
      event.preventDefault();
      findFile();
    }
  });
  window.addEventListener("beforeunload", (event) => {
    if (dirty) commitEditor();
    if (dirty) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  window.addEventListener("online", () => {
    if (cloudSaveFailed) queueBackendSave();
  });

  const conflictDialog = $("#sync-conflict-dialog");
  $("#resolve-sync").addEventListener("click", () => conflictDialog.showModal());
  $("#conflict-dismiss").addEventListener("click", () => conflictDialog.close());
  $("#conflict-download").addEventListener("click", exportProject);
  $("#conflict-reload").addEventListener("click", async () => {
    if (!confirm("Discard your current edits and load the saved version?")) return;
    try {
      await backendSaveChain.catch(() => {});
      const { project: saved } = await apiRequest(`/api/projects/${activeProjectId}`);
      try { localStorage.removeItem(draftKey(activeProjectId)); } catch {}
      conflictDialog.close();
      openServerProject(saved);
    } catch (error) { showToast(`Couldn't load the saved version: ${error.message}`); }
  });
  $("#conflict-copy").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await backendSaveChain.catch(() => {});
      const previousId = activeProjectId;
      const body = JSON.parse(projectPayload());
      body.name = safeProjectName(`${project.name.slice(0, 43)} copy`);
      const { project: copy } = await apiRequest("/api/projects", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
      });
      try { localStorage.removeItem(draftKey(previousId)); } catch {}
      conflictDialog.close();
      openServerProject(copy);
      showToast("Saved as a new project.");
    } catch (error) { showToast(`Couldn't save a copy: ${error.message}`); }
    finally { button.disabled = false; }
  });

  renderFiles();
  showWelcome();
  updateAccountButton();
  setTrackingStatus(false);
  initializeBackend();
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    window.addEventListener("load", () => navigator.serviceWorker.register("/service-worker.js").catch((error) => {
      console.warn("Offline app cache could not be registered:", error);
    }));
  }
})();
