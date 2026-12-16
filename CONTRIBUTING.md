# Contributing to RepoPeek

Bug reports, scanner rules, translations and documentation fixes are welcome. For a false positive or missed detection, include the expected result, the actual result and a minimal harmless example. Replace sensitive details and suspicious live links with placeholders.

Contributions to RepoPeek are covered by the [MIT License](LICENSE). Please submit only material you have the right to contribute.

## Share a small example

Follow the [JSON example guide](examples/README.md). Submit one minimal, harmless pair per file. A new idea can start as a detection issue with no code. Read our [community guidelines](CODE_OF_CONDUCT.md) before posting.

## Making a change

Fork the project, create a branch and open a pull request against `main`. Describe the user-visible change and how you verified it. The maintainer reviews community pull requests before merging. For a larger change to scan scope or permissions, opening an issue first gives maintainers and contributors a chance to agree on the approach.

Write commit subjects as `type: subject` or `type(scope): subject`. See the [commit message conventions](AGENTS.md#commit-messages) for the supported types and examples.

## Scanner changes

Treat scanned content as data. Never run a fixture, install a scanned project's dependencies or follow URLs supplied by a repository. Keep acquisition, rules and presentation separate. Use commit-pinned evidence for repository files and identify incomplete checks in the report.

For a new rule, include a harmless example that should trigger it and a similar example that should pass. Update the scope documentation and all three locale files when the report changes.

## Local checks

From the project root, install RepoPeek's own dependencies with `npm ci`. Run `npm test`, `npm run typecheck` and `npm run build`. For changes to the browser scanning flow, also run `npm run test:e2e` with Chrome installed. Include the results in the PR and mention any checks you could not run.

## Opening an issue

Search [existing issues](https://github.com/sanyu1225/RepoPeek/issues) first. Use the [issue chooser](https://github.com/sanyu1225/RepoPeek/issues/new/choose) for bugs, detection feedback and feature requests. Tell us which interface you used and whether the relevant checks completed. For security issues in RepoPeek, follow [SECURITY.md](SECURITY.md).

## Pull request workflow

1. Fork the repository on GitHub, clone your fork and create a branch from an up-to-date `main`.
2. Make a focused change. Keep formatting-only edits separate. For detection work, start with a regression test in `packages/scanner/test`. For web behavior, use `apps/web/test` or `test/npm-browser.test.mjs`.
3. Run the local checks above. For extension changes, run `npm run test:chrome --workspace=@repopeek/browser-extension`. See [development](docs/development.md) for packaging instructions.
4. Review the diff for private data. Push the branch to your fork and [open a pull request](https://github.com/sanyu1225/RepoPeek/compare) with this repository's `main` as the base. Link the relevant issue if one exists and fill in the PR template.
5. Respond to review comments and push follow-up commits to the same branch. Explain any remaining limitations.

## Updating threat intelligence

Cite a primary public advisory, include only reviewed package identities or defanged hostnames, and add negative controls. For npm versions, update the reviewed list in `packages/scanner/scripts/refresh-npm-advisories.mjs`, regenerate the snapshot with that script and review the diff. Run it again with `--check` to compare against OSV. Never download a suspect package for a test. For evaluation changes, record the sample selection and incomplete checks in [evaluation](docs/evaluation.md).
