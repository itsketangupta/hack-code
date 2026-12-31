"use strict";

const CACHE_NAME = "hack-code-shell-v22";
const LANGUAGE_ICON_NAMES = [
  "bash", "c", "cplusplus", "csharp", "css3", "dart", "docker", "file", "figma", "git", "github", "go",
  "html5", "image", "java", "javascript", "json", "kotlin", "markdown", "mongodb", "nodejs", "php", "python",
  "react", "ruby", "rust", "svelte", "swift", "tailwindcss", "text", "typescript", "vscode", "vuejs", "xml", "yaml", "sql"
];
const APP_SHELL = [
  "/", "/landing.css", "/landing.js", "/styles.css", "/workspace.css", "/workspace-ui.js", "/app.js", "/languages.js", "/language-resolver.js", "/highlight.js", "/manifest.json", "/icon.svg",
  "/language-tools.css", "/language-tools.js", "/tools-panel.css", "/tools-panel.js", "/syntax-colors.css", "/assets/landing/ribbon.webp",
  ...LANGUAGE_ICON_NAMES.map((name) => `/assets/languages/${name}.svg`)
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET" || new URL(event.request.url).origin !== self.location.origin) return;
  const pathname = new URL(event.request.url).pathname;
  if (event.request.mode === "navigate") {
    event.respondWith(fetch(event.request).catch(async () => {
      if (pathname !== "/") return Response.redirect(new URL("/", self.location.origin), 303);
      return (await caches.match("/")) || Response.error();
    }));
    return;
  }
  const onDemand = pathname === "/formatter.js" || pathname === "/syntax/engine.js" || pathname === "/syntax/compat.js" || pathname.startsWith("/syntax/") || pathname.startsWith("/assets/languages/");
  event.respondWith(caches.match(event.request).then(async (cached) => {
    if (cached) return cached;
    const response = await fetch(event.request);
    if (onDemand && response.ok) {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(event.request, response.clone());
    }
    return response;
  }));
});
