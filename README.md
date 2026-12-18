<p align="center">
  <img src="apps/web/public/repopeek-icon.svg" width="76" height="76" alt="RepoPeek">
</p>
<h1 align="center">RepoPeek</h1>
<p align="center">
  <strong>Scan before you clone.</strong><br>
  Spot suspicious code, known malicious npm versions, and hidden startup commands in unfamiliar repositories.
</p>
<p align="center">
  <strong>English</strong> · <a href="README.zh-TW.md">繁體中文</a> · <a href="README.zh-CN.md">简体中文</a>
</p>
<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT"></a>
  <a href="https://github.com/sanyu1225/RepoPeek/actions/workflows/ci.yml"><img src="https://github.com/sanyu1225/RepoPeek/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="packages/scanner"><img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript"></a>
  <a href="https://chromewebstore.google.com/detail/repopeek/phkajpfondahpgkbfiionffonpdgopji"><img src="https://img.shields.io/badge/Chrome_Web_Store-Add_to_Chrome-1967D2" alt="Chrome Web Store"></a>
</p>
<p align="center">
  <a href="https://repopeek.dev/"><strong>Try RepoPeek</strong></a> ·
  <a href="docs/scan-coverage.md">Scan coverage</a> ·
  <a href="docs/evaluation.md">Evaluation</a> ·
  <a href="CONTRIBUTING.md">Contribute</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

[![RepoPeek sample report showing findings and coverage details](docs/media/demo.gif)](https://repopeek.dev/)

## Why RepoPeek?

A recruiter sends you a coding assignment. The README says to open it in VS Code and run `npm install`. What could start before you even run the app?

RepoPeek checks for tasks that run when a workspace opens, install scripts, and dependency versions flagged in published advisories. It reads files as data, **without running the target project or installing its dependencies**.

## Try a scan

1. [Open RepoPeek](https://repopeek.dev/) and select **Try an example**, or paste a public repository URL.
2. Start with **High risk**. Follow a finding to the file and line that triggered it. For a workspace task, check what command runs and what triggers it.
3. Open **Coverage details**. Distinguish absent files from unreadable files, unsupported formats, and checks that reached a limit. Ask the sender about unexpected setup steps.

**A clean report covers only completed checks.** Static analysis can miss behavior assembled at runtime and flag legitimate tools. A report cannot establish that a repository is safe or a recruiter is genuine.

## Choose a scanning method

| Method | Best for | Data access |
| --- | --- | --- |
| [Web app](https://repopeek.dev/) | Public GitHub, GitLab and Bitbucket repositories, plus experimental Gitee support | Your browser contacts the provider and may fetch selected public npm archives |
| [Local folder or ZIP](https://repopeek.dev/) | Private assignments and snapshots | Files stay in your browser. Registry downloads are skipped |
| [CLI](#cli) | Offline scans and automation | Reads a directory using bundled rules and advisories |
| [Chrome extension](https://chromewebstore.google.com/detail/repopeek/phkajpfondahpgkbfiionffonpdgopji) | Early warnings on public GitHub repositories | Checks a subset of rules and links to the full scanner |
| [GitHub Action](docs/development.md#scan-a-directory-offline) | Checking a checkout in CI | Installs RepoPeek in isolation and prints counts only |

## What gets checked

| Area | Examples |
| --- | --- |
| Editor and startup | VS Code folder-open tasks, Dev Container commands, npm lifecycle scripts and Git hooks |
| Dependencies | Known malicious npm versions, lockfiles, nested declarations and selected package archives |
| Source code | JS/TS data flows, Python deserialization, decoded input reaching execution and selected credential flows into requests |
| Project files | Shell and workflow commands, Python packaging, MCP settings, AI instructions and binary headers |
| Social engineering | Setup instructions, clipboard replacement and historical network indicators |

For public repositories, RepoPeek resolves a revision before reading files. Evidence links point to the scanned commit even if the branch moves. Review exported reports before sharing them. Paths and labels may contain private information. See [coverage and limits](docs/scan-coverage.md).

## Examples from reported incidents

| Harmless reconstruction | Recorded result |
| --- | --- |
| Two dependency declarations from the SlowMist interview investigation | Both versions flagged as high risk |
| Five historical hostnames from the Socket interview campaign report, stored as plain text | Five findings for review. Lookalike suffixes did not match |

These cases test known indicators. They cannot predict detection rates for new campaigns. [See sources, test inputs and results for eight comparison projects](docs/evaluation.md). All eight samples had incomplete checks.

## Run locally

Use Node.js 24 and npm for development. CI tests Node.js 24 (24.24.0 or later) and 26 (26.15.1 or later). With nvm, run `nvm install` from the RepoPeek checkout before `npm ci`. Install only RepoPeek’s dependencies in a trusted checkout. Keep the assignment in a separate directory.

```sh
git clone https://github.com/sanyu1225/RepoPeek.git
cd RepoPeek
npm ci
npm run dev
```

Open [localhost:3000](http://localhost:3000). The production build exports a static site.

### CLI

From the RepoPeek checkout, scan a sibling directory offline.

```sh
npm run build:cli
node apps/cli/dist/repopeek.cjs ../assignment --json --fail-on high
```

Exit code `1` means the risk threshold was reached. Otherwise, `2` indicates an error or unavailable checks under `--strict`. Inspect `incomplete` and `checks` even on exit code `0`.

### GitHub Actions

On Linux with Node.js 24 or 26, disable credential persistence when checking out the target. Pin the [RepoPeek action](action.yml) to a trusted full commit SHA. [Configure the scan path, risk threshold and strict mode](docs/development.md#scan-a-directory-offline).

## Contributing

- **Share a detection idea** with a [harmless JSON example](examples/README.md) and a similar case that should pass. Run `npm run test:examples` or [report a missed detection or false positive](https://github.com/sanyu1225/RepoPeek/issues/new?template=detection.yml).
- [File a bug](https://github.com/sanyu1225/RepoPeek/issues/new?template=bug.yml), [suggest a feature](https://github.com/sanyu1225/RepoPeek/issues/new?template=feature.yml), or help translate the [web interface](apps/web/src/i18n).
- **Submit a change** from a branch on your fork. Run the checks below before [opening a pull request](https://github.com/sanyu1225/RepoPeek/compare) against `main`.

```sh
npm test
npm run typecheck
npm run build
```

Read the [contribution guide](CONTRIBUTING.md), [community guidelines](CODE_OF_CONDUCT.md) and [development guide](docs/development.md).

## Security

Keep private code, secrets, live malicious links and executable samples out of public issues and pull requests. [Report vulnerabilities in RepoPeek privately](SECURITY.md).

## License

[MIT](LICENSE). Third-party dependencies retain their respective licenses. [Build notices](docs/development.md#release-candidates) accompany the packaged files.
