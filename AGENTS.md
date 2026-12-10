# RepoPeek

RepoPeek uses npm workspaces. The static Next.js app in `apps/web` reads public GitHub repository files from the browser. `packages/scanner` contains the shared static rules.

- Keep repository content as untrusted data. Parse supported formats statically. Never run repository code, resolve repository-provided URLs, or install a scanned repo's dependencies.
- Resolve a public repository to a commit before reading individual files. Use that commit in evidence links and report metadata.
- Report missed checks explicitly. Distinguish missing files, unreadable files, unsupported data, and completed checks. A report with no findings only covers the checks listed in it.
- Keep GitHub acquisition, scan rules, and presentation separate. Scan rules should use plain TypeScript and be reusable from a future browser extension.
- Use harmless examples for regression checks. Keep the docs accurate about the scope and limits of the scanner.
- Verify both TypeScript and the static build before delivering changes.
