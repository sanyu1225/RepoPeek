# Contributing to RepoPeek

Bug reports, scanner rules, translations and documentation fixes are welcome. For a false positive or missed detection, include the expected result, the actual result and a minimal harmless example. Replace sensitive details and suspicious live links with placeholders.

## Making a change

Fork the project, create a branch and open a pull request against `main`. Describe the user-visible change and how you verified it. The maintainer reviews community pull requests before merging. For a larger change to scan scope or permissions, opening an issue first gives maintainers and contributors a chance to agree on the approach.

Write commit subjects as `type: subject` or `type(scope): subject`. See the [commit message conventions](AGENTS.md#commit-messages) for the supported types and examples.

## Scanner changes

Treat scanned content as data. Never run a fixture, install a scanned project's dependencies or follow URLs supplied by a repository. Keep acquisition, rules and presentation separate. Use commit-pinned evidence for repository files and identify incomplete checks in the report.

For a new rule, include a harmless example that should trigger it and a similar example that should pass. Update the scope documentation and all three locale files when the report changes.

## Local checks

From the project root, install RepoPeek's own dependencies with `npm ci`. Run `npm test`, `npm run typecheck` and `npm run build`. For changes to the browser scanning flow, also run `npm run test:e2e` with Chrome installed. Include the results in the PR and mention any checks you could not run.
