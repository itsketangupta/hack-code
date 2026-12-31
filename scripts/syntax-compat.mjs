import { createJavaScriptRegexEngine } from "@shikijs/engine-javascript";
import { createTokenizer } from "./syntax-runtime.mjs";

export const tokenize = createTokenizer(() => createJavaScriptRegexEngine({ forgiving: true }));
