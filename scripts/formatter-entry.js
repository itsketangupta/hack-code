import * as prettier from "prettier/standalone";
import * as babel from "prettier/plugins/babel";
import * as typescript from "prettier/plugins/typescript";
import * as estree from "prettier/plugins/estree";
import * as html from "prettier/plugins/html";
import * as postcss from "prettier/plugins/postcss";
import * as markdown from "prettier/plugins/markdown";
import * as yaml from "prettier/plugins/yaml";
import * as graphql from "prettier/plugins/graphql";

const parsers = {
  js: "babel", mjs: "babel", cjs: "babel", jsx: "babel", ts: "typescript", tsx: "typescript",
  mts: "typescript", cts: "typescript", json: "json", jsonc: "json", html: "html", htm: "html",
  css: "css", scss: "scss", less: "less", md: "markdown", markdown: "markdown", mdx: "mdx",
  yaml: "yaml", yml: "yaml", graphql: "graphql", gql: "graphql"
};

export function supports(name) {
  return Boolean(parsers[name.split(".").pop().toLowerCase()]);
}

export function format(name, source, indent) {
  const parser = parsers[name.split(".").pop().toLowerCase()];
  if (!parser) throw new Error("Formatting is unavailable for this file type.");
  return prettier.format(source, {
    parser, tabWidth: indent, plugins: [babel, typescript, estree, html, postcss, markdown, yaml, graphql]
  });
}
