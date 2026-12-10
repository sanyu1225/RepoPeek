# RepoPeek

Scan a public GitHub repository for common automatic execution settings before opening or installing it. The application runs in the browser and uses GitHub's public endpoints.

## Run locally

Requires Node.js 20.9 or later.

```sh
npm ci
npm run dev
```

Open http://localhost:3000. Try the built-in example or enter a public GitHub repository.

## Project layout

- `apps/web` is the statically exported Next.js site, including GitHub acquisition and translations.
- `packages/scanner` holds the runtime-independent TypeScript rules, findings, and source-line mapping.

Run the following commands from the repository root.

## Build

```sh
npm test
npm run typecheck
npm run build
```

Serve the generated `apps/web/out/` directory on a static host. No backend service is required.

## Scan scope

Use a repository URL or `owner/repo` to scan the default branch. To scan a specific version, paste its GitHub branch URL (`/tree/<branch>`) or commit URL (`/commit/<full SHA>`).

RepoPeek pins the scan to a commit and reads root npm, VS Code, and Dev Container configuration files. VS Code checks include folder-open tasks and terminal profiles that pass shell command arguments, including profiles selected as the default in the workspace. When the scanner can locate a setting, the report links to its line at that commit. It reports the settings it recognizes and the checks it could not finish. It does not inspect every file or dependency. Live scans are subject to GitHub's availability and anonymous API limits.

The startup trace follows direct Node.js scripts (including custom npm script names), Vite module entries referenced by the root index.html, and conventional Next.js root pages, layouts, and configuration. Traced sources can use JavaScript, TypeScript, JSX, or TSX. It flags files where fetch appears together with dynamic code evaluation or a child-process import for manual review. Framework results are partial. Custom routing, generated entry points, computed imports, and third-party code fall outside the trace. Reports distinguish checks that completed from items the scanner could not verify.

## Try the Chrome extension locally

1. From the repo root, run `npm run build`, then serve the static files with `python3 -m http.server 3477 --bind 127.0.0.1 --directory apps/web/out`.
2. In `chrome://extensions`, enable Developer mode and load `apps/browser-extension/extension` as an unpacked extension.
3. Visit a public GitHub repository, branch, or commit page. Open RepoPeek from the toolbar and choose **Open in RepoPeek**. The scanner opens with the URL filled in. Choose **Scan repository** when ready.

The extension uses Chrome's `activeTab` permission and reads only the active tab's URL when opened. Its current destination is the local static preview. It passes the GitHub URL in the fragment, which is not sent to the web host in the page request.
