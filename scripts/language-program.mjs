import { adder } from "@gcu/adder/bundled";
const { run, registerModule } = adder;
import Interpreter from "js-interpreter";
const emit = (type, text) => self.postMessage({ type, text: String(text).replace(/\n$/, "") });
async function python(data) {
  const lines = data.stdin ? data.stdin.split(/\r?\n/) : [];
  const options = { engine: "tree", host: false, remote: false,
    stdout: (text) => emit("stdout", text), stderr: (text) => emit("stderr", text),
    stdin: () => lines.length ? lines.shift() : null };
  const files = new Map(data.files.filter((f) => f.encoding !== "base64").map((f) => [f.name, f.content]));
  const loaded = new Map(), loading = new Set();
  async function load(name) {
    if (loaded.has(name)) return loaded.get(name);
    if (loading.has(name)) throw new Error("Circular project import: " + name);
    if (!files.has(name)) return {};
    loading.add(name);
    const source = files.get(name);
    for (const match of source.matchAll(/^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/gm)) {
      const module = match[1] || match[2];
      const target = module.replace(/\./g, "/") + ".py";
      const dir = name.includes("/") ? name.slice(0, name.lastIndexOf("/") + 1) : "";
      const found = files.has(dir + target) ? dir + target : target;
      if (files.has(found)) registerModule(module, await load(found));
    }
    const scope = await run(source, options);
    loaded.set(name, scope);
    loading.delete(name);
    return scope;
  }
  await load(data.name);
}
async function javascript(data) {
  const ts = (await import("typescript")).default;
  const code = ts.transpileModule(data.code, { compilerOptions: { target: ts.ScriptTarget.ES5, module: ts.ModuleKind.None } }).outputText;
  const interpreter = new Interpreter(code, (machine, global) => {
    const log = machine.createNativeFunction((...args) => emit("stdout", args.map((v) => {
      if (v && typeof v === "object") { try { return JSON.stringify(machine.pseudoToNative(v)); } catch {} }
      return String(v);
    }).join(" ")));
    const console = machine.createObject(machine.OBJECT);
    machine.setProperty(console, "log", log);
    machine.setProperty(console, "error", log);
    machine.setProperty(console, "warn", log);
    machine.setProperty(global, "console", console);
    machine.setProperty(global, "print", log);
  });
  interpreter.run();
}
self.onmessage = async ({ data }) => {
  if (data.type !== "run") return;
  try {
    if (data.language === "python") await python(data);
    else if (data.language === "lua") (await import("./language-lua.mjs")).runLua(data, emit);
    else await javascript(data);
    self.postMessage({ type: "done", code: 0 });
  } catch (error) {
    emit("stderr", error.stack || error.message || error);
    self.postMessage({ type: "done", code: 1 });
  }
};
