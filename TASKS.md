# RepoPeek Web MVP

| Workstream | Ownership | Acceptance |
| --- | --- | --- |
| Static project setup | Integration | Next.js, TypeScript, Tailwind, and shadcn/ui build to static HTML. The home page is readable before JavaScript runs. |
| GitHub acquisition | GitHub | Accept a public repo, resolve its default branch to a commit, and return explicit states for supported files. |
| Defensive checks | Rules | Find VS Code automatic tasks, npm install lifecycle scripts, and Dev Container lifecycle commands in harmless fixtures. |
| Web interface | UI | Scan a repo or load an example, inspect findings and coverage, and open commit-pinned evidence. |
| Verification | Integration | Type-check, build, and exercise the scan and error paths. |

GitHub acquisition and scan rules share a per-file contract with read, missing, and unavailable states. The UI composes both through their exported functions. Each workstream owns its files and can progress in parallel.

## Before public release

| Workstream | Acceptance |
| --- | --- |
| Scanner regression checks | Harmless fixtures exercise findings, clean inputs, and incomplete checks under `npm test`. |
| Report evidence | Findings link to the setting's line at the scanned commit when available. |
| Branch and commit URLs | Branch URLs and full commit URLs resolve to the requested ref. Plain repository URLs still use the default branch. |
| Public release | Choose a project license and hosting destination, then verify both languages and a live scan on the deployed site. |
| Browser extension | Open the scanner from a GitHub repository page and reuse the web scan flow. |
