(() => {
  "use strict";

  function init(host) {
    const $ = (selector) => document.querySelector(selector);
    const views = { explorer: $("#explorer-panel"), search: $("#search-panel"), source: $("#source-panel") };
    const rail = { explorer: $("#activity-explorer"), search: $("#activity-search"), source: $("#activity-source") };
    let view = "explorer";
    let token = "";
    let login = "";
    let busy = false;
    let message = "";
    let refreshTimer;
    let sourceVersion = 0;
    let browserMode = "clone";
    let repositories = [];
    let selectedRepo = null;
    let repoPage = 1;
    let branchVersion = 0;
    const timeline = new Map();
    let links = {};
    try { links = JSON.parse(localStorage.getItem("hack-code.github-links") || "{}"); } catch {}

    function element(tag, text, className) {
      const node = document.createElement(tag);
      if (text !== undefined) node.textContent = text;
      if (className) node.className = className;
      return node;
    }
    function action(text, run, primary = false, disabled = false) {
      const button = element("button", text, "source-action" + (primary ? " primary" : ""));
      button.type = "button";
      button.disabled = disabled;
      button.addEventListener("click", run);
      return button;
    }
    function hint(text) { return element("p", text, "source-meta"); }
    function saveLinks() {
      try { localStorage.setItem("hack-code.github-links", JSON.stringify(links)); } catch {}
    }
    function linkFor(state) { return state.id ? links[state.id] : null; }
    async function hash(file) {
      const bytes = new TextEncoder().encode((file.encoding || "text") + ":" + file.content);
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    }
    async function baseline(files, modes = {}) {
      return Promise.all(files.map(async (file) => [file.name, { hash: await hash(file), mode: modes[file.name] || "100644" }]));
    }
    async function changes(state, link) {
      const old = new Map(link.baseline);
      const current = new Set();
      const result = [];
      for (const file of state.files) {
        current.add(file.name);
        const previous = old.get(file.name);
        if (!previous) result.push({ name: file.name, kind: "A", file });
        else if (previous.hash !== await hash(file)) result.push({ name: file.name, kind: "M", file });
      }
      for (const [name] of old) if (!current.has(name)) result.push({ name, kind: "D" });
      return result;
    }
    function showView(next, toggle = false) {
      if (!views[next]) return;
      const desktop = matchMedia("(min-width: 651px)").matches;
      if (toggle && next === view && desktop && !$(".workbench").classList.contains("explorer-collapsed")) {
        host.setSidebar(false);
        return;
      }
      view = next;
      host.setSidebar(true);
      for (const key of Object.keys(views)) {
        views[key].hidden = key !== next;
        rail[key].classList.toggle("active", key === next);
        rail[key].setAttribute("aria-pressed", String(key === next));
      }
      document.querySelectorAll(".sidebar-mobile-tabs button").forEach((button) =>
        button.classList.toggle("active", button.dataset.view === next));
      if (next === "search") { renderSearch(); $("#sidebar-search").focus(); }
      if (next === "source") renderSource();
      if (next === "explorer") renderOutline();
    }
    for (const [key, button] of Object.entries(rail)) button.addEventListener("click", () => showView(key, true));
    document.querySelectorAll(".sidebar-mobile-tabs button").forEach((button) =>
      button.addEventListener("click", () => showView(button.dataset.view)));
    $("#activity-settings").addEventListener("click", host.openSettings);

    $("#project-folder").addEventListener("click", () => {
      const expanded = $("#project-folder").getAttribute("aria-expanded") !== "true";
      $("#project-folder").setAttribute("aria-expanded", String(expanded));
      $("#file-list").hidden = !expanded;
    });
    const menu = $(".explorer-menu");
    menu.addEventListener("click", (event) => {
      if (event.target.closest("button")) menu.open = false;
    });
    document.addEventListener("click", (event) => { if (!menu.contains(event.target)) menu.open = false; });

    function renderSearch() {
      const query = $("#sidebar-search").value.trim().toLowerCase();
      const list = $("#sidebar-search-results");
      list.replaceChildren();
      if (query.length < 2) {
        $("#sidebar-search-count").textContent = "Enter at least two characters.";
        return;
      }
      let count = 0;
      for (const file of host.getState().files) {
        if (file.encoding === "base64") continue;
        let offset = 0;
        for (const [index, line] of file.content.split("\n").entries()) {
          const column = line.toLowerCase().indexOf(query);
          if (column >= 0) {
            const start = offset + column;
            const item = element("button", file.name + ":" + (index + 1));
            item.type = "button";
            item.append(element("small", line.trim().slice(0, 120)));
            item.addEventListener("click", () => host.openMatch(file.name, start, query.length));
            list.append(item);
            count++;
          }
          offset += line.length + 1;
          if (count >= 200) break;
        }
        if (count >= 200) break;
      }
      $("#sidebar-search-count").textContent = count + (count === 200 ? "+ matches" : " matches");
    }
    $("#sidebar-search").addEventListener("input", renderSearch);

    function renderOutline() {
      const state = host.getState();
      const file = state.files.find((item) => item.name === state.active);
      const list = $("#outline-list");
      list.replaceChildren();
      if (!file || file.encoding === "base64") { list.append(hint("No text file selected.")); return; }
      const pattern = /^\s*(?:(?:export|default|async|public|private|static)\s+)*(?:function|class|def|interface|type|enum|struct|fn|func)\s+([\w$]+)/gm;
      let count = 0;
      for (const match of file.content.matchAll(pattern)) {
        const offset = match.index + match[0].lastIndexOf(match[1]);
        const item = element("button", match[1]);
        item.type = "button";
        item.addEventListener("click", () => host.openMatch(file.name, offset, match[1].length));
        list.append(item);
        if (++count >= 200) break;
      }
      if (!count) list.append(hint("No symbols found in this file."));
    }
    function renderTimeline() {
      const state = host.getState();
      const list = $("#timeline-list");
      list.replaceChildren();
      const items = timeline.get(state.id || state.name) || [];
      if (!items.length) list.append(hint("Recent edits appear here."));
      for (const entry of items) {
        const item = element("button", entry.name);
        item.type = "button";
        item.append(element("small", new Date(entry.time).toLocaleTimeString()));
        item.addEventListener("click", () => host.openFile(entry.name));
        list.append(item);
      }
    }
    function recordEdit() {
      const state = host.getState();
      if (!state.active) return;
      const key = state.id || state.name;
      const items = timeline.get(key) || [];
      const next = items.filter((entry) => entry.name !== state.active);
      next.unshift({ name: state.active, time: Date.now() });
      timeline.set(key, next.slice(0, 20));
    }

    async function github(actionName, data = {}) {
      return host.api("/api/github/workspace", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...data, action: actionName, token }) });
    }
    const browserDialog = $("#github-browser-dialog");
    function closeConnect() {
      $("#github-token").value = "";
      $("#github-connect-note").textContent = "";
      $("#github-connect-form").hidden = true;
      $("#source-content").hidden = false;
    }
    function connect() {
      if (view !== "source") showView("source");
      $("#github-token").value = "";
      $("#github-connect-note").textContent = "";
      $("#source-content").hidden = true;
      $("#github-connect-form").hidden = false;
      $("#github-token").focus();
    }
    $("#github-connect-close").addEventListener("click", closeConnect);
    $("#github-connect-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const candidate = $("#github-token").value.trim();
      const submit = $("#github-connect-submit");
      submit.disabled = true;
      try {
        const result = await host.api("/api/github/workspace", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "connect", token: candidate }) });
        token = candidate;
        login = result.login;
        closeConnect();
        renderSource();
        host.notify("GitHub connected as " + login + ".");
      } catch (error) { $("#github-connect-note").textContent = error.message; }
      finally { submit.disabled = false; }
    });

    function renderRepositories() {
      const query = $("#github-repo-filter").value.trim().toLowerCase();
      const list = $("#github-repo-list");
      list.replaceChildren();
      for (const repo of repositories.filter((item) => item.name.toLowerCase().includes(query))) {
        const button = element("button", repo.name, repo === selectedRepo ? "selected" : "");
        button.type = "button";
        button.append(element("small", (repo.private ? "Private" : "Public") + (repo.description ? " · " + repo.description : "")));
        button.addEventListener("click", () => selectRepository(repo));
        list.append(button);
      }
      if (!list.children.length) list.append(hint("No matching repositories."));
    }
    async function loadRepositories(more = false) {
      const page = more ? repoPage + 1 : 1;
      $("#github-browser-note").textContent = "Loading repositories…";
      $("#github-repo-more").disabled = true;
      try {
        const result = await github("repositories", { page });
        repositories = more ? repositories.concat(result.repositories) : result.repositories;
        repoPage = page;
        $("#github-repo-more").hidden = !result.hasMore;
        $("#github-browser-note").textContent = "Choose a repository and branch.";
        renderRepositories();
      } catch (error) { $("#github-browser-note").textContent = error.message; }
      finally { $("#github-repo-more").disabled = false; }
    }
    async function selectRepository(repo) {
      selectedRepo = repo;
      const version = ++branchVersion;
      renderRepositories();
      const branch = $("#github-branch");
      branch.replaceChildren(element("option", "Loading…"));
      $("#github-browser-submit").disabled = true;
      try {
        const branches = [];
        for (let page = 1; page <= 100; page++) {
          const result = await github("branches", { repository: repo.name, page });
          if (version !== branchVersion) return;
          branches.push(...result.branches);
          if (!result.hasMore) break;
        }
        const names = [...new Set([repo.defaultBranch, ...branches].filter(Boolean))];
        branch.replaceChildren(...names.map((name) => { const option = element("option", name); option.value = name; return option; }));
        $("#github-browser-submit").disabled = !names.length;
        $("#github-browser-note").textContent = "Ready to " + browserMode + ".";
      } catch (error) {
        if (version === branchVersion) { branch.replaceChildren(); $("#github-browser-note").textContent = error.message; }
      }
    }
    function openBrowser(mode) {
      if (!token) return connect();
      browserMode = mode;
      selectedRepo = null;
      repositories = [];
      branchVersion++;
      $("#github-repo-filter").value = "";
      $("#github-branch").replaceChildren();
      $("#github-browser-submit").disabled = true;
      $("#github-browser-title").textContent = mode === "clone" ? "Clone a repository" : "Link a repository";
      $("#github-browser-description").textContent = mode === "clone"
        ? "Import a branch into a new Hack Code project."
        : "Compare this project with a GitHub branch. Remote files outside the project are preserved.";
      $("#github-browser-submit").textContent = mode === "clone" ? "Clone project" : "Link project";
      browserDialog.showModal();
      loadRepositories();
    }
    $("#github-browser-close").addEventListener("click", () => browserDialog.close());
    $("#github-repo-filter").addEventListener("input", renderRepositories);
    $("#github-repo-more").addEventListener("click", () => loadRepositories(true));
    $("#github-browser-submit").addEventListener("click", async () => {
      const repo = selectedRepo;
      const branch = $("#github-branch").value;
      const state = host.getState();
      if (!repo || !branch || busy) return;
      busy = true;
      $("#github-browser-submit").disabled = true;
      $("#github-browser-note").textContent = "Loading repository files…";
      try {
        const snapshot = await github("snapshot", { repository: repo.name, branch });
        let id = state.id;
        let files = snapshot.files;
        if (browserMode === "clone") {
          id = await host.createProject(repo.name.split("/")[1], files);
        } else {
          if (!id || host.getState().id !== id) throw new Error("Open a cloud project first.");
          const localNames = new Set(host.getState().files.map((file) => file.name));
          files = files.filter((file) => localNames.has(file.name));
        }
        links[id] = { repository: repo.name, branch, head: snapshot.head, baseline: await baseline(files, snapshot.modes) };
        saveLinks();
        message = "";
        browserDialog.close();
        showView(browserMode === "clone" ? "explorer" : "source");
        host.notify((browserMode === "clone" ? "Cloned " : "Linked ") + repo.name +
          (snapshot.skipped.length ? " · " + snapshot.skipped.length + " special files skipped." : "."));
      } catch (error) { $("#github-browser-note").textContent = error.message; }
      finally { busy = false; $("#github-browser-submit").disabled = !selectedRepo; renderSource(); }
    });

    async function pushChanges() {
      if (busy) return;
      const state = host.getState();
      const link = linkFor(state);
      if (!link || !token) return connect();
      if (!message.trim()) return host.notify("Enter a commit message.");
      busy = true;
      try {
        const diff = await changes(state, link);
        if (!diff.length) return host.notify("No changes to push.");
        const old = new Map(link.baseline);
        const modes = Object.fromEntries(link.baseline.map(([name, entry]) => [name, entry.mode]));
        const result = await host.api("/api/publish/github", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ repository: link.repository, branch: link.branch, token, message: message.trim(),
            expectedHead: link.head, modes, files: diff.filter((item) => item.file).map((item) => item.file),
            deletedPaths: diff.filter((item) => item.kind === "D").map((item) => item.name) })
        });
        const nextModes = Object.fromEntries(Array.from(old, ([name, entry]) => [name, entry.mode]));
        links[state.id] = { ...link, head: result.sha || link.head, baseline: await baseline(state.files, nextModes) };
        saveLinks();
        message = "";
        host.notify(result.unchanged ? "GitHub already has these changes." : "Pushed to " + link.branch + ".");
      } catch (error) { host.notify(error.message); }
      finally { busy = false; renderSource(); }
    }
    async function discardChanges() {
      if (busy) return;
      const state = host.getState();
      const link = linkFor(state);
      if (!link || !token) return;
      if (!confirm("Discard all local changes and replace this project with the GitHub branch?")) return;
      busy = true;
      try {
        const original = JSON.stringify(state.files);
        const snapshot = await github("snapshot", { repository: link.repository, branch: link.branch });
        const current = host.getState();
        if (current.id !== state.id || JSON.stringify(current.files) !== original) {
          throw new Error("Project changed while discarding. Try again.");
        }
        host.replaceFiles(snapshot.files);
        links[state.id] = { ...link, head: snapshot.head, baseline: await baseline(snapshot.files, snapshot.modes) };
        saveLinks();
        host.notify("Local changes discarded.");
      } catch (error) { host.notify(error.message); }
      finally { busy = false; renderSource(); }
    }
    async function pullChanges() {
      if (busy) return;
      const state = host.getState();
      const link = linkFor(state);
      if (!link || !token) return connect();
      busy = true;
      try {
        if ((await changes(state, link)).length) throw new Error("Push or discard local changes before pulling.");
        const snapshot = await github("snapshot", { repository: link.repository, branch: link.branch });
        const current = host.getState();
        if (current.id !== state.id || (await changes(current, link)).length) throw new Error("Project changed while pulling.");
        if (snapshot.head === link.head) return host.notify("Already up to date.");
        host.replaceFiles(snapshot.files);
        links[state.id] = { ...link, head: snapshot.head, baseline: await baseline(snapshot.files, snapshot.modes) };
        saveLinks();
        host.notify("Pulled the latest branch.");
      } catch (error) { host.notify(error.message); }
      finally { busy = false; renderSource(); }
    }
    async function renderSource() {
      if (view !== "source") return;
      const version = ++sourceVersion;
      const content = $("#source-content");
      const state = host.getState();
      const link = linkFor(state);
      content.replaceChildren();
      content.append(element("div", "GitHub", "source-title"), hint(token ? "Connected as " + login : "Connect to browse and publish repositories."));
      if (!token) content.append(action("Connect GitHub", connect, true));
      else content.append(action("Disconnect GitHub", () => { token = ""; login = ""; renderSource(); }));
      if (token) {
        content.append(action("Clone repository", () => openBrowser("clone")));
        if (!link && state.id) content.append(action("Link current project", () => openBrowser("link")));
      }
      if (!link) {
        content.append(hint("Clone a repository or link this project to a branch."));
        content.append(action("Publish project", () => host.openPublish()));
        return;
      }
      const block = element("div", undefined, "source-block");
      block.append(element("div", link.repository, "source-title"), hint("Branch · " + link.branch));
      block.append(action("Pull latest", pullChanges, false, !token || busy));
      const unlink = action("Unlink project", () => {
        if (!confirm("Remove the GitHub link for this project? Local files will stay.")) return;
        delete links[state.id]; saveLinks(); message = ""; renderSource();
      });
      block.append(unlink);
      content.append(block);
      const changeBlock = element("div", undefined, "source-block");
      const input = element("input", undefined, "source-message");
      input.placeholder = "Commit message";
      input.setAttribute("aria-label", "Commit message");
      input.value = message;
      input.addEventListener("input", () => { message = input.value; });
      const push = action("Commit and push", pushChanges, true, !token || busy);
      const heading = element("div", "Changes", "change-heading");
      const list = element("div");
      changeBlock.append(input, push, heading, list);
      content.append(changeBlock);
      const diff = await changes(state, link);
      if (version !== sourceVersion || view !== "source") return;
      heading.textContent = "Changes · " + diff.length;
      if (!diff.length) list.append(hint("Working tree is clean."));
      for (const item of diff) {
        const row = element("div", undefined, "change-row");
        if (item.kind !== "D") {
          const file = element("button", item.name, "change-file");
          file.type = "button";
          file.addEventListener("click", () => host.openFile(item.name));
          row.append(file);
        } else row.append(element("span", item.name));
        row.append(element("b", item.kind, item.kind === "A" ? "added" : item.kind === "D" ? "deleted" : ""));
        list.append(row);
      }
      if (diff.length && token) changeBlock.append(action("Discard local changes", discardChanges, false, busy));
    }
    function refresh() {
      renderOutline();
      renderTimeline();
      if (view === "search") renderSearch();
      if (view === "source") {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(renderSource, 180);
      }
    }
    $("#source-refresh").addEventListener("click", renderSource);
    $("#code-editor").addEventListener("input", () => { recordEdit(); refresh(); });
    document.querySelector('.sidebar-mobile-tabs [data-view="explorer"]').classList.add("active");
    return { refresh, showView };
  }
  globalThis.HackWorkspaceUI = { init };
})();
