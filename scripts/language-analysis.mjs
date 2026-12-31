import { adderParse } from "@gcu/adder/parse";
const isPython = (name) => /\.py$/i.test(name);
function pythonDiagnostic(source) {
  try { adderParse(source); return []; }
  catch (error) {
    const line = Math.max(1, Number(String(error.message).match(/line (\d+)/)?.[1] || 1));
    const lines = source.split("\n");
    const start = lines.slice(0, line - 1).reduce((n, value) => n + value.length + 1, 0);
    return [{ start, length: Math.max(1, (lines[line - 1] || "").length), line, column: 1, message: error.message }];
  }
}
self.onmessage = async ({ data }) => {
  const { id, action, name, offset = 0 } = data;
  try {
    const source = data.files.find((file) => file.name === name)?.content || "";
    let result = [];
    if (/\.(?:css|scss|less|html?|json)$/i.test(name)) {
      const { webLanguage } = await import("./language-web.mjs");
      result = await webLanguage(action, name, source, offset);
    } else if (isPython(name)) {
      if (action === "diagnostics") result = pythonDiagnostic(source);
      else if (action === "completions") {
        const words = "and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield print input len range str int float list dict set tuple enumerate zip sum min max sorted open".split(" ");
        result = [...new Set([...words, ...(source.match(/[A-Za-z_]\w*/g) || [])])];
      }
    } else if (/\.(?:[cm]?[jt]sx?)$/i.test(name)) {
      const { analyzeTypeScript } = await import("./language-typescript.mjs");
      result = await analyzeTypeScript(action, name, offset, data.files);
    }
    self.postMessage({ id, result });
  } catch (error) { self.postMessage({ id, error: String(error.message || error) }); }
};
