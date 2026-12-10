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

RepoPeek pins the scan to a commit and reads root npm, VS Code, and Dev Container configuration files. When the scanner can locate a setting, the report links to its line at that commit. It reports the settings it recognizes and the checks it could not finish. It does not inspect every file or dependency. Live scans are subject to GitHub's availability and anonymous API limits.
