import { TextDocument } from "vscode-languageserver-textdocument";
import { getCSSLanguageService, getSCSSLanguageService, getLESSLanguageService } from "vscode-css-languageservice";
import { getLanguageService as getHTMLLanguageService } from "vscode-html-languageservice";
import { getLanguageService as getJSONLanguageService } from "vscode-json-languageservice";
const css = getCSSLanguageService(), scss = getSCSSLanguageService(), less = getLESSLanguageService();
const html = getHTMLLanguageService(), json = getJSONLanguageService({});
export async function webLanguage(action, name, source, offset) {
  const ext = name.split(".").pop().toLowerCase();
  const language = ext === "css" ? css : ext === "scss" ? scss : ext === "less" ? less
    : ext === "json" ? json : html;
  const doc = TextDocument.create("file:///workspace/" + name, ext, 1, source);
  const tree = language === html ? html.parseHTMLDocument(doc)
    : language === json ? json.parseJSONDocument(doc) : language.parseStylesheet(doc);
  if (action === "completions") {
    const position = doc.positionAt(offset);
    const list = language === html ? html.doComplete(doc, position, tree)
      : await language.doComplete(doc, position, tree);
    return (list?.items || []).map((item) => typeof item.label === "string" ? item.label : item.label.label);
  }
  if (action !== "diagnostics" || language === html) return [];
  const diagnostics = await language.doValidation(doc, tree);
  return diagnostics.map((item) => {
    const start = doc.offsetAt(item.range.start), end = doc.offsetAt(item.range.end);
    return { start, length: Math.max(1, end - start), line: item.range.start.line + 1,
      column: item.range.start.character + 1, message: item.message,
      severity: item.severity === 2 ? "warning" : "error" };
  });
}
