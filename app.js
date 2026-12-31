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
  let workspaceUI;
  let languageTools;
  let toolsPanel;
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
  let languageModes = {};
  try { languageModes = JSON.parse(localStorage.getItem("hack-code.language-modes") || "{}"); } catch {}
  function languageModeKey(name) { return JSON.stringify([activeProjectId || project.name, name]); }
  function moveLanguageMode(from, to) {
    if (from === to) return;
    const mode = languageModes[languageModeKey(from)];
    if (mode) {
      setLanguageMode(to, mode);
      setLanguageMode(from, "");
    }
  }
  function setLanguageMode(name, language) {
    const key = languageModeKey(name);
    if (language) languageModes[key] = language;
    else delete languageModes[key];
    try { localStorage.setItem("hack-code.language-modes", JSON.stringify(languageModes)); } catch {}
  }
  let hackatimeConnected = false;
  let lastHeartbeat = 0;
  let pendingHeartbeat = null;
  let heartbeatInFlight = false;
  let heartbeatFailureShown = false;
  let highlightVersion = 0;
  let highlightTimer = 0;
  let openTabs = [];
  let fileNavigationHistory = [];
  let fileNavigationIndex = -1;
  let fileNavigationScope = "";
  const viewStates = new Map();
  const editHistory = new Map();
  let restoringHistory = false;
  let multiRanges = [];
  let multipleEditing = false;
  let splitName = null;
  let splitVersion = 0;
  let splitOptionsKey = "";
  let editorPreferences = { font: 14, indent: 2, lines: true };
  try {
    const saved = JSON.parse(localStorage.getItem("hack-code.editor-settings") || "{}");
    if ([12, 14, 16, 18].includes(saved.font)) editorPreferences.font = saved.font;
    if ([2, 4, 8].includes(saved.indent)) editorPreferences.indent = saved.indent;
    if (typeof saved.lines === "boolean") editorPreferences.lines = saved.lines;
  } catch {}

  function setTabDirty(value) {
    const dot = $(".editor-tab.selected .unsaved-dot");
    if (dot) dot.classList.toggle("visible", value);
  }

  function rememberView() {
    if (!activeName || editor.hidden) return;
    viewStates.set(activeName, { start: editor.selectionStart, end: editor.selectionEnd,
      top: editor.scrollTop, left: editor.scrollLeft });
  }

  function rememberTabs() {
    if (!activeProjectId) return;
    try {
      sessionStorage.setItem("hack-code.tabs." + activeProjectId, JSON.stringify({ tabs: openTabs, active: activeName }));
    } catch {}
  }

  function historyFor(name, content) {
    if (!editHistory.has(name)) editHistory.set(name, {
      states: [{ value: content, start: 0, end: 0 }], index: 0, kind: "", time: 0
    });
    return editHistory.get(name);
  }

  function rememberHistorySelection(name, element) {
    const history = editHistory.get(name);
    if (!history) return;
    const state = history.states[history.index];
    state.start = element.selectionStart;
    state.end = element.selectionEnd;
  }

  function moveEditorState(from, to) {
    for (const map of [editHistory, viewStates]) {
      if (map.has(from)) { map.set(to, map.get(from)); map.delete(from); }
    }
  }

  function recordHistory(name, value, element, kind = "") {
    if (!name || restoringHistory) return;
    const history = historyFor(name, value);
    if (history.states[history.index].value === value) return;
    const now = Date.now();
    const state = { value, start: element.selectionStart, end: element.selectionEnd };
    history.states.splice(history.index + 1);
    if (kind === "insertText" && history.kind === kind && now - history.time < 600 && history.index > 0) {
      history.states[history.index] = state;
    } else {
      history.states.push(state);
      history.index++;
      const limit = value.length > 100000 ? 20 : 100;
      if (history.states.length > limit) { history.states.shift(); history.index--; }
    }
    history.kind = kind;
    history.time = now;
  }

  function restoreHistory(direction, name = activeName, element = editor) {
    const history = editHistory.get(name);
    if (!history) return;
    const next = history.index + direction;
    if (next < 0 || next >= history.states.length) return;
    history.index = next;
    history.kind = "";
    const state = history.states[next];
    const file = project.files.find((item) => item.name === name);
    if (!file) return;
    restoringHistory = true;
    try {
      element.value = state.value;
      element.setSelectionRange(state.start, state.end);
      file.content = state.value;
      if (name === activeName) {
        if (element !== editor) editor.value = state.value;
        changedEditor();
      }
      else {
        dirty = true;
        clearTimeout(autosaveTimer);
        autosaveTimer = setTimeout(() => { if (dirty) saveProject(); }, 650);
      }
      if (name === splitName) {
        if (element !== splitEditor) splitEditor.value = state.value;
        highlightSplit();
      }
    } finally { restoringHistory = false; }
  }

  function renderTabs() {
    openTabs = openTabs.filter((name) => project.files.some((file) => file.name === name));
    const strip = $("#tab-strip");
    strip.replaceChildren();
    for (const name of openTabs) {
      const tab = document.createElement("div");
      tab.className = "editor-tab" + (name === activeName ? " selected" : "");
      const select = document.createElement("button");
      select.type = "button";
      select.className = "tab-select";
      select.setAttribute("role", "tab");
      select.setAttribute("aria-selected", String(name === activeName));
      select.title = name;
      const icon = document.createElement("img");
      icon.className = "file-type-icon language-icon";
      icon.src = iconFor(name)[2];
      icon.alt = "";
      const label = document.createElement("span");
      label.textContent = name.split("/").pop();
      const dot = document.createElement("span");
      dot.className = "unsaved-dot" + (name === activeName && dirty ? " visible" : "");
      select.append(icon, label, dot);
      select.addEventListener("click", () => selectFile(name));
      const close = document.createElement("button");
      close.type = "button";
      close.className = "tab-close";
      close.textContent = "×";
      close.setAttribute("aria-label", `Close ${name}`);
      close.addEventListener("click", () => closeTab(name));
      tab.append(select, close);
      strip.append(tab);
    }
    $(".editor-tab.selected")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    updateFileNavigation();
  }

  function ensureFileNavigationScope() {
    const scope = `${activeProjectId || "local"}:${project.name}`;
    if (scope === fileNavigationScope) return;
    fileNavigationScope = scope;
    fileNavigationHistory = [];
    fileNavigationIndex = -1;
    if (activeName && project.files.some((file) => file.name === activeName)) {
      fileNavigationHistory.push(activeName);
      fileNavigationIndex = 0;
    }
  }

  function updateFileNavigation() {
    ensureFileNavigationScope();
    const exists = (name) => project.files.some((file) => file.name === name);
    let previous = false;
    let next = false;
    for (let index = fileNavigationIndex - 1; index >= 0; index--) {
      if (exists(fileNavigationHistory[index])) { previous = true; break; }
    }
    for (let index = fileNavigationIndex + 1; index < fileNavigationHistory.length; index++) {
      if (exists(fileNavigationHistory[index])) { next = true; break; }
    }
    $("#file-back").disabled = !previous;
    $("#file-forward").disabled = !next;
  }

  function navigateFileHistory(direction) {
    ensureFileNavigationScope();
    let index = fileNavigationIndex + direction;
    while (index >= 0 && index < fileNavigationHistory.length) {
      const name = fileNavigationHistory[index];
      if (project.files.some((file) => file.name === name)) {
        fileNavigationIndex = index;
        selectFile(name, false);
        updateFileNavigation();
        return;
      }
      index += direction;
    }
    updateFileNavigation();
  }

  function renameNavigationPath(previous, next, folder = false) {
    fileNavigationHistory = fileNavigationHistory.map((name) => {
      if (name === previous) return next;
      return folder && name.startsWith(`${previous}/`) ? `${next}${name.slice(previous.length)}` : name;
    });
  }

  $("#file-back").addEventListener("click", () => navigateFileHistory(-1));
  $("#file-forward").addEventListener("click", () => navigateFileHistory(1));

  function closeTab(name) {
    const index = openTabs.indexOf(name);
    if (index < 0) return;
    if (name === activeName) { rememberView(); commitEditor(); }
    openTabs.splice(index, 1);
    if (name === activeName) {
      activeName = null;
      const next = openTabs[Math.min(index, openTabs.length - 1)];
      if (next) selectFile(next);
      else showWelcome();
    } else renderTabs();
    rememberTabs();
  }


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
        setTabDirty(false);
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
      setTabDirty(false);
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
    const mode = languageModes[languageModeKey(name)];
    const override = mode && window.HackLanguages?.find((entry) => entry.name === mode);
    if (override) return [fileName.split(".").pop().toUpperCase(), override.name, override.icon, override.grammar];
    if (fileName === "dockerfile") return ["DOCKER", "Dockerfile", "docker", "docker"];
    if (fileName === ".gitignore") return ["GIT", "Git Ignore", "git", "git"];
    if (fileName === "tailwind.config.js") return ["TW", "JavaScript", "tailwindcss", "javascript"];
    const extension = fileName.includes(".") ? fileName.split(".").pop() : fileName;
    const entry = window.HackLanguageResolver.findEntry(fileName, window.HackLanguages);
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
    renderTabs();
    refreshSplitOptions();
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
    workspaceUI?.refresh();
    languageTools?.refresh();
    toolsPanel?.refresh();
  }

  function updateProjectLabels() {
    $("#project-name").textContent = project.name;
    $("#folder-label").textContent = project.name;
    $("#breadcrumb-project").textContent = project.name;
    $("#status-project").textContent = project.name;
  }

  function selectFile(name, trackNavigation = true) {
    const next = project.files.find((file) => file.name === name);
    if (!next) return;
    if (next.encoding === "base64") closeSplit();
    if (activeName === name) {
      if (!editor.hidden) editor.focus();
      return;
    }
    rememberView();
    multiRanges = [];
    hideSuggestions();
    findWidget.hidden = true;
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
    if (trackNavigation) {
      ensureFileNavigationScope();
      if (fileNavigationHistory[fileNavigationIndex] !== name) {
        fileNavigationHistory.splice(fileNavigationIndex + 1);
        fileNavigationHistory.push(name);
        if (fileNavigationHistory.length > 100) fileNavigationHistory.shift();
        fileNavigationIndex = fileNavigationHistory.length - 1;
      }
    }
    if (!openTabs.includes(name)) openTabs.push(name);
    editor.value = next.encoding === "base64" ? "" : next.content;
    if (next.encoding !== "base64") historyFor(name, next.content);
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
    $("#breadcrumb-file").textContent = name;
    $("#language-label").textContent = languageFor(name);
    $("#language-label").disabled = editor.hidden;
    dirty = false;
    renderFiles();
    updateLines();
    updateCursor();
    $("#sidebar").classList.remove("open");
    $("#menu-button").setAttribute("aria-expanded", "false");
    if (!editor.hidden) editor.focus();
    const view = viewStates.get(name);
    if (view && !editor.hidden) {
      editor.setSelectionRange(view.start, view.end);
      editor.scrollTop = view.top;
      editor.scrollLeft = view.left;
      updateCursor();
    } else if (!editor.hidden) { editor.setSelectionRange(0, 0); updateCursor(); }
    rememberTabs();
  }

  function updateHighlight() {
    const version = ++highlightVersion;
    clearTimeout(highlightTimer);
    const grammarName = activeName ? languageInfo(activeName)[3] : "";
    const grammar = window.Prism?.languages[grammarName];
    syntaxLayer.hidden = editor.hidden;
    if (editor.hidden) return;
    if (multiRanges.length > 1) {
      const fragment = document.createDocumentFragment();
      let offset = 0;
      for (const range of [...multiRanges].sort((a, b) => a.start - b.start)) {
        fragment.append(editor.value.slice(offset, range.start));
        const mark = document.createElement("span");
        mark.className = "multi-highlight";
        mark.textContent = editor.value.slice(range.start, range.end) || "\u200b";
        fragment.append(mark);
        offset = range.end;
      }
      fragment.append(editor.value.slice(offset) + "\n");
      syntaxCode.replaceChildren(fragment);
      return;
    }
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
    renameNavigationPath(folderPath, target, true);
    for (const file of project.files) {
      if (file.name.startsWith(oldPrefix)) moveLanguageMode(file.name, newPrefix + file.name.slice(oldPrefix.length));
    }
    for (const name of openTabs) {
      if (name.startsWith(oldPrefix)) moveEditorState(name, newPrefix + name.slice(oldPrefix.length));
    }
    openTabs = openTabs.map((name) => name.startsWith(oldPrefix) ? `${newPrefix}${name.slice(oldPrefix.length)}` : name);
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
    if (activeName && activeName !== priorActiveName) {
      const renamed = activeName;
      activeName = null;
      selectFile(renamed);
    }
    showToast(`Folder renamed to ${target}.`);
  }

  function deleteFolder(folderPath) {
    if (!confirm(`Delete the “${folderPath}” folder and all of its files?`)) return;
    commitEditor();
    const prefix = `${folderPath}/`;
    for (const name of Array.from(editHistory.keys())) {
      if (name.startsWith(prefix)) { editHistory.delete(name); viewStates.delete(name); }
    }
    const removedActiveFile = activeName && activeName.startsWith(prefix);
    project.files = project.files.filter((file) => !file.name.startsWith(prefix));
    project.folders = project.folders.filter((folder) => folder !== folderPath && !folder.startsWith(prefix));
    for (const folder of collapsedFolders) {
      if (folder === folderPath || folder.startsWith(prefix)) collapsedFolders.delete(folder);
    }
    activeFolder = folderPath.includes("/") ? folderPath.slice(0, folderPath.lastIndexOf("/")) : "";
    if (removedActiveFile) {
      activeName = null;
      const next = openTabs.find((name) => project.files.some((file) => file.name === name));
      if (next) selectFile(next);
      else showWelcome();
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
        fileNavigationHistory = [];
        fileNavigationIndex = -1;
        fileNavigationScope = "";
        openTabs = [];
        editHistory.clear();
        viewStates.clear();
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
      for (const item of imported) {
        const name = safeRelativePath(item.name);
        editHistory.delete(name);
        viewStates.delete(name);
      }
      saveProject();
      renderFiles();
      if (activeName && project.files.some((file) => file.name === activeName)) {
        const name = activeName;
        activeName = null;
        selectFile(name);
      }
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
    closeSplit();
    multiRanges = [];
    hideSuggestions();
    findWidget.hidden = true;
    editor.hidden = true;
    syntaxLayer.hidden = true;
    $("#binary-state").hidden = true;
    $("#editor-wrap").classList.remove("binary-mode");
    $("#editor-wrap").classList.add("welcome-mode");
    $("#tabs-bar").hidden = true;
    $("#breadcrumb").hidden = true;
    renderTabs();
    $("#empty-state").hidden = false;
    $("#language-label").textContent = "Plain Text";
    $("#language-label").disabled = true;
    lineNumbers.textContent = "";
    $("#cursor-position").textContent = "Ln 1, Col 1";
  }

  function openServerProject(serverProject) {
    let savedTabs = null;
    try { savedTabs = JSON.parse(sessionStorage.getItem("hack-code.tabs." + serverProject.id) || "null"); } catch {}
    clearTimeout(backendSaveTimer);
    clearTimeout(backendRetryTimer);
    cloudSaveFailed = false;
    backendRetryDelay = 2000;
    activeProjectId = serverProject.id;
    openTabs = [];
    viewStates.clear();
    editHistory.clear();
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
    if (savedTabs && Array.isArray(savedTabs.tabs)) {
      openTabs = savedTabs.tabs.filter((name) => project.files.some((file) => file.name === name));
      if (openTabs.includes(savedTabs.active)) selectFile(savedTabs.active);
      else renderTabs();
    }
  }

  function profileInitial(name) {
    return String(name || "Hack Clubber").trim().split(/\s+/).filter(Boolean).slice(0, 2)
      .map((part) => part[0]).join("").toUpperCase() || "H";
  }

  function updateProfileButton() {
    const button = $("#activity-profile");
    const image = $("#profile-image");
    const initial = $("#profile-initial");
    const name = sessionUser && typeof sessionUser.name === "string" ? sessionUser.name : "Hack Clubber";
    button.hidden = !sessionUser;
    $("#profile-name").textContent = name;
    $("#profile-popover-initial").textContent = profileInitial(name);
    initial.textContent = profileInitial(name);
    button.title = `${name} · Hack Club profile`;
    button.setAttribute("aria-label", `${name} · Hack Club profile`);
    const slackId = sessionUser && typeof sessionUser.slackId === "string" && /^[UW][A-Z0-9]{1,39}$/.test(sessionUser.slackId)
      ? sessionUser.slackId : "";
    if (!slackId) {
      image.hidden = true;
      image.removeAttribute("src");
      initial.hidden = false;
      return;
    }
    const avatar = `https://cachet.hackclub.com/users/${slackId}/r`;
    if (image.src === avatar && !image.hidden) return;
    image.hidden = true;
    initial.hidden = false;
    image.onload = () => {
      if (image.src !== avatar) return;
      image.hidden = false;
      initial.hidden = true;
    };
    image.onerror = () => {
      image.hidden = true;
      initial.hidden = false;
    };
    image.src = avatar;
  }

  function updateAccountButton() {
    updateProfileButton();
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

  const quickDialog = $("#quick-dialog");
  const quickInput = $("#quick-input");
  const quickResults = $("#quick-results");
  let quickMode = "files";
  let quickItems = [];
  let quickIndex = 0;
  let symbolQuery = "";

  function revealMatch(name, offset, length) {
    selectFile(name);
    if (activeName === name && !editor.hidden) {
      editor.setSelectionRange(offset, offset + length);
      const line = editor.value.slice(0, offset).split("\n").length - 1;
      const height = parseFloat(getComputedStyle(editor).lineHeight) || 24;
      editor.scrollTop = Math.max(0, line * height - editor.clientHeight / 2);
      editor.focus();
      updateCursor();
    }
  }

  let quickEditorOffset = 0;
  async function showTypeInformation() {
    if (!activeName || !/\.(?:[cm]?[jt]sx?)$/i.test(activeName)) {
      showToast("Type information is available for JavaScript and TypeScript.");
      return;
    }
    try {
      const result = await languageTools.request("hover", activeName, quickEditorOffset);
      if (!result.length) { showToast("No type information at the cursor."); return; }
      $("#type-info-content").textContent = result[0].text + (result[0].documentation ? "\n\n" + result[0].documentation : "");
      $("#type-info-dialog").showModal();
    } catch { showToast("Type information is unavailable."); }
  }
  $("#type-info-close").addEventListener("click", () => $("#type-info-dialog").close());

  function quickCommands() {
    const commands = [
      ["Show type information", showTypeInformation],
      ["Download project ZIP", () => toolsPanel?.downloadZip()],
      ["New file", () => $("#new-file-button").click()],
      ["New folder", () => $("#new-folder-button").click()],
      ["Open file", () => openQuick("files")],
      ["Search project", () => openQuick("search")],
      ["Go to line", () => openQuick("line")],
      ["Go to symbol", () => openQuick("symbols")],
      ["Editor settings", openEditorSettings],
      ["Connect Hackatime", handleHackatimeButton],
      ["Hack Club Nest", () => nestDialog.showModal()],
      ["Import files", () => $("#file-input").click()],
      ["Import project folder", () => $("#folder-input").click()],
      ["Open project backup", () => $("#project-input").click()],
      ["Save project", () => { commitEditor(); if (backendMode) flushBackendSave().then(() => showToast("Synced to your account.")).catch((error) => showToast(error.message)); }],
      ["Download project backup", exportProject]
    ];
    if (activeName) {
      commands.push(["Change language mode", () => openQuick("language")]);
      commands.push(["Close active tab", () => closeTab(activeName)]);
      commands.push(["Rename file", renameActiveFile]);
      commands.push(["Go to definition", () => openQuick("definition")]);
      commands.push(["Find references", () => openQuick("references")]);
      commands.push(["Find in file", () => openFind(false)]);
      commands.push(["Replace in file", () => openFind(true)]);
      commands.push(["Format document", formatDocument]);
      commands.push(["Toggle line comment", () => editLines("comment")]);
      commands.push(["Duplicate line", () => editLines("duplicate")]);
      commands.push(["Move line up", () => editLines("up")]);
      commands.push(["Move line down", () => editLines("down")]);
      commands.push(["Delete line", () => editLines("delete")]);
      commands.push([splitName ? "Close split editor" : "Split editor", () => splitName ? closeSplit() : openSplit()]);
      commands.push(["Trim trailing whitespace", () => {
        const text = editor.value.replace(/[ \t]+$/gm, "");
        replaceRange(0, editor.value.length, text, 0, 0);
      }]);
    }
    return commands.map(([label, run]) => ({ label, detail: "Command", run }));
  }

  function updateQuickResults() {
    const query = quickInput.value.trim().toLowerCase();
    if (quickMode === "commands") {
      quickItems = quickCommands().filter((item) => item.label.toLowerCase().includes(query));
    } else if (quickMode === "language") {
      const name = activeName;
      const select = (mode) => {
        if (!name || activeName !== name) return;
        setLanguageMode(name, mode);
        $("#language-label").textContent = languageFor(name);
        updateHighlight();
        highlightSplit();
      };
      quickItems = [{ label: "Auto detect", detail: "Language mode", run: () => select("") },
        ...(window.HackLanguages || []).map((entry) => ({
          label: entry.name, detail: entry.extensions.slice(0, 3).map((ext) => "." + ext).join("  "),
          run: () => select(entry.name)
        }))].filter((item) => item.label.toLowerCase().includes(query));
    } else if (quickMode === "line") {
      const file = project.files.find((item) => item.name === activeName && item.encoding !== "base64");
      const lines = file ? file.content.split("\n") : [];
      const number = Number(query);
      if (!query && file) quickItems = [{ label: "Enter a line number", detail: `1–${lines.length}`, run: () => {} }];
      else if (Number.isInteger(number) && number >= 1 && number <= lines.length) {
        const offset = lines.slice(0, number - 1).reduce((sum, line) => sum + line.length + 1, 0);
        quickItems = [{ label: `Go to line ${number}`, detail: activeName, run: () => revealMatch(activeName, offset, 0) }];
      } else quickItems = [];
    } else if (quickMode === "definition" || quickMode === "references") {
      quickItems = [];
      if (symbolQuery) {
        for (const file of project.files) {
          if (file.encoding === "base64") continue;
          const positions = [];
          if (quickMode === "definition") {
            const declaration = /\b(?:const|let|var|function|class|def|interface|type|enum|struct|fn|func)\s+([A-Za-z_$][\w$]*)/g;
            for (const match of file.content.matchAll(declaration)) {
              if (match[1] === symbolQuery) positions.push(match.index + match[0].lastIndexOf(match[1]));
            }
          } else {
            let offset = 0;
            while (positions.length < 200) {
              const start = file.content.indexOf(symbolQuery, offset);
              if (start < 0) break;
              const word = /[\w$]/;
              if ((!start || !word.test(file.content[start - 1])) &&
                  !word.test(file.content[start + symbolQuery.length] || "")) positions.push(start);
              offset = start + symbolQuery.length;
            }
          }
          for (const offset of positions) {
            const line = file.content.slice(0, offset).split("\n").length;
            const label = `${file.name}:${line}`;
            if (!label.toLowerCase().includes(query)) continue;
            quickItems.push({ label, detail: symbolQuery, run: () => revealMatch(file.name, offset, symbolQuery.length) });
            if (quickItems.length >= 200) break;
          }
          if (quickItems.length >= 200) break;
        }
      }
    } else if (quickMode === "symbols") {
      quickItems = [];
      const file = project.files.find((item) => item.name === activeName && item.encoding !== "base64");
      if (file) {
        const pattern = /^\s*(?:(?:export|default|async|public|private|static)\s+)*(?:function|class|def|interface|type|enum|struct|fn|func)\s+([\w$]+)/gm;
        for (const match of file.content.matchAll(pattern)) {
          if (!match[1].toLowerCase().includes(query)) continue;
          const offset = match.index + match[0].lastIndexOf(match[1]);
          const line = file.content.slice(0, offset).split("\n").length;
          quickItems.push({ label: match[1], detail: `${activeName}:${line}`, run: () => revealMatch(activeName, offset, match[1].length) });
          if (quickItems.length >= 200) break;
        }
      }
    } else if (quickMode === "search") {
      quickItems = [];
      if (query.length >= 2) {
        for (const file of project.files) {
          if (file.encoding === "base64") continue;
          const lines = file.content.split("\n");
          let offset = 0;
          for (let index = 0; index < lines.length && quickItems.length < 200; index++) {
            const line = lines[index];
            const column = line.toLowerCase().indexOf(query);
            if (column >= 0) {
              const start = offset + column;
              quickItems.push({ label: `${file.name}:${index + 1}`, detail: line.trim().slice(0, 180),
                run: () => revealMatch(file.name, start, query.length) });
            }
            offset += line.length + 1;
          }
          if (quickItems.length >= 200) break;
        }
      }
    } else {
      quickItems = project.files.filter((file) => file.name.toLowerCase().includes(query))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((file) => ({ label: file.name.split("/").pop(), detail: file.name, run: () => selectFile(file.name) }));
    }
    quickIndex = 0;
    renderQuickResults();
  }

  function renderQuickResults() {
    quickResults.replaceChildren();
    for (const [index, item] of quickItems.slice(0, 200).entries()) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "quick-result";
      button.setAttribute("role", "option");
      button.setAttribute("aria-selected", String(index === quickIndex));
      const label = document.createElement("span");
      label.textContent = item.label;
      const detail = document.createElement("small");
      detail.textContent = item.detail;
      button.append(label, detail);
      button.addEventListener("click", () => runQuick(index));
      quickResults.append(button);
    }
    if (!quickItems.length) {
      const empty = document.createElement("p");
      empty.className = "quick-hint";
      empty.textContent = quickMode === "search" && quickInput.value.length < 2 ? "Enter at least two characters." : "No results.";
      quickResults.append(empty);
    }
  }

  function runQuick(index) {
    const item = quickItems[index];
    if (!item) return;
    quickDialog.close();
    item.run();
  }

  function openQuick(mode) {
    quickEditorOffset = editor.selectionStart;
    quickMode = mode;
    if (mode === "definition" || mode === "references") {
      const word = wordAtCursor().word;
      symbolQuery = /^[A-Za-z_$][\w$]*$/.test(word) ? word : "";
    }
    quickInput.value = "";
    quickInput.placeholder = { files: "Go to file…", search: "Search project…", commands: "Run a command…",
      language: "Select language mode...", line: "Go to line…", symbols: "Go to symbol…", definition: "Filter definitions…", references: "Filter references…" }[mode];
    quickInput.setAttribute("aria-label", quickInput.placeholder);
    updateQuickResults();
    if (!quickDialog.open) quickDialog.showModal();
    quickInput.focus();
  }

  quickInput.addEventListener("input", updateQuickResults);
  quickDialog.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      runQuick(quickIndex);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const count = Math.min(quickItems.length, 200);
      if (!count) return;
      quickIndex = (quickIndex + (event.key === "ArrowDown" ? 1 : count - 1)) % count;
      Array.from(quickResults.children).forEach((item, index) => item.setAttribute("aria-selected", String(index === quickIndex)));
      quickResults.children[quickIndex]?.scrollIntoView({ block: "nearest" });
    }
  });

  $("#language-label").addEventListener("click", () => { if (activeName && !editor.hidden) openQuick("language"); });

  function findFile() { openQuick("files"); }

  const findWidget = $("#find-widget");
  const findInput = $("#find-input");
  const splitPane = $("#split-pane");
  const splitEditor = $("#split-editor");
  const splitSelect = $("#split-file");

  function applyEditorPreferences() {
    const wrap = $("#editor-wrap");
    for (const size of [12, 14, 16, 18]) wrap.classList.toggle("font-" + size, editorPreferences.font === size);
    for (const size of [4, 8]) wrap.classList.toggle("indent-" + size, editorPreferences.indent === size);
    wrap.classList.toggle("no-line-numbers", !editorPreferences.lines);
    $("#setting-font").value = String(editorPreferences.font);
    $("#setting-indent").value = String(editorPreferences.indent);
    $("#setting-lines").checked = editorPreferences.lines;
  }

  function openEditorSettings() { $("#editor-settings-dialog").showModal(); }
  for (const id of ["setting-font", "setting-indent", "setting-lines"]) {
    $("#" + id).addEventListener("change", () => {
      editorPreferences = { font: Number($("#setting-font").value), indent: Number($("#setting-indent").value),
        lines: $("#setting-lines").checked };
      applyEditorPreferences();
      try { localStorage.setItem("hack-code.editor-settings", JSON.stringify(editorPreferences)); } catch {}
    });
  }
  $("#settings-close").addEventListener("click", () => $("#editor-settings-dialog").close());

  applyEditorPreferences();

  function closeSplit() {
    splitName = null;
    splitPane.hidden = true;
    $("#editor-wrap").classList.remove("split-open");
  }

  function refreshSplitOptions() {
    if (!splitName) return;
    const files = project.files.filter((file) => file.encoding !== "base64");
    if (!files.some((file) => file.name === splitName)) { closeSplit(); return; }
    const key = JSON.stringify(files.map((file) => file.name));
    if (key !== splitOptionsKey) {
      splitOptionsKey = key;
      splitSelect.replaceChildren(...files.map((file) => {
        const option = document.createElement("option");
        option.value = file.name;
        option.textContent = file.name;
        return option;
      }));
    }
    splitSelect.value = splitName;
  }

  async function highlightSplit() {
    const version = ++splitVersion;
    const code = $("#split-code");
    const source = splitEditor.value;
    const grammarName = splitName ? languageInfo(splitName)[3] : "";
    const grammar = window.Prism?.languages[grammarName];
    code.textContent = source + "\n";
    if (grammar && source.length < 100000) {
      try { code.innerHTML = window.Prism.highlight(source, grammar, grammarName) + "\n"; } catch {}
    } else if (grammarName.startsWith("tm:") && source.length < 100000) {
      try {
        const { tokenize } = await import("/syntax/engine.js");
        const lines = await tokenize(source, Number(grammarName.slice(3)));
        if (version !== splitVersion) return;
        const fragment = document.createDocumentFragment();
        lines.forEach((line, index) => {
          if (index) fragment.append("\n");
          for (const token of line) {
            const span = document.createElement("span");
            if (/^#[0-9a-f]{6}$/i.test(token.color || "")) span.className = "tm-" + token.color.slice(1).toLowerCase();
            span.textContent = token.content;
            fragment.append(span);
          }
        });
        fragment.append("\n");
        code.replaceChildren(fragment);
      } catch {}
    }
    syncSplitScroll();
  }

  function syncSplitScroll() {
    $("#split-highlight").scrollTop = splitEditor.scrollTop;
    $("#split-highlight").scrollLeft = splitEditor.scrollLeft;
  }

  function loadSplit(name) {
    const file = project.files.find((item) => item.name === name && item.encoding !== "base64");
    if (!file) return closeSplit();
    historyFor(name, file.content);
    splitName = name;
    splitPane.hidden = false;
    $("#editor-wrap").classList.add("split-open");
    refreshSplitOptions();
    splitEditor.value = file.content;
    splitEditor.scrollTop = 0;
    splitEditor.scrollLeft = 0;
    highlightSplit();
  }

  function openSplit() {
    if (!activeName || editor.hidden) return;
    const other = [...openTabs].reverse().find((name) => name !== activeName && project.files.some((file) => file.name === name && file.encoding !== "base64"));
    loadSplit(other || activeName);
    splitEditor.focus();
  }

  $("#split-button").addEventListener("click", openSplit);
  $("#split-close").addEventListener("click", closeSplit);
  splitSelect.addEventListener("change", () => loadSplit(splitSelect.value));
  splitEditor.addEventListener("scroll", syncSplitScroll);
  splitEditor.addEventListener("beforeinput", (event) => {
    if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
      event.preventDefault();
      restoreHistory(event.inputType === "historyUndo" ? -1 : 1, splitName, splitEditor);
    } else rememberHistorySelection(splitName, splitEditor);
  });
  splitEditor.addEventListener("keydown", (event) => {
    const key = event.key.toLowerCase();
    if ((event.ctrlKey || event.metaKey) && (key === "z" || key === "y")) {
      event.preventDefault();
      restoreHistory(key === "y" || event.shiftKey ? 1 : -1, splitName, splitEditor);
    }
  });
  splitEditor.addEventListener("input", () => {
    const file = project.files.find((item) => item.name === splitName);
    if (!file) return;
    file.content = splitEditor.value;
    if (splitName === activeName) {
      editor.value = file.content;
      changedEditor();
    } else {
      recordHistory(splitName, file.content, splitEditor, "insertText");
      dirty = true;
      setTabDirty(true);
      clearTimeout(autosaveTimer);
      autosaveTimer = setTimeout(() => { if (dirty) saveProject(); }, 650);
      queueActivity(splitName, file.content);
    }
    highlightSplit();
  });
  let matchCase = false;
  let matches = [];
  let matchIndex = -1;

  function replaceRange(start, end, text, selectionStart = start, selectionEnd = start + text.length) {
    if (!activeName || editor.hidden) return;
    editor.focus();
    editor.setSelectionRange(start, end);
    rememberHistorySelection(activeName, editor);
    const before = editor.value;
    const inserted = document.execCommand("insertText", false, text);
    if (!inserted && editor.value === before) {
      editor.setRangeText(text, start, end, "end");
      changedEditor();
    }
    editor.setSelectionRange(selectionStart, selectionEnd);
    updateCursor();
  }

  async function formatDocument() {
    if (!activeName || editor.hidden) return;
    const name = activeName;
    const source = editor.value;
    const cursor = editor.selectionStart;
    try {
      const formatter = await import("/formatter.js");
      if (!formatter.supports(name)) return showToast("Formatting is unavailable for this file type.");
      const formatted = await formatter.format(name, source, editorPreferences.indent);
      if (activeName !== name || editor.value !== source) return showToast("File changed. Run Format document again.");
      if (formatted === source) return showToast("Document is already formatted.");
      clearMulti();
      hideSuggestions();
      const next = Math.min(cursor, formatted.length);
      replaceRange(0, source.length, formatted, next, next);
      showToast("Document formatted.");
    } catch (error) {
      showToast("Couldn't format this document. Check its syntax.");
    }
  }

  function updateMatches() {
    matches = [];
    matchIndex = -1;
    const query = findInput.value;
    if (query && activeName && !editor.hidden) {
      const text = matchCase ? editor.value : editor.value.toLowerCase();
      const needle = matchCase ? query : query.toLowerCase();
      let start = 0;
      while (matches.length < 10000) {
        const index = text.indexOf(needle, start);
        if (index < 0) break;
        matches.push(index);
        start = index + needle.length;
      }
      matchIndex = matches.findIndex((index) => index >= editor.selectionStart);
      if (matchIndex < 0 && matches.length) matchIndex = 0;
    }
    $("#find-count").textContent = `${matchIndex < 0 ? 0 : matchIndex + 1} of ${matches.length}`;
  }

  function selectMatch(index) {
    if (!matches.length) return;
    matchIndex = (index + matches.length) % matches.length;
    const start = matches[matchIndex];
    editor.setSelectionRange(start, start + findInput.value.length);
    const line = editor.value.slice(0, start).split("\n").length - 1;
    const height = parseFloat(getComputedStyle(editor).lineHeight) || 24;
    editor.scrollTop = Math.max(0, line * height - editor.clientHeight / 2);
    $("#find-count").textContent = `${matchIndex + 1} of ${matches.length}`;
  }

  function openFind(replace = false) {
    if (!activeName || editor.hidden) return;
    const selection = editor.value.slice(editor.selectionStart, editor.selectionEnd);
    if (selection && !selection.includes("\n")) findInput.value = selection;
    findWidget.hidden = false;
    $("#replace-row").hidden = !replace;
    updateMatches();
    if (matchIndex >= 0) selectMatch(matchIndex);
    findInput.focus();
    findInput.select();
  }

  function closeFind() {
    findWidget.hidden = true;
    editor.focus();
  }

  function replaceMatch(all) {
    if (!matches.length) return;
    const replacement = $("#replace-input").value;
    const size = findInput.value.length;
    if (all) {
      let result = "";
      let offset = 0;
      for (const start of matches) {
        result += editor.value.slice(offset, start) + replacement;
        offset = start + size;
      }
      result += editor.value.slice(offset);
      replaceRange(0, editor.value.length, result, 0, 0);
    } else {
      const start = matches[Math.max(0, matchIndex)];
      replaceRange(start, start + size, replacement, start + replacement.length, start + replacement.length);
    }
    updateMatches();
    if (!all && matches.length) selectMatch(matchIndex);
    findInput.focus();
  }

  findInput.addEventListener("input", () => { updateMatches(); if (matchIndex >= 0) selectMatch(matchIndex); });
  $("#find-case").addEventListener("click", (event) => {
    matchCase = !matchCase;
    event.currentTarget.setAttribute("aria-pressed", String(matchCase));
    updateMatches();
    if (matchIndex >= 0) selectMatch(matchIndex);
  });
  $("#find-prev").addEventListener("click", () => selectMatch(matchIndex - 1));
  $("#find-next").addEventListener("click", () => selectMatch(matchIndex + 1));
  $("#find-close").addEventListener("click", closeFind);
  $("#replace-next").addEventListener("click", () => replaceMatch(false));
  $("#replace-all").addEventListener("click", () => replaceMatch(true));
  findWidget.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); closeFind(); }
    else if (event.key === "Enter" && event.target === findInput) {
      event.preventDefault();
      selectMatch(matchIndex + (event.shiftKey ? -1 : 1));
    }
  });

  function lineBounds() {
    const text = editor.value;
    const start = editor.selectionStart;
    let end = editor.selectionEnd;
    if (end > start && text[end - 1] === "\n") end--;
    const first = start === 0 ? 0 : text.lastIndexOf("\n", start - 1) + 1;
    const next = text.indexOf("\n", end);
    return { first, last: next < 0 ? text.length : next, start, end: editor.selectionEnd };
  }

  function commentPrefix() {
    const ext = (activeName || "").split(".").pop().toLowerCase();
    if (["py", "pyw", "rb", "sh", "bash", "zsh", "yaml", "yml", "toml", "r", "pl", "ps1"].includes(ext)) return "#";
    if (["sql", "lua", "hs", "elm"].includes(ext)) return "--";
    return "//";
  }

  function editLines(operation) {
    if (!activeName || editor.hidden) return;
    clearMulti();
    const text = editor.value;
    const { first, last, start, end } = lineBounds();
    const block = text.slice(first, last);
    const lines = block.split("\n");
    if (operation === "indent" || operation === "outdent" || operation === "comment") {
      const prefix = commentPrefix();
      const uncomment = operation === "comment" && lines.filter((line) => line.trim())
        .every((line) => line.trimStart().startsWith(prefix));
      const changed = lines.map((line) => {
        if (operation === "indent") return " ".repeat(editorPreferences.indent) + line;
        if (operation === "outdent") return line.replace(new RegExp("^( {1," + editorPreferences.indent + "}|\\t)"), "");
        if (!line.trim()) return line;
        const indent = line.match(/^\s*/)[0];
        const body = line.slice(indent.length);
        return indent + (uncomment ? body.slice(prefix.length).replace(/^ /, "") : prefix + " " + body);
      }).join("\n");
      replaceRange(first, last, changed, first, first + changed.length);
    } else if (operation === "duplicate") {
      replaceRange(first, last, block + "\n" + block, start + block.length + 1, end + block.length + 1);
    } else if (operation === "delete") {
      const from = last === text.length && first > 0 ? first - 1 : first;
      const to = last < text.length ? last + 1 : last;
      replaceRange(from, to, "", from, from);
    } else if (operation === "up" && first > 0) {
      const previousStart = first < 2 ? 0 : text.lastIndexOf("\n", first - 2) + 1;
      const previous = text.slice(previousStart, first - 1);
      const shift = previousStart - first;
      replaceRange(previousStart, last, block + "\n" + previous, start + shift, end + shift);
    } else if (operation === "down" && last < text.length) {
      const nextEnd = text.indexOf("\n", last + 1);
      const limit = nextEnd < 0 ? text.length : nextEnd;
      const next = text.slice(last + 1, limit);
      const shift = next.length + 1;
      replaceRange(first, limit, next + "\n" + block, start + shift, end + shift);
    }
  }

  function wordAtCursor() {
    const text = editor.value;
    let start = editor.selectionStart;
    let end = editor.selectionEnd;
    if (start === end) {
      while (start > 0 && /[\w$]/.test(text[start - 1])) start--;
      while (end < text.length && /[\w$]/.test(text[end])) end++;
    }
    return { start, end, word: text.slice(start, end) };
  }

  function clearMulti() {
    if (!multiRanges.length) return;
    multiRanges = [];
    updateHighlight();
  }

  function selectOccurrences(all) {
    const initial = multiRanges[0] || wordAtCursor();
    const word = editor.value.slice(initial.start, initial.end);
    if (!word || word.includes("\n")) return;
    if (!multiRanges.length) multiRanges = [{ start: initial.start, end: initial.end }];
    const positions = [];
    let offset = 0;
    while (positions.length < 1000) {
      const start = editor.value.indexOf(word, offset);
      if (start < 0) break;
      positions.push({ start, end: start + word.length });
      offset = start + word.length;
    }
    if (all) multiRanges = positions;
    else {
      const last = multiRanges[multiRanges.length - 1];
      const next = positions.find((range) => range.start >= last.end && !multiRanges.some((item) => item.start === range.start))
        || positions.find((range) => !multiRanges.some((item) => item.start === range.start));
      if (next) multiRanges.push(next);
    }
    const last = multiRanges[multiRanges.length - 1];
    if (last) editor.setSelectionRange(last.start, last.end);
    updateHighlight();
  }

  function editMultiple(text, deletion = "") {
    if (multiRanges.length < 2) return false;
    const ordered = [...multiRanges].sort((a, b) => a.start - b.start);
    let result = "";
    let offset = 0;
    const next = [];
    for (const range of ordered) {
      let { start, end } = range;
      if (start === end && deletion === "backward" && start > offset) start--;
      if (start === end && deletion === "forward" && end < editor.value.length) end++;
      if (start < offset) continue;
      result += editor.value.slice(offset, start) + text;
      next.push({ start: result.length, end: result.length });
      offset = end;
    }
    result += editor.value.slice(offset);
    multiRanges = next;
    const primary = next[next.length - 1];
    multipleEditing = true;
    try { replaceRange(0, editor.value.length, result, primary.start, primary.end); }
    finally { multipleEditing = false; }
    updateHighlight();
    return true;
  }

  const suggestionBox = $("#suggestions");
  let suggestions = [];
  let suggestionVersion = 0;
  let suggestionIndex = 0;
  let suggestionWord = null;
  const commonWords = ("async await break case catch class const continue default else export extends false finally for " +
    "from function if import in interface let new null private public return static super switch this throw true try " +
    "type undefined var while yield def elif except lambda None pass print self str int list dict").split(" ");

  function hideSuggestions() {
    suggestionVersion++;
    suggestionBox.hidden = true;
    suggestions = [];
    suggestionWord = null;
  }

  function showSuggestions(force = false) {
    if (!activeName || editor.hidden || multiRanges.length || editor.selectionStart !== editor.selectionEnd) return hideSuggestions();
    if (!force && editor.value.length > 100000) return hideSuggestions();
    const end = editor.selectionStart;
    let start = end;
    const webMode = /\.(?:css|scss|less|html?)$/i.test(activeName);
    while (start > 0 && (webMode ? /[\w$-]/ : /[\w$]/).test(editor.value[start - 1])) start--;
    const prefix = editor.value.slice(start, end);
    const afterDot = start > 0 && editor.value[start - 1] === ".";
    if (!force && prefix.length < 2 && !afterDot) return hideSuggestions();
    const version = ++suggestionVersion;
    const source = editor.value;
    const name = activeName;
    if (languageTools?.supported(name)) {
      languageTools.request("completions", name, end).then((items) => {
        if (version !== suggestionVersion || activeName !== name || editor.value !== source || editor.selectionStart !== end) return;
        const matches = items.filter((word) => word !== prefix && word.toLowerCase().startsWith(prefix.toLowerCase())).slice(0, 20);
        if (matches.length) renderSuggestions(matches, start, end);
      }).catch(() => {});
    }
    const words = new Set(commonWords);
    for (const word of editor.value.match(/[A-Za-z_$][\w$]*/g) || []) words.add(word);
    const matches = [...words].filter((word) => word !== prefix && word.toLowerCase().startsWith(prefix.toLowerCase())).slice(0, 12);
    if (matches.length) renderSuggestions(matches, start, end);
    else suggestionBox.hidden = true;
  }

  function renderSuggestions(items, start, end) {
    suggestions = items;
    suggestionWord = { start, end };
    suggestionIndex = 0;
    suggestionBox.replaceChildren();
    suggestions.forEach((word, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "suggestion-item";
      button.setAttribute("role", "option");
      button.setAttribute("aria-selected", String(index === 0));
      button.textContent = word;
      button.addEventListener("mousedown", (event) => event.preventDefault());
      button.addEventListener("click", () => acceptSuggestion(index));
      suggestionBox.append(button);
    });
    const before = editor.value.slice(0, end).split("\n");
    const style = getComputedStyle(editor);
    const lineHeight = parseFloat(style.lineHeight) || 24;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (context) context.font = `${style.fontSize} ${style.fontFamily}`;
    const columnWidth = context ? context.measureText(before.at(-1)).width : 0;
    const surface = editor.getBoundingClientRect();
    const wrap = $("#editor-wrap").getBoundingClientRect();
    const x = surface.left - wrap.left + columnWidth - editor.scrollLeft;
    const y = surface.top - wrap.top + before.length * lineHeight - editor.scrollTop;
    suggestionBox.hidden = false;
    suggestionBox.style.left = Math.max(4, Math.min(x, wrap.width - suggestionBox.offsetWidth - 8)) + "px";
    suggestionBox.style.top = Math.max(4, Math.min(y, wrap.height - suggestionBox.offsetHeight - 4)) + "px";
  }

  function moveSuggestion(delta) {
    if (!suggestions.length) return;
    suggestionIndex = (suggestionIndex + delta + suggestions.length) % suggestions.length;
    Array.from(suggestionBox.children).forEach((item, index) => item.setAttribute("aria-selected", String(index === suggestionIndex)));
    suggestionBox.children[suggestionIndex]?.scrollIntoView({ block: "nearest" });
  }

  function acceptSuggestion(index = suggestionIndex) {
    if (!suggestionWord || !suggestions[index]) return;
    const { start, end } = suggestionWord;
    const word = suggestions[index];
    hideSuggestions();
    replaceRange(start, end, word, start + word.length, start + word.length);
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

  function changedEditor(kind = "") {
    const file = project.files.find((item) => item.name === activeName);
    if (file) file.content = editor.value;
    recordHistory(activeName, editor.value, editor, kind);
    if (splitName === activeName && splitEditor.value !== editor.value) {
      splitEditor.value = editor.value;
      highlightSplit();
    }
    dirty = true;
    setTabDirty(true);
    updateLines();
    updateCursor();
    if (!findWidget.hidden) updateMatches();
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(() => {
      if (dirty) saveProject();
    }, 650);
    languageTools?.refresh();
    queueActivity(activeName, editor.value);
  }

  function queueActivity(name, content) {
    if (name && content.trim() && hackatimeConnected) {
      pendingHeartbeat = {
        editedAt: Date.now(),
        payload: { file: name, project: project.name, language: languageFor(name), lines: content.split("\n").length }
      };
      scheduleHeartbeat();
    }
  }

  function deleteActiveFile() {
    if (!activeName || !confirm(`Delete ${activeName} from this project?`)) return;
    commitEditor();
    const previousIndex = project.files.findIndex((file) => file.name === activeName);
    editHistory.delete(activeName);
    viewStates.delete(activeName);
    setLanguageMode(activeName, "");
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
    const previousName = activeName;
    renameNavigationPath(previousName, clean);
    moveEditorState(previousName, clean);
    moveLanguageMode(previousName, clean);
    openTabs = openTabs.map((tab) => tab === previousName ? clean : tab);
    file.name = clean;
    activeName = null;
    project.folders = normalizeProjectFolders(project.folders, project.files);
    saveProject();
    renderFiles();
    selectFile(clean);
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
  $("#empty-new-folder").addEventListener("click", () => $("#new-folder-button").click());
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
  $("#activity-profile").addEventListener("click", (event) => {
    event.stopPropagation();
    const popover = $("#profile-popover");
    popover.hidden = !popover.hidden;
    event.currentTarget.setAttribute("aria-expanded", String(!popover.hidden));
  });
  $("#profile-sign-out").addEventListener("click", () => {
    $("#profile-popover").hidden = true;
    $("#activity-profile").setAttribute("aria-expanded", "false");
    handleAccountButton();
  });
  document.addEventListener("click", (event) => {
    if (event.target.closest("#activity-profile, #profile-popover")) return;
    $("#profile-popover").hidden = true;
    $("#activity-profile").setAttribute("aria-expanded", "false");
  });




  $("#workspace-commands").addEventListener("click", () => openQuick("commands"));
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
  $("#choose-project-button").addEventListener("click", () => {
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
  editor.addEventListener("beforeinput", (event) => {
    if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
      event.preventDefault();
      clearMulti();
      restoreHistory(event.inputType === "historyUndo" ? -1 : 1);
      return;
    }
    if (!multipleEditing) rememberHistorySelection(activeName, editor);
    if (multipleEditing || multiRanges.length < 2 || event.isComposing) return;
    const type = event.inputType;
    if (type === "insertText" && event.data !== null) {
      event.preventDefault();
      editMultiple(event.data);
    } else if (type === "deleteContentBackward" || type === "deleteContentForward") {
      event.preventDefault();
      editMultiple("", type === "deleteContentBackward" ? "backward" : "forward");
    } else clearMulti();
  });
  editor.addEventListener("input", (event) => {
    if (!multipleEditing && multiRanges.length) clearMulti();
    changedEditor(event.inputType);
    if (!multipleEditing && event.inputType === "insertText" && event.data && /[\w$.<:-]$/.test(event.data)) showSuggestions();
    else hideSuggestions();
  });
  editor.addEventListener("scroll", () => {
    lineNumbers.scrollTop = editor.scrollTop;
    syntaxLayer.scrollTop = editor.scrollTop;
    syntaxLayer.scrollLeft = editor.scrollLeft;
  });
  editor.addEventListener("click", () => { clearMulti(); hideSuggestions(); updateCursor(); });
  editor.addEventListener("keyup", updateCursor);
  editor.addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== editor && !suggestionBox.contains(document.activeElement)) hideSuggestions(); }, 120));
  editor.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (!suggestionBox.hidden && ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(event.key)) {
      event.preventDefault();
      if (event.key === "ArrowDown" || event.key === "ArrowUp") moveSuggestion(event.key === "ArrowDown" ? 1 : -1);
      else if (event.key === "Escape") hideSuggestions();
      else acceptSuggestion();
      return;
    }
    if (mod && event.code === "Space") { event.preventDefault(); showSuggestions(true); return; }
    if (mod && key === "d" && !event.shiftKey) { event.preventDefault(); hideSuggestions(); selectOccurrences(false); return; }
    if (mod && event.shiftKey && key === "l") { event.preventDefault(); hideSuggestions(); selectOccurrences(true); return; }
    if (mod && key === "/") { event.preventDefault(); hideSuggestions(); editLines("comment"); return; }
    if (mod && event.shiftKey && key === "k") { event.preventDefault(); hideSuggestions(); editLines("delete"); return; }
    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      hideSuggestions();
      editLines(event.shiftKey ? "duplicate" : event.key === "ArrowUp" ? "up" : "down");
      return;
    }
    if (multiRanges.length > 1 && event.key === "Enter") {
      event.preventDefault();
      editMultiple("\n");
      return;
    }
    if (mod && ["z", "y"].includes(key)) {
      event.preventDefault();
      clearMulti();
      hideSuggestions();
      restoreHistory(key === "y" || event.shiftKey ? 1 : -1);
      return;
    }
    if (event.key === "Escape") { clearMulti(); hideSuggestions(); return; }
    if (event.key === "Tab") {
      event.preventDefault();
      hideSuggestions();
      if (event.shiftKey || editor.selectionStart !== editor.selectionEnd) editLines(event.shiftKey ? "outdent" : "indent");
      else if (!editMultiple(" ".repeat(editorPreferences.indent))) replaceRange(editor.selectionStart, editor.selectionEnd, " ".repeat(editorPreferences.indent));
    } else if (event.key === "Enter") {
      const start = editor.selectionStart;
      const currentLine = editor.value.slice(0, start).split("\n").pop();
      const indent = (currentLine.match(/^\s*/) || [""])[0];
      const opens = /[({\[]\s*$/.test(currentLine);
      const extra = opens ? " ".repeat(editorPreferences.indent) : "";
      const closing = opens && /^[)}\]]/.test(editor.value.slice(editor.selectionEnd));
      event.preventDefault();
      const insert = "\n" + indent + extra + (closing ? "\n" + indent : "");
      replaceRange(start, editor.selectionEnd, insert, start + 1 + indent.length + extra.length, start + 1 + indent.length + extra.length);
    } else if (!mod && !event.altKey && multiRanges.length < 2) {
      const pairs = { "(": ")", "[": "]", "{": "}", '"': '"', "'": "'", "`": "`" };
      const start = editor.selectionStart;
      const end = editor.selectionEnd;
      const next = editor.value[start];
      if (start === end && [")", "]", "}", '"', "'", "`"].includes(event.key) && next === event.key) {
        event.preventDefault();
        editor.setSelectionRange(start + 1, start + 1);
        updateCursor();
      } else if (pairs[event.key] && !(event.key === "'" && /[\w]/.test(editor.value[start - 1] || ""))) {
        event.preventDefault();
        const selected = editor.value.slice(start, end);
        replaceRange(start, end, event.key + selected + pairs[event.key], start + 1, start + 1 + selected.length);
      } else if (event.key === "Backspace" && start === end && start > 0 && pairs[editor.value[start - 1]] === next) {
        event.preventDefault();
        replaceRange(start - 1, start + 1, "", start - 1, start - 1);
      }
    }
  });
  document.addEventListener("keydown", (event) => {
    if (quickDialog.open || $("#type-info-dialog").open) return;
    if (event.key === "F8") {
      event.preventDefault();
      toolsPanel?.navigateProblem(event.shiftKey ? -1 : 1);
      return;
    }
    const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
    const mod = isMac ? event.metaKey : event.ctrlKey;
    if (event.altKey && event.shiftKey && event.key.toLowerCase() === "f" && activeName) {
      event.preventDefault();
      event.stopPropagation();
      formatDocument();
    } else if (event.key === "F1" && activeName) {
      event.preventDefault();
      openQuick("commands");
    } else if (event.key === "F12" && activeName && document.activeElement === editor) {
      event.preventDefault();
      if (!event.shiftKey && languageTools?.supported(activeName)) {
        languageTools.request("definitions", activeName, editor.selectionStart).then((items) => {
          if (items.length) revealMatch(items[0].name, items[0].start, items[0].length);
          else openQuick("definition");
        }).catch(() => openQuick("definition"));
      } else openQuick(event.shiftKey ? "references" : "definition");
    } else if (mod && activeName && event.key === "\\") {
      event.preventDefault();
      event.stopPropagation();
      if (splitName) closeSplit(); else openSplit();
    } else if (mod && activeName && !editor.hidden && ["f", "h"].includes(event.key.toLowerCase()) && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      openFind(event.key.toLowerCase() === "h");
    } else if (mod && activeName && event.key.toLowerCase() === "g" && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      openQuick("line");
    } else if (mod && activeName && event.shiftKey && event.key.toLowerCase() === "o") {
      event.preventDefault();
      event.stopPropagation();
      openQuick("symbols");
    } else if (mod && event.shiftKey && event.key.toLowerCase() === "p") {
      event.preventDefault();
      event.stopPropagation();
      openQuick("commands");
    } else if (mod && event.shiftKey && event.key.toLowerCase() === "f") {
      event.preventDefault();
      event.stopPropagation();
      openQuick("search");
    } else if (mod && event.key.toLowerCase() === "s") {
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) exportProject();
      else {
        commitEditor();
        if (backendMode && activeProjectId) {
          flushBackendSave().then(() => showToast("Synced to your account."))
            .catch((error) => showToast(`Cloud save failed: ${error.message}`));
        } else if (!dirty) showToast("Saved on this device.");
      }
    } else if (mod && event.shiftKey && event.key.toLowerCase() === "n") {
      event.preventDefault();
      $("#new-folder-button").click();
    } else if (mod && event.key.toLowerCase() === "n") {
      event.preventDefault();
      $("#new-file-button").click();
    } else if (mod && event.key.toLowerCase() === "p") {
      event.preventDefault();
      event.stopPropagation();
      findFile();
    } else if (event.altKey && /^[1-9]$/.test(event.key) && openTabs[Number(event.key) - 1]) {
      event.preventDefault();
      event.stopPropagation();
      selectFile(openTabs[Number(event.key) - 1]);
    }
  }, true);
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

  languageTools = window.HackLanguageTools.init({
    getState: () => ({
      active: activeName,
      files: project.files.map((file) => file.name === activeName && !editor.hidden
        ? { ...file, content: editor.value } : file)
    }),
    onProblems: (name, problems) => toolsPanel?.setProblems(name, problems)
  });
  toolsPanel = window.HackToolsPanel.init({
    getState: () => ({
      id: activeProjectId || project.name, name: project.name, active: activeName, folders: project.folders,
      files: project.files.map((file) => file.name === activeName && !editor.hidden
        ? { ...file, content: editor.value } : file)
    }),
    openFile: selectFile, revealMatch
  });
  workspaceUI = window.HackWorkspaceUI.init({
    getState: () => ({
      id: activeProjectId, name: project.name, active: activeName,
      files: project.files.map((file) => file.name === activeName && !editor.hidden
        ? { ...file, content: editor.value } : file)
    }),
    openMatch: revealMatch, openFile: selectFile, openQuick, openPublish,
    openSettings: openEditorSettings, notify: showToast, api: apiRequest,
    setSidebar: (open) => {
      workbench.classList.toggle("explorer-collapsed", !open);
      $("#sidebar").classList.toggle("open", open);
      $("#menu-button").setAttribute("aria-expanded", String(open));
    },
    createProject: async (name, files) => {
      commitEditor();
      await flushBackendSave();
      const { project: created } = await apiRequest("/api/projects", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, files })
      });
      openServerProject(created);
      if (created.files.length) selectFile(created.files[0].name);
      return created.id;
    },
    replaceFiles: (files) => {
      project.files = files;
      project.folders = normalizeProjectFolders([], files);
      activeName = null;
      activeFolder = "";
      openTabs = [];
      editHistory.clear();
      viewStates.clear();
      saveProject();
      renderFiles();
      if (files.length) selectFile(files[0].name);
      else showWelcome();
    }
  });

  function runMenuCommand(command) {
    const click = (selector) => $(selector)?.click();
    const save = () => {
      commitEditor();
      if (backendMode && activeProjectId) {
        flushBackendSave().then(() => showToast("Synced to your account."))
          .catch((error) => showToast(`Cloud save failed: ${error.message}`));
      } else showToast("Saved on this device.");
    };
    const changeFont = (direction) => {
      const select = $("#setting-font");
      const options = Array.from(select.options, (option) => Number(option.value));
      const next = Math.max(0, Math.min(options.length - 1, options.indexOf(editorPreferences.font) + direction));
      select.value = String(options[next]);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    };

    switch (command) {
      case "new-file": click("#new-file-button"); break;
      case "new-folder": click("#new-folder-button"); break;
      case "open-file": case "go-file": findFile(); break;
      case "open-project": click("#choose-project-button"); break;
      case "rename-file": if (activeName) renameActiveFile(); break;
      case "close-file": if (activeName) closeTab(activeName); break;
      case "import-files": click("#import-button"); break;
      case "import-folder": click("#import-folder-button"); break;
      case "open-backup": click("#import-project-button"); break;
      case "save": save(); break;
      case "download-file": click("#download-button"); break;
      case "download-backup": exportProject(); break;
      case "publish-project": openPublish(); break;
      case "undo": if (activeName && !editor.hidden) restoreHistory(-1); break;
      case "redo": if (activeName && !editor.hidden) restoreHistory(1); break;
      case "find": openFind(false); break;
      case "replace": openFind(true); break;
      case "search-project": openQuick("search"); break;
      case "format": formatDocument(); break;
      case "toggle-comment": editLines("comment"); break;
      case "duplicate-line": editLines("duplicate"); break;
      case "move-line-up": editLines("up"); break;
      case "move-line-down": editLines("down"); break;
      case "delete-line": editLines("delete"); break;
      case "trim-whitespace": {
        if (!activeName || editor.hidden) break;
        const text = editor.value.replace(/[ \t]+$/gm, "");
        replaceRange(0, editor.value.length, text, editor.selectionStart, editor.selectionStart);
        break;
      }
      case "select-all":
        if (activeName && !editor.hidden) { editor.focus(); editor.select(); updateCursor(); }
        break;
      case "select-next-occurrence": if (activeName && !editor.hidden) selectOccurrences(false); break;
      case "select-all-occurrences": if (activeName && !editor.hidden) selectOccurrences(true); break;
      case "clear-selection":
        clearMulti();
        if (activeName && !editor.hidden) { editor.setSelectionRange(editor.selectionEnd, editor.selectionEnd); editor.focus(); updateCursor(); }
        break;
      case "view-explorer": click("#activity-explorer"); break;
      case "view-search": click("#activity-search"); break;
      case "view-source": click("#activity-source"); break;
      case "view-preview": toolsPanel.show("preview"); break;
      case "view-terminal": toolsPanel.show("terminal"); break;
      case "view-problems": toolsPanel.show("problems"); break;
      case "split-editor": click("#split-button"); break;
      case "view-settings": openEditorSettings(); break;
      case "zoom-in": changeFont(1); break;
      case "zoom-out": changeFont(-1); break;
      case "go-line": openQuick("line"); break;
      case "go-symbol": openQuick("symbols"); break;
      case "go-definition": case "go-references":
        if (activeName && !editor.hidden) {
          editor.focus();
          editor.dispatchEvent(new KeyboardEvent("keydown", { key: "F12", shiftKey: command === "go-references", bubbles: true }));
        }
        break;
      case "next-problem": toolsPanel.navigateProblem(1); break;
      case "previous-problem": toolsPanel.navigateProblem(-1); break;
      case "run-file": toolsPanel.runFile(); break;
      case "stop-run": click("#terminal-stop"); break;
      case "clear-terminal": toolsPanel.clearTerminal(); toolsPanel.show("terminal"); break;
      case "terminal-input": click("#terminal-input-toggle"); toolsPanel.show("terminal"); break;
      case "download-zip": toolsPanel.downloadZip(); break;
      case "commands": openQuick("commands"); break;
      case "shortcuts": $("#shortcuts-dialog").showModal(); break;
      case "about": $("#about-dialog").showModal(); break;
    }
  }

  const menuBar = $("#app-menu-bar");
  const menus = Array.from(menuBar.querySelectorAll(".app-menu"));
  menus.forEach((menu) => menu.addEventListener("toggle", () => {
    if (!menu.open) return;
    menus.forEach((other) => { if (other !== menu) other.open = false; });
    const summary = menu.querySelector("summary");
    const popover = menu.querySelector(".menu-popover");
    const rect = summary.getBoundingClientRect();
    const width = Math.min(290, window.innerWidth - 16);
    popover.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
    popover.style.top = `${Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - Math.min(popover.scrollHeight, window.innerHeight - 16) - 8))}px`;
  }));
  menuBar.addEventListener("click", (event) => {
    const button = event.target.closest("[data-command]");
    if (!button) return;
    const command = button.dataset.command;
    menus.forEach((menu) => { menu.open = false; });
    runMenuCommand(command);
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest("#app-menu-bar")) menus.forEach((menu) => { menu.open = false; });
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      menus.forEach((menu) => { menu.open = false; });
      $("#profile-popover").hidden = true;
      $("#activity-profile").setAttribute("aria-expanded", "false");
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey) {
      const target = { f: "file", e: "edit", s: "selection", v: "view", g: "go", r: "run", t: "terminal", h: "help" }[event.key.toLowerCase()];
      const menu = menus.find((item) => item.dataset.menu === target);
      if (menu) { event.preventDefault(); menus.forEach((item) => { item.open = item === menu; }); }
    }
  });
  $("#shortcuts-close").addEventListener("click", () => $("#shortcuts-dialog").close());
  $("#about-close").addEventListener("click", () => $("#about-dialog").close());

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
