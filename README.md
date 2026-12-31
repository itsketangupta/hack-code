# Hack Code

A lightweight, responsive code editor for Hack Clubbers. The browser editor works on phones, tablets, Windows, and macOS. The Node.js server also hosts account projects and the Hackatime integration.

## Run locally

Use Node.js 20 or newer.

```sh
npm ci
npm start
```

Open http://localhost:4173 for the landing page. Sign in with Hack Club to open the editor. Signed-out visitors opening the editor URL return to the landing page. The start command builds the language tools locally. Run `npm run build` to regenerate all editor assets.

## Editing and publishing

- The editor includes file tabs, a split editor, project search, a command palette, find and replace, line navigation, and editor preferences.
- Keyboard shortcuts include Ctrl/Cmd+P for files, Ctrl/Cmd+Shift+P for commands, Ctrl/Cmd+Shift+F for project search, Ctrl/Cmd+F or H for find or replace, Ctrl/Cmd+G for line navigation, and Ctrl/Cmd+Shift+O for symbols.
- Use Ctrl/Cmd+D to select the next occurrence, Ctrl/Cmd+Shift+L to select all occurrences, Ctrl/Cmd+/ to toggle line comments, and Alt+Up/Down to move lines. Ctrl/Cmd+\\ toggles the split editor.
- Alt+Shift+F formats supported JavaScript, TypeScript, JSON, HTML, CSS, Markdown, YAML, and GraphQL files locally. Undo and redo history is kept per file while the workspace is open.
- JavaScript and TypeScript use the TypeScript language service for completions, diagnostics, definitions, and type information. HTML, CSS, SCSS, Less, and JSON use VS Code language services. Python provides syntax diagnostics and keyword suggestions. Other languages use the existing highlighting and project text suggestions. The VS Code extension host and debugger are not included.
- Create, rename, delete, import, and download files and folders. Folder imports preserve paths and support text and binary files.
- The language catalog contains 596 language and file-format entries. Common languages use a small Prism bundle. Additional TextMate grammars load only when needed. Grammars that cannot use the strict JavaScript regex engine retry with a lazy-loaded, best-effort compatibility engine. Very large files use plain text to keep editing responsive. Click the language name in the status bar to choose a mode manually or return to auto detection. The choice is saved on the current device.
- Signed-in projects sync to the server across devices. Export a `.hackcode.json` backup to transfer a project.
- Autosave keeps a local draft for the current browser tab and retries temporary cloud failures with increasing delays. If another device saves first, sync pauses and you can save a copy, download a backup, or load the saved version. Refresh older editor tabs before saving after this update.
- Publish a file, folder, or project to an existing GitHub branch. The dialog accepts a GitHub token with repository contents access for that request. Published paths remain relative to the project, optionally under a destination folder. Existing files at those paths are updated, and other repository files are preserved. Empty folders cannot be represented in Git.
- Cloud projects allow 500 files, 600 KiB per file, and 3 MiB total.

## Preview and terminal

Use the preview button in the editor toolbar to render a static HTML file with project CSS and local images. Choose an HTML entry file from the panel and use Refresh if needed. Edits refresh the preview automatically. JavaScript execution and external resources are unavailable in this preview.

Open Terminal from the status bar or press Ctrl/Cmd with the grave accent key. Use the Run button or Ctrl/Cmd+Enter to run the current file. The browser terminal supports Python, JavaScript, TypeScript, and Lua through browser interpreters. Commands include `python file.py`, `js file.js`, `ts file.ts`, `lua file.lua`, and `run file`. Use Program input to supply Python input lines and Stop to end a running program.

Browser interpreters have limited libraries and do not provide CPython, Node.js, native compilers, or package installation. Python project imports are supported for simple modules. JavaScript and TypeScript execution supports scripts and a limited standard library. The preview remains a static HTML and CSS view.

For a real shell with locally installed compilers and runtimes, choose Download ZIP in Terminal or Download project ZIP in the command palette. Extract the project and run the following from a local Hack Code checkout with Node.js installed.

```sh
npm run terminal -- "/path/to/extracted/project"
```

This opens your operating system shell in the extracted folder. Tools such as Python, Node.js, Go, Java, and C/C++ compilers work when installed on your computer. Changes made in the extracted folder can be imported back into Hack Code.

Open Problems to inspect the current file. F8 and Shift+F8 navigate problems. Use F12 for JavaScript and TypeScript definitions, or Show type information in the command palette for the symbol at the cursor. Ctrl/Cmd+Space requests completions.

Bundled language-tool license notices are generated in `language-runtime/third-party-notices.json`.

## Explorer and GitHub

Explorer shows the project tree, Outline and session Timeline. Use the activity bar for Search and Source Control, the gear for settings, and the Explorer menu for project actions. The command palette also includes import and integration commands.

In Source Control, connect with a GitHub personal access token that can read the selected repository and write its contents for pushes. Clone a branch into a new cloud project or link the current project to an existing branch. Changes can be committed and pushed together. Pulling requires a clean working tree, and discarding replaces local files with the selected GitHub branch after confirmation. GitHub links are remembered on the current device. The token is held only for the current editor session.

## Hack Club and Hackatime

Copy `.env.example` to `.env` and configure the Hack Club Auth and Hackatime app credentials. Set `APP_ORIGIN` to the exact public origin. Register these callback paths with the respective OAuth apps.

- `/auth/hackclub/callback`
- `/auth/hackatime/callback`

Hackatime requires the `read` and approved `api_keys` scopes. Sign in with Hack Club, then connect Hackatime in the editor. The editor sends a heartbeat on the first edit and at most once per minute while edits continue. Temporary failures are retried while activity is recent. Heartbeats include project and file metadata, never source contents.

Keep `DATA_DIR` on persistent storage. Back up that directory to retain account projects and integration data. The server loads `.env` at startup.

## Nest deployment

Nest runs the Node server as a normal Linux process. Set `HOST=0.0.0.0`, the desired `PORT`, the public HTTPS `APP_ORIGIN`, and a persistent `DATA_DIR` in the server's environment. Add the domain and target port in the Nest dashboard. A systemd service can run the app continuously.

```sh
npm run sync:nest -- hc50 --restart
```

The sync command copies the runtime files and available downloads to `~/hack-code`, first backing up the existing app directory on Nest. It leaves the server's `.env` and data in place. The restart option uses the existing `hack-code.service` unit. SSH and tar are required on the local machine, and tar is required on Nest.

Nest guides cover [Quickstart](https://guides.hackclub.app/index.php/Quickstart), [Dashboard](https://guides.hackclub.app/index.php/Dashboard), [Systemd](https://guides.hackclub.app/index.php/Systemd), [Limitations](https://guides.hackclub.app/index.php/Limitations), [Docker](https://guides.hackclub.app/index.php/Docker), and [PM2](https://guides.hackclub.app/index.php/PM2).

## Native apps

The native apps open the hosted editor directly using the platform web view. On first launch they take you to Hack Club sign-in, which returns you to the editor. They require a connection to the hosted service.

- Windows 64-bit uses the WebView2 Runtime. Build with `powershell -File scripts/build-windows.ps1`.
- macOS 12+ uses WebKit. Build the universal DMG on macOS with `sh scripts/build-macos.sh`.
- Android 8+ uses Android WebView. With Java 17, Gradle 8.9, and Android SDK 35, run `gradle -p native/android assembleDebug` and copy the APK to `downloads/HackCode-Android.apk`.

The native builds workflow can build all three platforms on GitHub Actions. Copy the resulting artifacts into `downloads/` using the filenames in the workflow and sync to Nest. The landing page shows a download when its file is present. The included Windows executable is unsigned, and the Android workflow produces a development-signed APK. macOS distribution may require signing and notarization.

## Checks and credits

Run `node scripts/smoke-workspace.js` for Explorer and GitHub workflow browser checks. GitHub responses are simulated in these checks. Run `npm test` for server tests, `node scripts/smoke-browser.js` for browser checks, and `npm run test:languages` to exercise all catalog entries in a browser. The language check verifies grammar loading, text preservation, filename detection, representative syntax colors, and the language-mode picker. Microsoft Edge is required by default. Set `BROWSER_CHANNEL` to another Playwright Chromium channel if needed.

Language assets use [Prism](https://prismjs.com/), [Starry Night](https://github.com/wooorm/starry-night), [Shiki](https://shiki.style/), [Devicon](https://devicon.dev/), and [VSCode Icons](https://github.com/vscode-icons/vscode-icons). License notices are included with the bundled assets.
