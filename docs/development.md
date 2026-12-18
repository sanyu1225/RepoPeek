# Development and deployment

[Back to RepoPeek](../README.md) · [Contribution guide](../CONTRIBUTING.md)

## Scan a directory offline

Run these commands in a trusted RepoPeek checkout after installing RepoPeek's own dependencies. Point the CLI at a separate directory.

```sh
npm run build:cli
node apps/cli/dist/repopeek.cjs ../assignment --json --fail-on high
```

The CLI skips node_modules and Git metadata except local hooks. It reports unsupported entries such as symlinks, limits traversal to 50,000 entries and caps total reads at 128 MiB. It never fetches registry archives. Exit code 1 indicates a finding at the selected threshold (high by default, review includes high, never disables this gate). Exit code 2 indicates an error or, with `--strict`, unavailable checks when the risk gate has not already failed. Check the JSON `incomplete` field even when the exit code is zero.

For GitHub Actions on Linux with Node.js 24 or 26, check out the target with credential persistence disabled. Reference this repository's composite action at a trusted full commit SHA containing `action.yml`. Set `path` relative to the workspace, `fail-on` to high, review or never, and `strict` to true or false. The action installs RepoPeek's locked dependencies in a temporary directory and prints counts only. Never load an action from an untrusted target checkout.

## Project layout

- `apps/cli` builds the offline directory scanner.
- `apps/browser-extension` contains the Manifest V3 extension.

- `apps/web` is the statically exported Next.js site, including repository acquisition and translations.
- `packages/scanner` holds the runtime-independent TypeScript rules, findings, and source-line mapping.

Run the following commands from the repository root.

## Build

```sh
npm test
npm run typecheck
npm run build
```

Run `npm run test:e2e` with Chrome installed (or set `CHROME_PATH` to its executable) to verify the browser worker, package archives, pinned evidence, history, print layout and local inputs using intercepted fixtures.

Use the latest Node.js 24 patch for development (`nvm install` from the repository root). The two supported lines start at 24.24.0 and 26.15.1. The required `verify` check passes only when both matrix jobs succeed.

On both Node.js 24 and 26, CI runs the test suite, TypeScript checks, static build, and browser checks for the Web scanner and packaged extension. Set `REPOPEEK_TEST_SITE=https://repopeek.dev` when running `node --test test/npm-browser.test.mjs` to verify the deployed Web scanner against the release fixtures.

Serve the generated `apps/web/out/` directory on a static host. No backend service is required.

## Try the Chrome extension locally

1. Run `npm ci` and `npm run build --workspace=@repopeek/browser-extension`.
2. Open `chrome://extensions`, enable Developer mode, and load `apps/browser-extension/extension` as an unpacked extension.
3. Open a GitHub repository, branch or commit page. The popup can open that target on repopeek.dev. Enable automatic checking to display on-page warnings for selected script, clipboard, README and JS/TS source findings.

Automatic checks anonymously read public GitHub API and raw file endpoints. They inspect npm launch paths, folder-open VS Code tasks that pipe download output into a shell, clipboard overwrites, README instructions and JS/TS source under the same limits as the web scanner. A README download piped to an interpreter alone produces a yellow toolbar badge and a popup notice. Encoded PowerShell examples can still trigger a banner. Banners stay until dismissed by default, with optional timeouts of 5, 10, 15 or 30 seconds. The banner prioritizes high-risk matches and shows one finding. The popup shows scan status and the resolved revision. A warning opens a full web scan at that commit and focuses the matching evidence. Completed results are cached in worker memory by repo, commit and rule version. Missing warnings do not indicate a clean scan: unsupported pages, read failures and other rules such as third-party dependency checks are outside the automatic alert flow.

The extension checks the folder-open task while fetching the pinned tree. High-priority task and launch findings can appear while the remaining checks run. The popup reports progress and marks incomplete scans. Tabs viewing the same target share a scan until the last tab leaves. Successful public file reads can be reused across revisions only when repository, path and blob ID match. The in-memory cache holds up to 512 files within an 8 MiB budget. Turning off automatic checks clears it. Cross-file analysis runs again for new commits.

To time the packaged extension, run `node e2e/benchmark.mjs` inside `apps/browser-extension` after packaging. Pass a locally built version number to compare an earlier ZIP. The benchmark simulates 20 ms per request for a task and 1,000 small TypeScript files. It measures time to the first warning and completion separately. Network conditions and file complexity vary on GitHub.

Build the store ZIP with `npm run package --workspace=@repopeek/browser-extension`. Verify the packaged archive in Chrome with `npm run test:chrome --workspace=@repopeek/browser-extension`. The public extension privacy notice is served at `/privacy.html`.


## Release candidates

From a clean trusted checkout with Node.js 24, npm, zip, unzip and Chrome, run the following commands after `npm ci`.

```sh
npm test
npm run typecheck
npm run build
node --test test/npm-browser.test.mjs
npm run test:chrome --workspace=@repopeek/browser-extension
npm run package:candidate
```

The last command packages the existing builds under `release-candidate/`. It checks archive integrity, the extension version, license files and third-party notices, then writes SHA-256 checksums. Only distribute the three archives listed in the latest `SHA256SUMS`. Regenerate all builds after a source change.

A manual CI run stores the Node.js 24 candidate as a GitHub Actions artifact for seven days. It does not create tags, publish releases, deploy the website or submit the extension. Before publishing, review the changelog, verify the extension permissions on a clean Chrome profile and test the deployed site in all three languages. The optional hosted CI check uses intercepted fixtures. A live scan of a trusted public repository is a separate check.

Each archive includes `THIRD_PARTY_NOTICES.txt`. CLI and extension notices use esbuild inputs. Web notices include non-optional production packages from the lockfile and available top-level Next.js compiled dependency licenses. This broader inventory can include build-only packages. Review entries marked as lacking a separate license file and any additional assets before redistribution.

To refresh the README media after a static build, run `node scripts/capture-demo.mjs` with Chrome and FFmpeg installed. The capture uses only the built-in sample.
