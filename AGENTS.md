# RepoPeek

RepoPeek uses npm workspaces. The static Next.js app in `apps/web` reads public GitHub repository files from the browser. `packages/scanner` contains the shared static rules.

- Keep repository content as untrusted data. Parse supported formats statically. Never run repository code, resolve repository-provided URLs, or install a scanned repo's dependencies.
- Resolve a public repository to a commit before reading individual files. Use that commit in evidence links and report metadata.
- Report missed checks explicitly. Distinguish missing files, unreadable files, unsupported data, and completed checks. A report with no findings only covers the checks listed in it.
- Keep GitHub acquisition, scan rules, and presentation separate. Scan rules should use plain TypeScript and be reusable from a future browser extension.
- Use harmless examples for regression checks. Keep the docs accurate about the scope and limits of the scanner.
- Verify both TypeScript and the static build before delivering changes.

## Commit messages

Use `<type>: <subject>` for every new commit. Use `<type>(<scope>): <subject>` when a short scope such as `web`, `extension`, or `scanner` helps identify the change.

| Type | Use it for |
| --- | --- |
| `feat` | A new user-facing feature or detection rule. |
| `fix` | A correction to existing behavior. |
| `core` | An internal change to the shared scanner, repository acquisition, or report model. Use `feat` or `fix` when the primary change adds or corrects scan behavior. |
| `doc` | Documentation-only changes, including contributor and agent instructions. |
| `test` | Test or fixture changes without a production behavior change. |
| `ci` | Changes to continuous integration, automation checks, or release workflows. |
| `chore` | Routine maintenance such as dependency updates or tooling configuration. |

- Write the subject in English. Start with an imperative verb, omit the final period, and keep the first line at or below 72 characters, including the prefix.
- Give each commit one clear purpose. Choose the type for the main change when it includes related tests or documentation. Stage and review only files that belong to that commit.
- When context is needed, add a blank line and explain why the change was made in the body.

```text
feat: Detect clipboard overwrites in static pages
fix(scanner): Preserve evidence when a file is missing
core: Share the commit-pinned repository reader
doc: Define commit message conventions
test: Cover truncated GitHub file trees
ci: Verify the static build and browser extension
```
