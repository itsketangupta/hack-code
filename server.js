"use strict";

const http = require("node:http");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { publishToGitHub } = require("./github-publish");
const { githubWorkspace } = require("./github-workspace");

const APP_DIR = __dirname;
const STATIC_FILES = new Map([
  ["/", ["landing.html", "text/html; charset=utf-8"]],
  ["/landing.css", ["landing.css", "text/css; charset=utf-8"]],
  ["/landing.js", ["landing.js", "text/javascript; charset=utf-8"]],
  ["/assets/landing/ribbon.webp", ["assets/landing/ribbon.webp", "image/webp"]],
  ["/editor", ["index.html", "text/html; charset=utf-8"]],
  ["/editor/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/formatter.js", ["formatter.js", "text/javascript; charset=utf-8"]],
  ["/languages.js", ["languages.js", "text/javascript; charset=utf-8"]],
  ["/language-resolver.js", ["language-resolver.js", "text/javascript; charset=utf-8"]],
  ["/highlight.js", ["highlight.js", "text/javascript; charset=utf-8"]],
  ["/syntax-colors.css", ["syntax-colors.css", "text/css; charset=utf-8"]],
  ["/syntax/engine.js", ["syntax/engine.js", "text/javascript; charset=utf-8"]],
  ["/syntax/compat.js", ["syntax/compat.js", "text/javascript; charset=utf-8"]],
  ["/syntax/manifest.json", ["syntax/manifest.json", "application/json; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/error-page.css", ["error-page.css", "text/css; charset=utf-8"]],
  ["/tools-panel.css", ["tools-panel.css", "text/css; charset=utf-8"]],
  ["/language-tools.css", ["language-tools.css", "text/css; charset=utf-8"]],
  ["/language-tools.js", ["language-tools.js", "text/javascript; charset=utf-8"]],
  ["/tools-panel.js", ["tools-panel.js", "text/javascript; charset=utf-8"]],
  ["/workspace.css", ["workspace.css", "text/css; charset=utf-8"]],
  ["/workspace-ui.js", ["workspace-ui.js", "text/javascript; charset=utf-8"]],
  ["/manifest.json", ["manifest.json", "application/manifest+json; charset=utf-8"]],
  ["/service-worker.js", ["service-worker.js", "text/javascript; charset=utf-8"]],
  ["/icon.svg", ["icon.svg", "image/svg+xml"]]
]);
const DOWNLOADS = new Map([
  ["windows", "HackCode-Windows.exe"],
  ["macos", "HackCode-macOS.dmg"],
  ["android", "HackCode-Android.apk"]
]);
const HACKCLUB_ISSUER = "https://auth.hackclub.com";
const HACKATIME_ORIGIN = "https://hackatime.hackclub.com";
const SESSION_COOKIE = "hack_code_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const MAX_FILE_BYTES = 600 * 1024;
const MAX_PROJECT_BYTES = 3 * 1024 * 1024;
const MAX_FILES_PER_PROJECT = 500;
const MAX_FOLDERS_PER_PROJECT = 500;
const MAX_PROJECTS_PER_USER = 50;

loadDotEnv();

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function loadDotEnv() {
  const filename = path.join(APP_DIR, ".env");
  if (!fsSync.existsSync(filename)) return;
  const content = fsSync.readFileSync(filename, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)?\s*$/);
    if (!match || Object.prototype.hasOwnProperty.call(process.env, match[1])) continue;
    let value = (match[2] || "").trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, "").trim();
    }
    process.env[match[1]] = value;
  }
}

function buildConfig(overrides = {}) {
  const appOrigin = overrides.appOrigin || process.env.APP_ORIGIN || "http://localhost:4173";
  let parsedOrigin;
  try {
    parsedOrigin = new URL(appOrigin);
  } catch {
    throw new Error("APP_ORIGIN must be a complete HTTP(S) origin, such as http://localhost:4173.");
  }
  if (!["http:", "https:"].includes(parsedOrigin.protocol) || parsedOrigin.pathname !== "/" || parsedOrigin.search || parsedOrigin.hash) {
    throw new Error("APP_ORIGIN must be an origin only, without a path, query, or fragment.");
  }
  if ((overrides.nodeEnv || process.env.NODE_ENV) === "production" && parsedOrigin.protocol !== "https:") {
    throw new Error("Production APP_ORIGIN must use HTTPS.");
  }
  return {
    appOrigin: parsedOrigin.origin,
    host: overrides.host || process.env.HOST || "127.0.0.1",
    port: Number(overrides.port ?? process.env.PORT ?? 4173),
    dataDir: path.resolve(overrides.dataDir || process.env.DATA_DIR || path.join(APP_DIR, "data")),
    sessionSecret: overrides.sessionSecret || process.env.SESSION_SECRET || "",
    hackclubClientId: overrides.hackclubClientId || process.env.HACKCLUB_CLIENT_ID || "",
    hackclubClientSecret: overrides.hackclubClientSecret || process.env.HACKCLUB_CLIENT_SECRET || "",
    hackatimeClientId: overrides.hackatimeClientId || process.env.HACKATIME_CLIENT_ID || "",
    hackatimeClientSecret: overrides.hackatimeClientSecret || process.env.HACKATIME_CLIENT_SECRET || "",
    nodeEnv: overrides.nodeEnv || process.env.NODE_ENV || "development"
  };
}

function loadOrCreateSecret(dataDir, configuredSecret) {
  if (configuredSecret) return configuredSecret;
  const secretPath = path.join(dataDir, "server.secret");
  try {
    return fsSync.readFileSync(secretPath, "utf8").trim();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  fsSync.mkdirSync(dataDir, { recursive: true });
  const secret = crypto.randomBytes(48).toString("base64url");
  try {
    fsSync.writeFileSync(secretPath, secret, { encoding: "utf8", flag: "wx", mode: 0o600 });
    return secret;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    return fsSync.readFileSync(secretPath, "utf8").trim();
  }
}

function setSecurityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https://cachet.hackclub.com https://l4-bucket.dunkirk.sh; " +
    "connect-src 'self' https://auth.hackclub.com https://hackatime.hackclub.com; " +
    "object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self' https://auth.hackclub.com https://hackatime.hackclub.com; " +
    "manifest-src 'self'; worker-src 'self'"
  );
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function sendHtml(res, status, title, message, config) {
  const safeTitle = escapeHtml(title);
  const safeMessage = escapeHtml(message);
  const body = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${safeTitle} · Hack Code</title>
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/error-page.css">
</head>
<body>
  <main class="error-card">
    <div class="error-brand"><img src="/icon.svg" alt=""> Hack Code</div>
    <h1>${safeTitle}</h1>
    <p>${safeMessage}</p>
    <a href="${escapeHtml(config.appOrigin)}/">Return to Hack Code</a>
  </main>
</body>
</html>`;
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store" });
  res.end(body);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function redirect(res, destination, status = 303) {
  res.writeHead(status, { Location: destination, "Cache-Control": "no-store" });
  res.end();
}

function parseCookies(header = "") {
  const cookies = new Map();
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator <= 0) continue;
    cookies.set(part.slice(0, separator).trim(), part.slice(separator + 1).trim());
  }
  return cookies;
}

function cookieOptions(config, maxAge = SESSION_TTL_MS / 1000) {
  const secure = new URL(config.appOrigin).protocol === "https:" ? "; Secure" : "";
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function timingSafeEqualText(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function sessionCookie(config, id) {
  const secure = new URL(config.appOrigin).protocol === "https:" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}${secure}`;
}

function makeDefaultUserData(user) {
  return { version: 1, user, projects: [], hackatime: null };
}

function userFileId(subject) {
  return crypto.createHash("sha256").update(subject).digest("hex");
}

function safeProjectName(value) {
  if (typeof value !== "string") throw new HttpError(400, "Project name must be text.");
  const name = value.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").slice(0, 48);
  if (!name) throw new HttpError(400, "Project name cannot be empty.");
  return name;
}

function safeFileName(value) {
  if (typeof value !== "string") throw new HttpError(400, "File name must be text.");
  const name = value.trim().replace(/\\/g, "/");
  const segments = name.split("/");
  if (!name || name.length > 200 || name.startsWith("/") || segments.some((segment) => !segment || segment === "." || segment === "..")) {
    throw new HttpError(400, "Use a safe relative file path.");
  }
  if (segments.some((segment) => /[\u0000-\u001f:*?"<>|]/.test(segment))) {
    throw new HttpError(400, "File path contains unsupported characters.");
  }
  return segments.join("/");
}

function validateFiles(value, existingFiles = []) {
  if (!Array.isArray(value) || value.length > MAX_FILES_PER_PROJECT) {
    throw new HttpError(400, `A project can contain up to ${MAX_FILES_PER_PROJECT} files.`);
  }
  const existingByName = new Map(existingFiles.map((file) => [file.name.toLowerCase(), file.id]));
  const seen = new Set();
  let totalBytes = 0;
  const files = value.map((file) => {
    if (!file || typeof file !== "object" || typeof file.content !== "string") {
      throw new HttpError(400, "Each file needs a name and text content.");
    }
    const name = safeFileName(file.name);
    const normalized = name.toLowerCase();
    if (seen.has(normalized)) throw new HttpError(400, `The project contains duplicate file path: ${name}`);
    seen.add(normalized);
    if (file.encoding !== undefined && file.encoding !== "base64") {
      throw new HttpError(400, "Unsupported file encoding.");
    }
    if (file.encoding === "base64" && Buffer.from(file.content, "base64").toString("base64") !== file.content) {
      throw new HttpError(400, "Invalid binary file content.");
    }
    const bytes = file.encoding === "base64" ? Buffer.byteLength(file.content, "base64") : Buffer.byteLength(file.content, "utf8");
    if (bytes > MAX_FILE_BYTES) throw new HttpError(413, `${name} exceeds the 600 KiB per-file limit.`);
    totalBytes += bytes;
    if (totalBytes > MAX_PROJECT_BYTES) throw new HttpError(413, "A project's files cannot exceed 3 MiB total.");
    return { id: existingByName.get(normalized) || crypto.randomUUID(), name, content: file.content,
      ...(file.encoding === "base64" ? { encoding: "base64" } : {}) };
  });
  const fileNames = new Set(files.map((file) => file.name.toLowerCase()));
  for (const file of files) {
    const segments = file.name.toLowerCase().split("/");
    for (let index = 1; index < segments.length; index += 1) {
      const parent = segments.slice(0, index).join("/");
      if (fileNames.has(parent)) throw new HttpError(400, `A file cannot also contain another file: ${parent}`);
    }
  }
  return files;
}

function validateFolders(value, files = []) {
  if (!Array.isArray(value) || value.length > MAX_FOLDERS_PER_PROJECT) {
    throw new HttpError(400, `A project can contain up to ${MAX_FOLDERS_PER_PROJECT} folders.`);
  }
  const fileNames = new Set(files.map((file) => file.name.toLowerCase()));
  const folders = new Map();
  for (const valuePath of value) {
    const name = safeFileName(valuePath);
    const normalized = name.toLowerCase();
    if (folders.has(normalized)) throw new HttpError(400, `The project contains duplicate folder path: ${name}`);
    if (fileNames.has(normalized)) throw new HttpError(400, `A file cannot also be a folder: ${name}`);
    folders.set(normalized, name);
    const segments = name.split("/");
    for (let index = 1; index < segments.length; index += 1) {
      const parent = segments.slice(0, index).join("/");
      const normalizedParent = parent.toLowerCase();
      if (fileNames.has(normalizedParent)) throw new HttpError(400, `A file cannot contain a folder: ${parent}`);
      if (!folders.has(normalizedParent)) folders.set(normalizedParent, parent);
    }
  }
  if (folders.size > MAX_FOLDERS_PER_PROJECT) {
    throw new HttpError(400, `A project can contain up to ${MAX_FOLDERS_PER_PROJECT} folders.`);
  }
  return Array.from(folders.values()).sort((a, b) => a.localeCompare(b));
}

function encryptSecret(value, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return {
    iv: iv.toString("base64url"),
    tag: cipher.getAuthTag().toString("base64url"),
    value: encrypted.toString("base64url")
  };
}

function decryptSecret(record, key) {
  if (!record || typeof record.iv !== "string" || typeof record.tag !== "string" || typeof record.value !== "string") {
    throw new Error("Stored credential data is invalid.");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(record.iv, "base64url"));
  decipher.setAuthTag(Buffer.from(record.tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(record.value, "base64url")),
    decipher.final()
  ]).toString("utf8");
}

async function readJsonBody(req) {
  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  if (!contentType.startsWith("application/json")) throw new HttpError(415, "Send JSON with Content-Type: application/json.");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "Request body is too large.");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Request body is not valid JSON.");
  }
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(12000) });
  const text = await response.text();
  let payload = {};
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      throw new Error(`The service returned invalid JSON (${response.status}).`);
    }
  }
  if (!response.ok) {
    const description = typeof payload.error_description === "string" ? payload.error_description : "";
    throw new Error(`${new URL(url).hostname} returned ${response.status}${description ? `: ${description}` : "."}`);
  }
  return payload;
}

function createServer(options = {}) {
  const config = options.config || buildConfig(options);
  fsSync.mkdirSync(config.dataDir, { recursive: true });
  const serverSecret = loadOrCreateSecret(config.dataDir, config.sessionSecret);
  const encryptionKey = crypto.scryptSync(serverSecret, "hack-code-hackatime-key-v1", 32);
  const sessions = options.sessions || new Map();
  const userWriteQueues = new Map();
  const heartbeatTimes = new Map();
  let jwksCache = null;
  let jwksLoadedAt = 0;

  function getSession(req) {
    const id = parseCookies(req.headers.cookie).get(SESSION_COOKIE);
    const session = id && sessions.get(id);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      sessions.delete(id);
      return null;
    }
    session.expiresAt = Date.now() + SESSION_TTL_MS;
    return session;
  }

  function createSession() {
    const session = { id: crypto.randomBytes(32).toString("base64url"), expiresAt: Date.now() + SESSION_TTL_MS };
    sessions.set(session.id, session);
    return session;
  }

  function sessionForRequest(req, res) {
    let session = getSession(req);
    if (!session) {
      session = createSession();
      res.setHeader("Set-Cookie", sessionCookie(config, session.id));
    }
    return session;
  }

  function requireOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) {
      if (req.headers["sec-fetch-site"] === "cross-site") throw new HttpError(403, "Cross-site requests are not allowed.");
      return;
    }
    const allowed = new Set([config.appOrigin]);
    if (config.nodeEnv !== "production") {
      const current = new URL(config.appOrigin);
      if (current.hostname === "localhost") allowed.add(`${current.protocol}//127.0.0.1:${current.port}`);
      if (current.hostname === "127.0.0.1") allowed.add(`${current.protocol}//localhost:${current.port}`);
    }
    if (!allowed.has(origin)) throw new HttpError(403, "Request origin is not allowed.");
  }

  function requireUser(req, res) {
    const session = getSession(req);
    if (!session || !session.user) throw new HttpError(401, "Sign in with Hack Club to use cloud projects.");
    return session;
  }

  async function getUserRecord(subject) {
    const filename = path.join(config.dataDir, "users", `${userFileId(subject)}.json`);
    try {
      const stored = JSON.parse(await fs.readFile(filename, "utf8"));
      if (stored.version !== 1 || !Array.isArray(stored.projects)) throw new Error("Stored user data has an unsupported format.");
      return stored;
    } catch (error) {
      if (error.code === "ENOENT") return makeDefaultUserData(null);
      throw error;
    }
  }

  async function updateUserRecord(subject, updater) {
    const key = userFileId(subject);
    const previous = userWriteQueues.get(key) || Promise.resolve();
    const current = previous.catch(() => {}).then(async () => {
      const record = await getUserRecord(subject);
      const result = await updater(record);
      const directory = path.join(config.dataDir, "users");
      await fs.mkdir(directory, { recursive: true });
      const filename = path.join(directory, `${key}.json`);
      const temporary = `${filename}.${crypto.randomUUID()}.tmp`;
      await fs.writeFile(temporary, JSON.stringify(record), { encoding: "utf8", mode: 0o600 });
      await fs.rename(temporary, filename);
      return result;
    });
    userWriteQueues.set(key, current);
    try {
      return await current;
    } finally {
      if (userWriteQueues.get(key) === current) userWriteQueues.delete(key);
    }
  }

  function requireConfiguredAuth(res) {
    if (config.hackclubClientId && config.hackclubClientSecret) return true;
    sendHtml(res, 503, "Hack Club sign-in isn't configured yet", `Set HACKCLUB_CLIENT_ID and HACKCLUB_CLIENT_SECRET in .env. Register this redirect URI with Hack Club Auth: ${config.appOrigin}/auth/hackclub/callback`, config);
    return false;
  }

  function hackclubRedirectUri() {
    return `${config.appOrigin}/auth/hackclub/callback`;
  }

  function hackatimeRedirectUri() {
    return `${config.appOrigin}/auth/hackatime/callback`;
  }

  async function getJwks() {
    if (jwksCache && Date.now() - jwksLoadedAt < 60 * 60 * 1000) return jwksCache;
    const discovery = await fetchJson(`${HACKCLUB_ISSUER}/.well-known/openid-configuration`);
    if (discovery.issuer !== HACKCLUB_ISSUER || typeof discovery.jwks_uri !== "string" || !discovery.jwks_uri.startsWith(`${HACKCLUB_ISSUER}/`)) {
      throw new Error("Hack Club Auth returned unexpected OpenID configuration.");
    }
    const keys = await fetchJson(discovery.jwks_uri);
    if (!Array.isArray(keys.keys)) throw new Error("Hack Club Auth returned no signing keys.");
    jwksCache = keys;
    jwksLoadedAt = Date.now();
    return keys;
  }

  async function validateIdToken(token, expectedNonce) {
    const parts = token.split(".");
    if (parts.length !== 3) throw new Error("Hack Club Auth returned a malformed identity token.");
    let header;
    let claims;
    try {
      header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
      claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    } catch {
      throw new Error("Hack Club Auth returned an unreadable identity token.");
    }
    if (header.alg !== "RS256" || typeof header.kid !== "string") throw new Error("Hack Club Auth used an unsupported token signature.");
    const { keys } = await getJwks();
    const jwk = keys.find((key) => key.kid === header.kid && key.kty === "RSA");
    if (!jwk) {
      jwksLoadedAt = 0;
      const refreshed = await getJwks();
      const refreshedKey = refreshed.keys.find((key) => key.kid === header.kid && key.kty === "RSA");
      if (!refreshedKey) throw new Error("Hack Club Auth signing key was not found.");
      return validateClaimsAndSignature(parts, claims, refreshedKey, expectedNonce);
    }
    return validateClaimsAndSignature(parts, claims, jwk, expectedNonce);
  }

  function validateClaimsAndSignature(parts, claims, jwk, expectedNonce) {
    const publicKey = crypto.createPublicKey({ key: jwk, format: "jwk" });
    const signedContent = Buffer.from(`${parts[0]}.${parts[1]}`);
    const signature = Buffer.from(parts[2], "base64url");
    if (!crypto.verify("RSA-SHA256", signedContent, publicKey, signature)) {
      throw new Error("Hack Club Auth identity token signature is invalid.");
    }
    const now = Math.floor(Date.now() / 1000);
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== HACKCLUB_ISSUER || !audiences.includes(config.hackclubClientId)) throw new Error("Hack Club Auth identity token issuer or audience is invalid.");
    if (audiences.length > 1 && claims.azp !== config.hackclubClientId) throw new Error("Hack Club Auth identity token authorized party is invalid.");
    if (!Number.isFinite(claims.exp) || claims.exp <= now || !Number.isFinite(claims.iat) || claims.iat > now + 60) {
      throw new Error("Hack Club Auth identity token has expired or is not yet valid.");
    }
    if (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now + 60)) throw new Error("Hack Club Auth identity token is not yet valid.");
    if (!timingSafeEqualText(claims.nonce, expectedNonce) || typeof claims.sub !== "string" || !claims.sub) {
      throw new Error("Hack Club Auth identity token nonce or user ID is invalid.");
    }
    return {
      id: claims.sub,
      name: typeof claims.name === "string" && claims.name.trim() ? claims.name.trim().slice(0, 100) : "Hack Clubber",
      slackId: typeof claims.slack_id === "string" && /^[UW][A-Z0-9]{1,39}$/.test(claims.slack_id)
        ? claims.slack_id : null
    };
  }

  async function startHackClubAuth(req, res) {
    if (!requireConfiguredAuth(res)) return;
    const session = sessionForRequest(req, res);
    const state = crypto.randomBytes(32).toString("base64url");
    const nonce = crypto.randomBytes(32).toString("base64url");
    session.hackClubState = state;
    session.hackClubNonce = nonce;
    session.hackClubExpiresAt = Date.now() + 10 * 60 * 1000;
    const authorize = new URL(`${HACKCLUB_ISSUER}/oauth/authorize`);
    authorize.search = new URLSearchParams({
      client_id: config.hackclubClientId,
      redirect_uri: hackclubRedirectUri(),
      response_type: "code",
      scope: "openid profile slack_id",
      state,
      nonce
    }).toString();
    redirect(res, authorize.toString(), 302);
  }

  async function finishHackClubAuth(req, res, url) {
    const session = getSession(req);
    if (!session || !session.hackClubState || session.hackClubExpiresAt < Date.now()) {
      throw new HttpError(400, "Hack Club sign-in expired. Start again from Hack Code.");
    }
    const state = url.searchParams.get("state");
    const code = url.searchParams.get("code");
    if (!timingSafeEqualText(state, session.hackClubState)) throw new HttpError(400, "Hack Club sign-in could not be verified. Start again.");
    const nonce = session.hackClubNonce;
    delete session.hackClubState;
    delete session.hackClubNonce;
    delete session.hackClubExpiresAt;
    if (url.searchParams.has("error")) {
      session.flash = "Hack Club sign-in was cancelled.";
      redirect(res, `${config.appOrigin}/editor/`);
      return;
    }
    if (!code) throw new HttpError(400, "Hack Club Auth did not return an authorization code.");
    const tokenData = await fetchJson(`${HACKCLUB_ISSUER}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_id: config.hackclubClientId,
        client_secret: config.hackclubClientSecret,
        redirect_uri: hackclubRedirectUri(),
        code,
        grant_type: "authorization_code"
      })
    });
    if (!tokenData.id_token) throw new Error("Hack Club Auth did not return an identity token.");
    const user = await validateIdToken(tokenData.id_token, nonce || "");
    await updateUserRecord(user.id, (record) => { record.user = user; });
    sessions.delete(session.id);
    const authenticated = createSession();
    authenticated.user = user;
    authenticated.flash = `Signed in as ${user.name}.`;
    res.setHeader("Set-Cookie", sessionCookie(config, authenticated.id));
    redirect(res, `${config.appOrigin}/editor/`);
  }

  async function startHackatimeAuth(req, res) {
    const session = getSession(req);
    if (!session || !session.user) throw new HttpError(401, "Sign in with Hack Club before connecting Hackatime.");
    if (!config.hackatimeClientId || !config.hackatimeClientSecret) {
      return sendHtml(res, 503, "Hackatime isn't configured yet", `Set HACKATIME_CLIENT_ID and HACKATIME_CLIENT_SECRET in .env. Register this redirect URI with Hackatime: ${hackatimeRedirectUri()}`, config);
    }
    const state = crypto.randomBytes(32).toString("base64url");
    session.hackatimeState = state;
    session.hackatimeExpiresAt = Date.now() + 10 * 60 * 1000;
    const authorize = new URL(`${HACKATIME_ORIGIN}/oauth/authorize`);
    authorize.search = new URLSearchParams({
      client_id: config.hackatimeClientId,
      redirect_uri: hackatimeRedirectUri(),
      response_type: "code",
      scope: "read api_keys",
      state
    }).toString();
    redirect(res, authorize.toString(), 302);
  }

  async function finishHackatimeAuth(req, res, url) {
    const session = getSession(req);
    if (!session || !session.user || !session.hackatimeState || session.hackatimeExpiresAt < Date.now()) {
      throw new HttpError(400, "Hackatime connection expired. Start again from Hack Code.");
    }
    if (!timingSafeEqualText(url.searchParams.get("state"), session.hackatimeState)) {
      throw new HttpError(400, "Hackatime connection could not be verified. Start again.");
    }
    delete session.hackatimeState;
    delete session.hackatimeExpiresAt;
    if (url.searchParams.has("error")) {
      session.flash = "Hackatime authorization was cancelled.";
      redirect(res, `${config.appOrigin}/editor/`);
      return;
    }
    const code = url.searchParams.get("code");
    if (!code) throw new HttpError(400, "Hackatime did not return an authorization code.");
    const body = new URLSearchParams({
      client_id: config.hackatimeClientId,
      client_secret: config.hackatimeClientSecret,
      code,
      redirect_uri: hackatimeRedirectUri(),
      grant_type: "authorization_code"
    });
    const tokenData = await fetchJson(`${HACKATIME_ORIGIN}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body
    });
    if (!tokenData.access_token) throw new Error("Hackatime did not return an access token.");
    const apiKeyData = await fetchJson(`${HACKATIME_ORIGIN}/api/v1/authenticated/api_keys`, {
      headers: { Authorization: `Bearer ${tokenData.access_token}`, Accept: "application/json" }
    });
    if (typeof apiKeyData.token !== "string" || !apiKeyData.token) throw new Error("Hackatime did not return an app API key. Check that the api_keys scope is approved.");
    await updateUserRecord(session.user.id, (record) => {
      record.user = session.user;
      record.hackatime = {
        accessToken: encryptSecret(tokenData.access_token, encryptionKey),
        apiKey: encryptSecret(apiKeyData.token, encryptionKey),
        connectedAt: new Date().toISOString()
      };
    });
    session.flash = "Hackatime connected.";
    redirect(res, `${config.appOrigin}/editor/`);
  }

  async function serveStatic(pathname, res) {
    const runtimeFile = pathname.match(/^\/language-runtime\/([a-zA-Z0-9_-]+\.(?:js|json))$/);
    const runtimeItem = runtimeFile ? ["language-runtime/" + runtimeFile[1],
      runtimeFile[1].endsWith(".json") ? "application/json" : "text/javascript; charset=utf-8"] : null;
    const languageIcon = pathname.match(/^\/assets\/languages\/([a-z0-9-]+\.svg)$/i);
    const syntaxFile = pathname.match(/^\/syntax\/(g-\d+\.js)$/);
    const item = STATIC_FILES.get(pathname) || runtimeItem || (syntaxFile ? [`syntax/${syntaxFile[1]}`, "text/javascript; charset=utf-8"] : null) || (languageIcon
      ? [`assets/languages/${languageIcon[1]}`, "image/svg+xml; charset=utf-8"]
      : null);
    if (!item) throw new HttpError(404, "Not found.");
    const filename = path.join(APP_DIR, item[0]);
    let body;
    try {
      body = await fs.readFile(filename);
    } catch (error) {
      if (error.code === "ENOENT") throw new HttpError(404, "Not found.");
      throw error;
    }
    res.writeHead(200, {
      "Content-Type": item[1],
      "Content-Length": body.length,
      "Cache-Control": pathname === "/service-worker.js" ? "no-cache" : "no-store"
    });
    res.end(body);
  }

  async function handleRequest(req, res) {
    setSecurityHeaders(res);
    const url = new URL(req.url, config.appOrigin);
    const pathname = url.pathname;
    if (req.method === "GET" && pathname === "/api/health") {
      return sendJson(res, 200, { ok: true, service: "hack-code" });
    }
    if (req.method === "GET" && pathname === "/api/downloads") {
      const downloads = {};
      for (const [platform, filename] of DOWNLOADS) {
        const exists = await fs.stat(path.join(APP_DIR, "downloads", filename)).then((stat) => stat.isFile()).catch(() => false);
        downloads[platform] = exists ? `/downloads/${filename}` : null;
      }
      return sendJson(res, 200, { downloads });
    }
    if (req.method === "GET" && pathname.startsWith("/downloads/")) {
      const filename = pathname.slice("/downloads/".length);
      if (!Array.from(DOWNLOADS.values()).includes(filename)) throw new HttpError(404, "Download not found.");
      const data = await fs.readFile(path.join(APP_DIR, "downloads", filename)).catch(() => {
        throw new HttpError(404, "This download is not available yet.");
      });
      res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": data.length,
        "Content-Disposition": `attachment; filename="${filename}"` });
      return res.end(data);
    }
    if (req.method === "POST" && pathname === "/api/github/workspace") {
      requireOrigin(req);
      requireUser(req, res);
      const body = await readJsonBody(req);
      try {
        const result = await githubWorkspace(body);
        return sendJson(res, 200, result);
      } catch (error) {
        if (error.status) throw new HttpError(error.status, error.message);
        throw error;
      }
    }
    if (req.method === "POST" && pathname === "/api/publish/github") {
      requireOrigin(req);
      const body = await readJsonBody(req);
      const files = validateFiles(body.files);
      const deletedPaths = Array.isArray(body.deletedPaths) ? body.deletedPaths.map(safeFileName) : [];
      if (deletedPaths.length > MAX_FILES_PER_PROJECT || new Set(deletedPaths).size !== deletedPaths.length ||
          deletedPaths.some((name) => files.some((file) => file.name === name))) {
        throw new HttpError(400, "Invalid deleted file list.");
      }
      try {
        const result = await publishToGitHub({ ...body, files, deletedPaths });
        return sendJson(res, 200, result);
      } catch (error) {
        if (error.status) throw new HttpError(error.status, error.message);
        throw error;
      }
    }
    if (req.method === "GET" && pathname === "/api/me") {
      const session = getSession(req);
      let hackatimeConnected = false;
      if (session && session.user) {
        const record = await getUserRecord(session.user.id);
        hackatimeConnected = Boolean(record.hackatime);
      }
      const result = {
        user: session && session.user ? session.user : null,
        authConfigured: Boolean(config.hackclubClientId && config.hackclubClientSecret),
        hackatimeConfigured: Boolean(config.hackatimeClientId && config.hackatimeClientSecret),
        hackatimeConnected,
        redirectUris: { hackclub: hackclubRedirectUri(), hackatime: hackatimeRedirectUri() },
        notice: session && session.flash ? session.flash : null
      };
      if (session) delete session.flash;
      return sendJson(res, 200, result);
    }
    if (req.method === "GET" && pathname === "/auth/hackclub") return startHackClubAuth(req, res);
    if (req.method === "GET" && pathname === "/auth/hackclub/callback") return finishHackClubAuth(req, res, url);
    if (req.method === "GET" && pathname === "/auth/hackatime") return startHackatimeAuth(req, res);
    if (req.method === "GET" && pathname === "/auth/hackatime/callback") return finishHackatimeAuth(req, res, url);
    if (req.method === "POST" && pathname === "/auth/logout") {
      requireOrigin(req);
      const session = getSession(req);
      if (session) sessions.delete(session.id);
      res.setHeader("Set-Cookie", cookieOptions(config, 0));
      return sendJson(res, 200, { signedOut: true });
    }

    if (pathname === "/api/projects" && req.method === "GET") {
      const session = requireUser(req, res);
      const record = await getUserRecord(session.user.id);
      const projects = record.projects.map((project) => ({
        id: project.id, name: project.name, fileCount: project.files.length, updatedAt: project.updatedAt
      })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return sendJson(res, 200, { projects });
    }
    if (pathname === "/api/projects" && req.method === "POST") {
      requireOrigin(req);
      const session = requireUser(req, res);
      const body = await readJsonBody(req);
      const name = safeProjectName(body.name);
      const files = validateFiles(body.files || []);
      const folders = validateFolders(body.folders || [], files);
      const project = await updateUserRecord(session.user.id, (record) => {
        if (record.projects.length >= MAX_PROJECTS_PER_USER) throw new HttpError(400, `You can keep up to ${MAX_PROJECTS_PER_USER} projects.`);
        const now = new Date().toISOString();
        const created = { id: crypto.randomUUID(), revision: 1, name, files, folders, createdAt: now, updatedAt: now };
        record.user = session.user;
        record.projects.push(created);
        return created;
      });
      return sendJson(res, 201, { project });
    }

    const projectMatch = pathname.match(/^\/api\/projects\/([0-9a-f-]{36})$/i);
    if (projectMatch) {
      const session = requireUser(req, res);
      const projectId = projectMatch[1];
      if (req.method === "GET") {
        const record = await getUserRecord(session.user.id);
        const project = record.projects.find((item) => item.id === projectId);
        if (!project) throw new HttpError(404, "Project not found.");
        return sendJson(res, 200, { project });
      }
      if (req.method === "PUT") {
        requireOrigin(req);
        const body = await readJsonBody(req);
        const project = await updateUserRecord(session.user.id, (record) => {
          const current = record.projects.find((item) => item.id === projectId);
          if (!current) throw new HttpError(404, "Project not found.");
          const revision = current.revision || 0;
          if (body.revision === undefined) throw new HttpError(428, "Refresh the editor before saving this project.");
          if (!Number.isSafeInteger(body.revision) || body.revision < 0) {
            throw new HttpError(400, "Project revision must be a nonnegative integer.");
          }
          if (body.revision !== revision) {
            throw new HttpError(409, "This project has a newer saved version.");
          }
          current.name = safeProjectName(body.name);
          current.files = validateFiles(body.files, current.files);
          current.folders = validateFolders(body.folders === undefined ? (current.folders || []) : body.folders, current.files);
          current.updatedAt = new Date().toISOString();
          current.revision = revision + 1;
          record.user = session.user;
          return current;
        });
        return sendJson(res, 200, { project });
      }
      if (req.method === "DELETE") {
        requireOrigin(req);
        const deleted = await updateUserRecord(session.user.id, (record) => {
          const index = record.projects.findIndex((item) => item.id === projectId);
          if (index < 0) throw new HttpError(404, "Project not found.");
          record.projects.splice(index, 1);
          record.user = session.user;
          return true;
        });
        return sendJson(res, 200, { deleted });
      }
    }

    if (req.method === "GET" && pathname === "/api/hackatime/status") {
      const session = requireUser(req, res);
      const record = await getUserRecord(session.user.id);
      return sendJson(res, 200, {
        configured: Boolean(config.hackatimeClientId && config.hackatimeClientSecret),
        connected: Boolean(record.hackatime)
      });
    }
    if (req.method === "POST" && pathname === "/api/hackatime/heartbeat") {
      requireOrigin(req);
      const session = requireUser(req, res);
      const last = heartbeatTimes.get(session.user.id) || 0;
      if (Date.now() - last < 20000) throw new HttpError(429, "Please wait before sending another Hackatime heartbeat.");
      const body = await readJsonBody(req);
      const entity = safeFileName(body.file);
      const projectName = safeProjectName(body.project);
      if (typeof body.language !== "string" || body.language.length > 40 || !Number.isInteger(body.lines) || body.lines < 1 || body.lines > 1000000) {
        throw new HttpError(400, "Heartbeat needs a language and a valid line count.");
      }
      const record = await getUserRecord(session.user.id);
      if (!record.hackatime) throw new HttpError(409, "Connect Hackatime before sending coding time.");
      const apiKey = decryptSecret(record.hackatime.apiKey, encryptionKey);
      heartbeatTimes.set(session.user.id, Date.now());
      const response = await fetch(`${HACKATIME_ORIGIN}/api/hackatime/v1/users/current/heartbeats`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify([{
          entity,
          type: "file",
          time: Date.now() / 1000,
          project: projectName,
          language: body.language,
          editor: "Hack Code",
          is_write: true,
          lines: body.lines
        }]),
        signal: AbortSignal.timeout(12000)
      });
      if (!response.ok) {
        const status = response.status;
        if (status === 401 || status === 403) {
          await updateUserRecord(session.user.id, (userRecord) => { userRecord.hackatime = null; });
          throw new HttpError(409, "Hackatime rejected the app key. Reconnect Hackatime and try again.");
        }
        throw new HttpError(502, `Hackatime rejected the heartbeat (${status}).`);
      }
      return sendJson(res, 202, { accepted: true });
    }
    if (req.method === "DELETE" && pathname === "/api/hackatime") {
      requireOrigin(req);
      const session = requireUser(req, res);
      const record = await getUserRecord(session.user.id);
      let revoked = false;
      let revokeError = null;
      if (record.hackatime) {
        const accessToken = decryptSecret(record.hackatime.accessToken, encryptionKey);
        try {
          const body = new URLSearchParams({
            client_id: config.hackatimeClientId,
            client_secret: config.hackatimeClientSecret,
            token: accessToken
          });
          const response = await fetch(`${HACKATIME_ORIGIN}/oauth/revoke`, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
            body,
            signal: AbortSignal.timeout(12000)
          });
          revoked = response.ok;
          if (!response.ok) revokeError = `Hackatime revocation returned ${response.status}.`;
        } catch (error) {
          revokeError = error.message;
        }
        await updateUserRecord(session.user.id, (userRecord) => { userRecord.hackatime = null; });
      }
      return sendJson(res, 200, {
        disconnected: true,
        revoked,
        notice: revokeError ? "Disconnected from this editor, but Hackatime could not confirm token revocation. Revoke Hack Code in Hackatime's Privacy settings." : null
      });
    }

    if (req.method === "GET" && ["/editor", "/editor/", "/index.html"].includes(pathname) && !getSession(req)?.user) {
      return redirect(res, url.searchParams.get("app") === "1" ? "/auth/hackclub" : "/");
    }
    if (req.method === "GET" && (STATIC_FILES.has(pathname) || /^\/language-runtime\/[a-zA-Z0-9_-]+\.(?:js|json)$/.test(pathname) || /^\/assets\/languages\/[a-z0-9-]+\.svg$/i.test(pathname) || /^\/syntax\/g-\d+\.js$/.test(pathname))) {
      return serveStatic(pathname, res);
    }
    throw new HttpError(404, "Not found.");
  }

  return http.createServer((req, res) => {
    handleRequest(req, res).catch((error) => {
      if (res.headersSent) {
        res.destroy(error);
        return;
      }
      if (!(error instanceof HttpError)) console.error("Hack Code request failed:", error);
      const status = error instanceof HttpError ? error.status : 500;
      const message = error instanceof HttpError ? error.message : "The server could not complete that request.";
      if (new URL(req.url, config.appOrigin).pathname.startsWith("/api/")) {
        sendJson(res, status, { error: message });
      } else {
        sendHtml(res, status, status >= 500 ? "Something went wrong" : "Request not completed", message, config);
      }
    });
  });
}

if (require.main === module) {
  const config = buildConfig();
  const server = createServer({ config });
  server.listen(config.port, config.host, () => {
    console.log(`Hack Code listening at ${config.appOrigin}`);
    console.log(`Hack Club Auth callback: ${config.appOrigin}/auth/hackclub/callback`);
    console.log(`Hackatime callback: ${config.appOrigin}/auth/hackatime/callback`);
    if (!config.hackclubClientId || !config.hackclubClientSecret) {
      console.warn("Hack Club sign-in is disabled until HACKCLUB_CLIENT_ID and HACKCLUB_CLIENT_SECRET are configured.");
    }
    if (!config.hackatimeClientId || !config.hackatimeClientSecret) {
      console.warn("Hackatime linking is disabled until HACKATIME_CLIENT_ID and HACKATIME_CLIENT_SECRET are configured.");
    }
  });
  server.on("error", (error) => {
    console.error("Could not start Hack Code:", error.message);
    process.exitCode = 1;
  });
}

module.exports = { buildConfig, createServer, safeFileName, safeProjectName, validateFiles, validateFolders };
