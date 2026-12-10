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

## Completed development batch

| Task | Area | Acceptance |
| --- | --- | --- |
| Trace React startup | Shared launch scanner | Follow conventional Create React App and `react-app-rewired` entry points from recognized npm scripts. Report custom or unresolved launch steps. Verify with harmless source fixtures. |
| Show coverage by rule | Web report | Show completed, missing and unverified checks for configuration, launch scripts, dependencies and static web. Users can locate the file or entry point and reason behind an incomplete check. |
| Match known malicious npm versions | Shared dependency scanner | Check manifest declarations even when the lockfile is absent. Distinguish an exact known version from a version range that could resolve to it. Link findings to a public advisory. |

## Follow-up tasks

| Task | Acceptance |
| --- | --- |
| Trace network responses into dynamic execution | Recognize direct assignments from supported HTTP calls into execution APIs. Keep the existing co-occurrence finding for cases where data flow remains unverified. |
| Improve large repository scans | Add cancellation, reuse reads from the same pinned revision, and continue file discovery when a host returns a truncated tree. Report failures that prevent complete discovery. |
| Verify release compatibility | Run type checks, unit tests and static build in CI. Verify that extension alerts lead to matching evidence in the hosted web version. |
| Add Python entry checks | Inspect supported Python startup files and flag loading local serialized models with APIs such as pickle or joblib. Treat artifacts as data and never load them. |
