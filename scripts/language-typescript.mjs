import ts from "typescript";
let service, files = new Map(), libraries;
const root = "/workspace/";
const pathFor = (name) => root + name;
const isTS = (name) => /\.(?:[cm]?[jt]sx?|json)$/i.test(name);
const options = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler, allowJs: true, checkJs: true,
  jsx: ts.JsxEmit.ReactJSX, resolveJsonModule: true, noEmit: true, allowNonTsExtensions: true };
let initializing;
async function initialize() {
  if (initializing) return initializing;
  initializing = initializeService();
  return initializing;
}
async function initializeService() {
  if (service) return;
  libraries = await fetch("/language-runtime/typescript-libs.json").then((response) => {
    if (!response.ok) throw new Error("TypeScript libraries could not load.");
    return response.json();
  });
  const read = (name) => files.get(name) ?? (name.startsWith("/lib/") ? libraries[name.slice(5)] : undefined);
  const host = {
    getScriptFileNames: () => [...files.keys()],
    getScriptVersion: (name) => String(files.get(name) || ""),
    getScriptSnapshot: (name) => { const content = read(name); return content === undefined ? undefined : ts.ScriptSnapshot.fromString(content); },
    getCurrentDirectory: () => "/workspace",
    getCompilationSettings: () => options,
    getDefaultLibFileName: () => "/lib/lib.es2022.full.d.ts",
    fileExists: (name) => read(name) !== undefined,
    readFile: read,
    directoryExists: (name) => name === "/lib" || name === "/workspace" || [...files.keys()].some((file) => file.startsWith(name + "/")),
    getDirectories: () => [],
    readDirectory: () => [],
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n"
  };
  service = ts.createLanguageService(host);
}

export async function analyzeTypeScript(action, name, offset, projectFiles) {
  await initialize();
  files = new Map(projectFiles.filter((file) => file.encoding !== "base64" && isTS(file.name))
    .map((file) => [pathFor(file.name), file.content]));
  const file = pathFor(name);
  if (action === "diagnostics") {
    return [...service.getSyntacticDiagnostics(file), ...service.getSemanticDiagnostics(file)].slice(0, 100).map((d) => {
      const position = d.file?.getLineAndCharacterOfPosition(d.start || 0) || { line: 0, character: 0 };
      return { start: d.start || 0, length: d.length || 1, line: position.line + 1, column: position.character + 1,
        message: ts.flattenDiagnosticMessageText(d.messageText, "\n"), severity: d.category === ts.DiagnosticCategory.Warning ? "warning" : "error" };
    });
  }
  if (action === "completions") return (service.getCompletionsAtPosition(file, offset, {})?.entries || []).map((item) => item.name).slice(0, 500);
  if (action === "hover") {
    const info = service.getQuickInfoAtPosition(file, offset);
    return info ? [{ text: ts.displayPartsToString(info.displayParts),
      documentation: ts.displayPartsToString(info.documentation) }] : [];
  }
  if (action === "definitions") return (service.getDefinitionAtPosition(file, offset) || []).filter((item) => item.fileName.startsWith(root))
    .map((item) => ({ name: item.fileName.slice(root.length), start: item.textSpan.start, length: item.textSpan.length }));
  return [];
}
