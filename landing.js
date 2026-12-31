"use strict";

const grid = document.querySelector("#language-grid");
const toggle = document.querySelector("#language-toggle");
const languages = globalThis.HackLanguages || [];
let expanded = false;

function renderLanguages() {
  grid.replaceChildren();
  for (const language of languages.slice(0, expanded ? languages.length : 12)) {
    const card = document.createElement("div");
    card.className = "language-card";
    const icon = document.createElement("img");
    icon.src = "/assets/languages/" + language.icon + ".svg";
    icon.alt = "";
    icon.loading = expanded ? "lazy" : "eager";
    const details = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = language.name;
    const extension = document.createElement("span");
    extension.textContent = language.extensions.slice(0, 2).map((item) => "." + item).join("  ");
    details.append(name, extension);
    card.append(icon, details);
    grid.append(card);
  }
  toggle.textContent = expanded ? "Show fewer" : "Show all " + languages.length + " types";
  toggle.setAttribute("aria-expanded", String(expanded));
}
toggle.addEventListener("click", () => {
  expanded = !expanded;
  renderLanguages();
});
renderLanguages();

const examples = {
  js: {
    name: "main.js", language: "JavaScript",
    lines: [
      'const project = {',
      '  name: "Hello, Hack Club",',
      '  tools: ["editor", "Hackatime"],',
      '};',
      '',
      'function build(idea) {',
      '  return "Made with " + idea.name;',
      '}',
      '',
      'console.log(build(project));'
    ]
  },
  css: {
    name: "styles.css", language: "CSS",
    lines: [
      ':root {',
      '  --accent: #ed4055;',
      '  --paper: #f8f7f4;',
      '}',
      '',
      '.workspace {',
      '  display: grid;',
      '  gap: 16px;',
      '  color: var(--accent);',
      '}'
    ]
  },
  md: {
    name: "README.md", language: "Markdown",
    lines: [
      '# Hello, Hack Club',
      '',
      'A little project built with Hack Code.',
      '',
      '## Getting started',
      '',
      '- Open main.js',
      '- Make something cool',
      '- Save your work'
    ]
  }
};
const keywords = new Set(["const", "let", "function", "return", "import", "export", "from", "true", "false"]);
function appendHighlighted(parent, line, language) {
  if (language === "Markdown") {
    const span = document.createElement("span");
    span.className = line.startsWith("#") ? "token-fn" : "";
    span.textContent = line;
    parent.append(span);
    return;
  }
  const pattern = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/.*|\b[A-Za-z_$][\w$]*\b|\b\d+\b)/g;
  let last = 0;
  for (const match of line.matchAll(pattern)) {
    parent.append(document.createTextNode(line.slice(last, match.index)));
    const word = match[0];
    const span = document.createElement("span");
    if (word.startsWith('"') || word.startsWith("'")) span.className = "token-string";
    else if (word.startsWith("//")) span.className = "token-comment";
    else if (keywords.has(word)) span.className = "token-key";
    else if (/^\d/.test(word)) span.className = "token-number";
    else if (line.slice(match.index + word.length).startsWith("(")) span.className = "token-fn";
    span.textContent = word;
    parent.append(span);
    last = match.index + word.length;
  }
  parent.append(document.createTextNode(line.slice(last)));
}
function showExample(key) {
  const example = examples[key];
  if (!example) return;
  document.querySelectorAll("[data-demo-file]").forEach((button) => {
    const active = button.dataset.demoFile === key;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  document.querySelector("#demo-filename").textContent = example.name;
  document.querySelector("#demo-language").textContent = example.language;
  const code = document.querySelector("#demo-code");
  code.replaceChildren();
  example.lines.forEach((line, index) => {
    const row = document.createElement("div");
    row.className = "code-line";
    const number = document.createElement("span");
    number.className = "line-no";
    number.textContent = String(index + 1);
    number.setAttribute("aria-hidden", "true");
    const content = document.createElement("span");
    appendHighlighted(content, line, example.language);
    row.append(number, content);
    code.append(row);
  });
}
document.querySelectorAll("[data-demo-file]").forEach((button) => {
  button.addEventListener("click", () => showExample(button.dataset.demoFile));
});
showExample("js");

const menu = document.querySelector(".menu-toggle");
const nav = document.querySelector("#site-nav");
function closeMenu() {
  menu.setAttribute("aria-expanded", "false");
  menu.setAttribute("aria-label", "Open navigation");
  nav.classList.remove("is-open");
}
menu.addEventListener("click", () => {
  const open = menu.getAttribute("aria-expanded") !== "true";
  if (!open) return closeMenu();
  menu.setAttribute("aria-expanded", "true");
  menu.setAttribute("aria-label", "Close navigation");
  nav.classList.add("is-open");
});
nav.addEventListener("click", (event) => { if (event.target.closest("a")) closeMenu(); });
document.addEventListener("keydown", (event) => { if (event.key === "Escape") closeMenu(); });
document.addEventListener("click", (event) => {
  if (!nav.contains(event.target) && !menu.contains(event.target)) closeMenu();
});

fetch("/api/me").then((response) => response.json()).then(({ user }) => {
  if (!user) return;
  document.querySelectorAll("[data-editor-link]").forEach((link) => {
    link.href = "/editor/";
    link.querySelector(".cta-label").textContent = link.dataset.signedInLabel;
  });
  document.querySelector("#landing-sign-out").hidden = false;
}).catch(() => {});

document.querySelector("#landing-sign-out").addEventListener("click", async () => {
  const response = await fetch("/auth/logout", { method: "POST" }).catch(() => null);
  if (response?.ok) location.replace("/");
});

fetch("/api/downloads").then((response) => response.json()).then(({ downloads }) => {
  document.querySelectorAll(".download-link").forEach((link) => {
    const url = downloads[link.dataset.platform];
    if (url) {
      link.href = url;
      link.removeAttribute("aria-disabled");
      link.textContent = "Download app →";
    } else {
      link.textContent = "Build pending";
    }
  });
}).catch(() => {
  document.querySelectorAll(".download-link").forEach((link) => { link.textContent = "Unavailable offline"; });
});
