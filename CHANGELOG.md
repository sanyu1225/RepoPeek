# Changelog

## Unreleased

### Added

- Public repository scans pinned to a commit, local ZIP and folder scans, and a CLI for offline checks.
- Static checks for editor configuration, startup scripts, dependency versions, JS/TS and Python data flows, automation, AI tool settings and selected binary headers.
- Evidence links, coverage details, report export and optional saved revision comparisons.
- A Chrome extension with optional warnings for selected checks on public GitHub repositories.
- Community detection examples with paired controls and an offline test runner.
- An isolated GitHub Action and a manual workflow for collecting release candidates.

### Changed

- Show high-priority editor and launch warnings while the extension continues scanning. Share active scans across tabs and reuse unchanged public files in worker memory.
- Run independent web and source checks in parallel for eligible large remote scans.
- Combined language choices into one dropdown and made the homepage magnifier loop when motion is enabled.
- Added nested npm declaration checks and expanded the bundled advisory catalog.

### Limitations

- The extension runs a subset of the web checks. Offline scans skip registry downloads. See [scan coverage](docs/scan-coverage.md) for details.
