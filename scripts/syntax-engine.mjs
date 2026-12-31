import { createJavaScriptRegexEngine } from "@shikijs/engine-javascript";
import { createTokenizer } from "./syntax-runtime.mjs";

const fastTokenize = createTokenizer(() => createJavaScriptRegexEngine());
const fallbackIds = new Set();
let fallback;

export async function tokenize(source, id) {
  if (!fallbackIds.has(id)) {
    try { return await fastTokenize(source, id); }
    catch {
      fallbackIds.add(id);
    }
  }
  // Most languages use native JavaScript regexes. Load the forgiving grammar engine only when needed.
  if (!fallback) fallback = import("/syntax/compat.js");
  return (await fallback).tokenize(source, id);
}
