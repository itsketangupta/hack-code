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
    icon.src = `/assets/languages/${language.icon}.svg`;
    icon.alt = "";
    icon.loading = expanded ? "lazy" : "eager";
    const details = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = language.name;
    const extension = document.createElement("span");
    extension.textContent = language.extensions.slice(0, 2).map((item) => `.${item}`).join("  ");
    details.append(name, extension);
    card.append(icon, details);
    grid.append(card);
  }
  toggle.textContent = expanded ? "Show fewer" : `Show all ${languages.length} types`;
  toggle.setAttribute("aria-expanded", String(expanded));
}

toggle.addEventListener("click", () => {
  expanded = !expanded;
  renderLanguages();
});
renderLanguages();

fetch("/api/me").then((response) => response.json()).then(({ user }) => {
  if (!user) return;
  document.querySelectorAll("[data-editor-link]").forEach((link) => {
    link.href = "/editor/";
    link.firstChild.textContent = link.dataset.signedInLabel + " ";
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
