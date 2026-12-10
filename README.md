# RepoPeek

Scan a public repository for common automatic execution settings before opening or installing it. The application runs in the browser and uses the hosting provider’s public endpoints.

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

Run `npm run test:e2e` with Chrome installed (or set `CHROME_PATH` to its executable) to verify npm archive scanning through the built web UI using local fixtures.

The CI workflow runs the test suite, TypeScript checks, static build, and browser checks for the Web scanner and packaged extension. Set `REPOPEEK_TEST_SITE=https://repopeek.dev` when running `node --test test/npm-browser.test.mjs` to verify the deployed Web scanner against the release fixtures.

Serve the generated `apps/web/out/` directory on a static host. No backend service is required.

## Scan scope

The web scanner accepts project home URLs on github.com, gitlab.com (including subgroups), bitbucket.org and gitee.com (experimental). The Chrome extension currently targets GitHub. All file reads use a resolved commit. Self-hosted instances are outside the supported host list.

On GitHub, use a repository URL or `owner/repo` to scan the default branch. To scan a specific version, paste its GitHub branch URL (`/tree/<branch>`) or commit URL (`/commit/<full SHA>`).

RepoPeek pins the scan to a commit and reads root npm, VS Code, and Dev Container configuration files. VS Code checks include folder-open tasks and terminal profiles that pass shell command arguments, including profiles selected as the default in the workspace. When the scanner can locate a setting, the report links to its line at that commit. The web report groups coverage into configuration, launch scripts, dependencies, static web, and Python checks and lists the reasons for incomplete checks. It does not inspect every file or dependency. On GitHub, RepoPeek attempts a bounded directory walk when the recursive file inventory is incomplete. It reuses pinned file reads during each scan. Live scans are subject to GitHub's availability and anonymous API limits, and you can cancel a Web scan while it is running.

On GitHub, the static web check scans HTML and JavaScript in the pinned file tree in batches. It starts with root and public index pages and their directly linked scripts, then checks other HTML pages and standalone JavaScript files, including JSX. The report records file tree failures, truncation and per-file read failures. It reads up to 1 MiB per file and accepts saved `.js.download` and `.mjs.download` assets. It flags a recognizable document or window copy handler that sets plain-text clipboard data and cancels the default copy action. The report links to the write for manual review. The rule covers inline callbacks and directly named local handlers. Browser execution, script imports, dynamically loaded scripts, and external resources are outside this check. A custom HTML base URL prevents following that page’s script references.

The npm trace follows direct Node.js scripts and script aliases during install hooks and project startup. Startup coverage includes Vite module entries referenced by the root index.html, conventional Next.js pages, layouts and configuration, and conventional Create React App and react-app-rewired entries and configuration. Traced sources can use JavaScript, TypeScript, JSX, or TSX. It flags files where a network request (`fetch()`, Node.js HTTP(S) `get()` or `request()`, or calls to an imported Axios client, including aliases) appears together with dynamic code evaluation or a child-process import for manual review. Reports distinguish child_process imports from statically identified spawn() and exec() call sites, including imported aliases. A call site does not establish runtime execution. The trace handles statically recognizable segments in shell chains and pipes, local custom Vite roots and config paths, and Next.js project directories. For supported direct local data flows, the report identifies a request whose response reaches an evaluation API. It also reports network and execution signals in the same launch trace when it cannot establish a data flow. The checks are static and do not establish runtime execution. Literal sh and bash script entries are read as text. The trace follows simple nested shell and Node.js commands and flags literal curl or wget pipelines into sh or bash with line evidence. Unsupported shell statements stop that file’s trace and are reported as incomplete. Shell expansion, framework-generated routes and computed imports can leave checks incomplete.

The web dependency check compares npm declarations and supported lockfiles with a small bundled list of published malicious versions. It links to the advisory and distinguishes a declared exact version, a range that could include it, and a lockfile match. Direct declarations can be checked when no lockfile is available. The catalog contains reviewed exact versions and is bundled locally. Maintainers can refresh or verify it with `node packages/scanner/scripts/refresh-npm-advisories.mjs` or by adding `--check`. The command reads advisory metadata from OSV.

For npm package-lock, pnpm lockfile versions 5/6/9, and Yarn Classic or modern yarn.lock files, the scanner reads at most four registry packages, prioritizing packages with install scripts, and verifies archive SHA-512 against the lockfile when available. Modern Yarn pins the npm version but checksums its own cache format. For those entries RepoPeek verifies the public registry archive against the exact-version registry metadata and marks the Yarn checksum unverified. Workspace, patch and other unsupported resolutions can leave checks incomplete. The root packageManager selects the lockfile when declared, otherwise the first present npm, pnpm, or Yarn lockfile is used in that order. It checks up to 16 supported source files per package within size limits. The scanner follows npm script aliases and local Node.js imports from preinstall, install, and postinstall before spending the remaining file budget on other archive entries. Findings include the hook chain and can correlate signals across files reached by the same hook. Unresolved hook commands are reported as incomplete. Unverified archives, unsupported package sources, and files beyond those limits are reported as incomplete. Reports distinguish checks that completed from items the scanner could not verify.

On GitHub, the Web scanner inspects conventional Python entry files, including `setup.py`, `__main__.py`, and Streamlit pages. It flags statically recognizable calls to imported pickle or joblib deserializers for review. It reads Python source as text and does not inspect the model artifacts or execute the application. Jupyter Notebook cells and other Python modules are outside this check.

## Try the Chrome extension locally

1. Run `npm ci` and `npm run build --workspace=@repopeek/browser-extension`.
2. Open `chrome://extensions`, enable Developer mode, and load `apps/browser-extension/extension` as an unpacked extension.
3. Open a GitHub repository, branch or commit page. The popup can open that target on repopeek.dev. Enable automatic checking to display on-page warnings for selected launch-script and clipboard findings.

Automatic checks anonymously read public GitHub API and raw file endpoints. They inspect npm launch paths, folder-open VS Code tasks that pipe download output into a shell, and clipboard overwrites in HTML and local scripts under the same limits as the web scanner. The popup shows scan status and the resolved revision. A warning opens a full web scan at that commit and focuses the matching evidence. Completed results are cached in worker memory by repo, commit and rule version. Missing warnings do not indicate a clean scan: unsupported pages, read failures and other rules such as third-party dependency checks are outside the automatic alert flow.

Build the store ZIP with `npm run package --workspace=@repopeek/browser-extension`. Verify the packaged archive in Chrome with `npm run test:chrome --workspace=@repopeek/browser-extension`. The public extension privacy notice is served at `/privacy.html`.

## Contributing

Community pull requests are welcome. See the [contribution guide](CONTRIBUTING.md) for scanner conventions, local checks and the review process.
