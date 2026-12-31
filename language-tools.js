(function () {
  "use strict";
  function init({ getState, onProblems }) {
    let worker, nextId = 0, timer = 0, revision = 0, lastActive;
    const pending = new Map();
    const supported = (name) => /\.(?:[cm]?[jt]sx?|py|json|css|scss|less|html?)$/i.test(name || "");
    function stop() {
      worker?.terminate();
      worker = null;
      for (const item of pending.values()) { clearTimeout(item.timeout); item.reject(new Error("Language service stopped.")); }
      pending.clear();
    }
    function request(action, name, offset = 0) {
      if (!supported(name)) return Promise.resolve([]);
      if (!worker) {
        worker = new Worker("/language-runtime/analysis.js", { type: "module" });
        worker.onmessage = ({ data }) => {
          const item = pending.get(data.id);
          if (!item) return;
          clearTimeout(item.timeout);
          pending.delete(data.id);
          if (data.error) item.reject(new Error(data.error));
          else item.resolve(data.result);
        };
        worker.onerror = stop;
      }
      const id = ++nextId;
      const state = getState();
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => { pending.delete(id); reject(new Error("Language service timed out.")); }, 30000);
        pending.set(id, { resolve, reject, timeout });
        worker.postMessage({ id, action, name, offset, files: state.files.filter((file) => file.encoding !== "base64") });
      });
    }
    function refresh() {
      const version = ++revision;
      clearTimeout(timer);
      const { active } = getState();
      if (active !== lastActive) { lastActive = active; onProblems(active, []); }
      if (!supported(active)) { onProblems(active, []); return; }
      timer = setTimeout(async () => {
        try {
          const result = await request("diagnostics", active);
          if (version === revision && getState().active === active) onProblems(active, result);
        } catch {
          if (version === revision) onProblems(active, []);
        }
      }, 700);
    }
    return { request, refresh, supported };
  }
  window.HackLanguageTools = { init };
})();
