"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const { buildConfig, createServer, safeFileName, validateFiles, validateFolders } = require("../server");
const { DEPLOY_FILES, parseArgs } = require("../scripts/sync-nest");

let server;
let origin;
let tempDir;

test("concurrent project saves reject stale revisions", async () => {
  const headers = { Cookie: "hack_code_session=test-session", "Content-Type": "application/json" };
  const create = await fetch(`${origin}/api/projects`, {
    method: "POST", headers, body: JSON.stringify({ name: "Revision test", files: [] })
  });
  assert.equal(create.status, 201);
  const { project } = await create.json();
  assert.equal(project.revision, 1);
  const save = (content) => fetch(`${origin}/api/projects/${project.id}`, {
    method: "PUT", headers, body: JSON.stringify({ name: project.name, revision: 1,
      files: [{ name: "main.js", content }] })
  });
  const results = await Promise.all([save("first"), save("second")]);
  assert.deepEqual(results.map((response) => response.status).sort(), [200, 409]);
  const saved = await fetch(`${origin}/api/projects/${project.id}`, { headers });
  assert.equal((await saved.json()).project.revision, 2);
});

before(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "hack-code-test-"));
  server = createServer({
    appOrigin: "http://localhost:4173",
    dataDir: tempDir,
    sessionSecret: "test-only-session-secret-that-is-long-enough",
    host: "127.0.0.1",
    port: 0,
    nodeEnv: "test",
    sessions: new Map([["test-session", { id: "test-session", user: { id: "test-user", name: "Test User" }, expiresAt: Date.now() + 60000 }]])
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
});

test("landing page, editor shell, and brand icon are served", async () => {
  const health = await fetch(`${origin}/api/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, service: "hack-code" });

  const landing = await fetch(`${origin}/`);
  assert.equal(landing.status, 200);
  const landingMarkup = await landing.text();
  assert.match(landingMarkup, /Code from anywhere/);
  assert.match(landingMarkup, /href="\/auth\/hackclub" data-editor-link/);
  assert.match(landingMarkup, /Bring the whole folder/);

  for (const route of ["/editor", "/editor/", "/index.html"]) {
    const guest = await fetch(origin + route, { redirect: "manual" });
    assert.equal(guest.status, 303);
    assert.equal(guest.headers.get("location"), "/");
  }
  const native = await fetch(`${origin}/editor/?app=1`, { redirect: "manual" });
  assert.equal(native.status, 303);
  assert.equal(native.headers.get("location"), "/auth/hackclub");
  const page = await fetch(`${origin}/editor/`, { headers: { Cookie: "hack_code_session=test-session" } });
  assert.equal(page.status, 200);
  const shell = await page.text();
  assert.match(page.headers.get("content-security-policy"), /img-src[^;]*cachet\.hackclub\.com/);
  assert.match(shell, /Welcome to Hack Code/);
  assert.match(shell, /id="activity-explorer"/);
  assert.match(shell, /id="activity-source"/);
  assert.match(shell, /id="activity-profile"/);
  assert.match(shell, /id="profile-image"/);
  assert.match(shell, /id="github-connect-form"/);
  assert.match(shell, /class="brand-mark" src="\/icon\.svg"/);
  assert.match(shell, /id="new-folder-button"/);
  assert.match(shell, /id="tab-strip" role="tablist"/);
  assert.match(shell, /id="split-editor" aria-label="Edit split file"/);
  assert.match(shell, /id="find-input" aria-label="Find in file"/);

  const icon = await fetch(`${origin}/icon.svg`);
  assert.equal(icon.status, 200);
  assert.match(await icon.text(), /M115\.103 48\.3682/);
  const languageIcon = await fetch(`${origin}/assets/languages/javascript.svg`);
  assert.equal(languageIcon.status, 200);
  assert.match(await languageIcon.text(), /fill="#F0DB4F"/);
  assert.equal((await fetch(`${origin}/assets/languages/missing.svg`)).status, 404);
  assert.equal(DEPLOY_FILES.includes("icon.svg"), true);
  assert.equal(DEPLOY_FILES.includes("landing.html"), true);
  assert.equal(DEPLOY_FILES.includes("landing.css"), true);
  assert.equal(DEPLOY_FILES.includes("assets/landing/ribbon.webp"), true);
  assert.equal(DEPLOY_FILES.includes("assets/languages/javascript.svg"), true);
  assert.equal(DEPLOY_FILES.includes("assets/languages/DEVICON-LICENSE.txt"), true);
});

test("Hack Club sign-in requests the Slack ID used to load the profile picture", async () => {
  const authDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "hack-code-auth-avatar-test-"));
  const authServer = createServer({ config: buildConfig({
    appOrigin: "http://localhost:4173",
    dataDir: authDataDir,
    sessionSecret: "auth-avatar-test-session-secret-long-enough",
    hackclubClientId: "test-client",
    hackclubClientSecret: "test-secret",
    nodeEnv: "test"
  }) });
  await new Promise((resolve) => authServer.listen(0, "127.0.0.1", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${authServer.address().port}/auth/hackclub`, { redirect: "manual" });
    assert.equal(response.status, 302);
    const authorization = new URL(response.headers.get("location"));
    assert.equal(authorization.searchParams.get("scope"), "openid profile slack_id");
  } finally {
    await new Promise((resolve, reject) => authServer.close((error) => error ? reject(error) : resolve()));
    await fs.rm(authDataDir, { recursive: true, force: true });
  }
});

test("cloud projects are protected until Hack Club sign-in", async () => {
  const response = await fetch(`${origin}/api/projects`);
  assert.equal(response.status, 401);
  assert.match((await response.json()).error, /Sign in with Hack Club/);
});

test("OAuth setup response shows the exact Hack Club callback", async () => {
  const response = await fetch(`${origin}/auth/hackclub`);
  assert.equal(response.status, 503);
  assert.match(await response.text(), /http:\/\/localhost:4173\/auth\/hackclub\/callback/);
});

test("file paths reject traversal and accept project-relative paths", () => {
  assert.equal(safeFileName("src/main.js"), "src/main.js");
  assert.throws(() => safeFileName("../secrets.txt"), /safe relative/);
  assert.throws(() => safeFileName("/absolute/path"), /safe relative/);
});

test("folder validation preserves nested project structure and rejects file collisions", () => {
  assert.deepEqual(validateFolders(["src/components"], [{ name: "src/main.js" }]), ["src", "src/components"]);
  assert.throws(() => validateFolders(["src", "SRC"], []), /duplicate folder path/);
  assert.throws(() => validateFolders(["src/components"], [{ name: "src" }]), /file cannot contain a folder/);
  assert.throws(() => validateFiles([
    { name: "src", content: "file" },
    { name: "src/main.js", content: "nested" }
  ]), /cannot also contain another file/);
});

test("project file validation rejects duplicate paths and oversized content", () => {
  assert.throws(() => validateFiles([
    { name: "src/app.js", content: "one" },
    { name: "src/app.js", content: "two" }
  ]), /duplicate file path/);
  assert.throws(() => validateFiles([{ name: "big.txt", content: "x".repeat(600 * 1024 + 1) }]), /600 KiB/);
  assert.equal(validateFiles([{ name: "src/app.js", content: "ok" }]).length, 1);
});

test("Nest sync command validates usernames and excludes private configuration and project data", () => {
  assert.deepEqual(parseArgs(["hackclub-user", "--restart"]), { username: "hackclub-user", restart: true });
  assert.throws(() => parseArgs(["user;whoami"]), /Nest username/);
  assert.equal(DEPLOY_FILES.includes(".env"), false);
  assert.equal(DEPLOY_FILES.includes("data"), false);
  assert.equal(DEPLOY_FILES.includes("landing.html"), true);
});

test("authenticated project CRUD persists files and isolates account ownership", async () => {
  const projectDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "hack-code-project-test-"));
  const sessions = new Map([
    ["owner-session", { id: "owner-session", user: { id: "owner-subject", name: "Owner" }, expiresAt: Date.now() + 60000 }],
    ["other-session", { id: "other-session", user: { id: "other-subject", name: "Other" }, expiresAt: Date.now() + 60000 }]
  ]);
  const projectServer = createServer({
    appOrigin: "http://localhost:4173",
    dataDir: projectDataDir,
    sessionSecret: "project-test-session-secret-long-enough",
    host: "127.0.0.1",
    port: 0,
    nodeEnv: "test",
    sessions
  });
  await new Promise((resolve) => projectServer.listen(0, "127.0.0.1", resolve));
  const projectOrigin = `http://127.0.0.1:${projectServer.address().port}`;
  const ownerHeaders = {
    Cookie: "hack_code_session=owner-session",
    Origin: "http://localhost:4173",
    "Content-Type": "application/json"
  };
  try {
    const createdResponse = await fetch(`${projectOrigin}/api/projects`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({
        name: "backend-test",
        folders: ["src/components"],
        files: [{ name: "src/main.js", content: "console.log('saved')\n" }]
      })
    });
    assert.equal(createdResponse.status, 201);
    const { project: created } = await createdResponse.json();
    assert.deepEqual(created.folders, ["src", "src/components"]);

    const loadedResponse = await fetch(`${projectOrigin}/api/projects/${created.id}`, {
      headers: { Cookie: ownerHeaders.Cookie }
    });
    assert.equal(loadedResponse.status, 200);
    const loadedProject = (await loadedResponse.json()).project;
    assert.equal(loadedProject.files[0].content, "console.log('saved')\n");
    assert.deepEqual(loadedProject.folders, ["src", "src/components"]);

    const otherResponse = await fetch(`${projectOrigin}/api/projects/${created.id}`, {
      headers: { Cookie: "hack_code_session=other-session" }
    });
    assert.equal(otherResponse.status, 404);

    const updatedResponse = await fetch(`${projectOrigin}/api/projects/${created.id}`, {
      method: "PUT",
      headers: ownerHeaders,
      body: JSON.stringify({
        name: "renamed-project",
        revision: created.revision,
        folders: ["web"],
        files: [{ name: "web/main.js", content: "updated\n" }]
      })
    });
    assert.equal(updatedResponse.status, 200);
    assert.deepEqual((await updatedResponse.json()).project.folders, ["web"]);

    const deleteResponse = await fetch(`${projectOrigin}/api/projects/${created.id}`, {
      method: "DELETE",
      headers: { Cookie: ownerHeaders.Cookie, Origin: "http://localhost:4173" }
    });
    assert.equal(deleteResponse.status, 200);
    assert.deepEqual((await deleteResponse.json()).deleted, true);
  } finally {
    await new Promise((resolve, reject) => projectServer.close((error) => error ? reject(error) : resolve()));
    await fs.rm(projectDataDir, { recursive: true, force: true });
  }
});
