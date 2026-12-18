# RepoPeek

[![License MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/sanyu1225/RepoPeek/actions/workflows/ci.yml/badge.svg)](https://github.com/sanyu1225/RepoPeek/actions/workflows/ci.yml)
[![Add RepoPeek to Chrome](https://img.shields.io/badge/Chrome_Web_Store-Add_to_Chrome-1967D2)](https://chromewebstore.google.com/detail/repopeek/phkajpfondahpgkbfiionffonpdgopji)

**Review an unfamiliar repository before you open it in an editor, install dependencies or run a coding assignment.**

RepoPeek reads files as data. It flags suspicious startup commands, dependency versions and source patterns, then shows the evidence and which checks could not finish. It never runs the target project or installs its dependencies.

[Open the scanner](https://repopeek.dev) · [Scan coverage](docs/scan-coverage.md) · [Evaluation](docs/evaluation.md) · [Contribute](CONTRIBUTING.md) · [Report an issue](https://github.com/sanyu1225/RepoPeek/issues/new/choose)

[![RepoPeek homepage with the repository input, local file controls and a report preview](docs/media/home.png)](docs/media/demo.gif)

[Watch a short demo of the sample report](docs/media/demo.gif) · [See what's changed](CHANGELOG.md)

## Review a coding assignment

1. Open the scanner and paste a public repository URL. Try the built-in example first if you want to see a report without choosing a project.
2. Review **High risk** findings first. Follow the file and line links to the scanned commit. For example, a task that starts when a workspace opens deserves attention before you launch your editor.
3. Check **Coverage** for unreadable files, unsupported formats and analysis limits. Ask the sender about unexpected setup steps or unexplained dependencies before proceeding.

**An empty report does not establish that a repository is safe or a recruiter is genuine.** Static analysis can miss behavior assembled at runtime. Legitimate tools can also match these rules.

## Choose a scanning method

| Method | Best for | Data access |
| --- | --- | --- |
| [Web app](https://repopeek.dev) | Public repositories on GitHub, GitLab, Bitbucket and experimental Gitee support | Your browser contacts the provider and may fetch selected public npm archives |
| Local folder or ZIP | Private assignments and snapshots | Files stay in the browser. Registry downloads are skipped |
| [Command line](#scan-a-directory) | Offline checks and local automation | Reads a directory with the bundled rules and advisory catalog |
| [Chrome extension](https://chromewebstore.google.com/detail/repopeek/phkajpfondahpgkbfiionffonpdgopji) | Optional warnings while browsing public GitHub projects | Checks a subset of rules and links to the full report |
| [GitHub Action](docs/development.md#scan-a-directory-offline) | Checking a checkout in CI | Installs the scanner in isolation and reports counts |

Public scans resolve a revision before reading files. The report can link back to that commit even if a branch moves. Review exported reports before sharing them. Paths and labels may contain private information.

## What gets checked

| Area | Examples |
| --- | --- |
| Editor and startup | VS Code folder-open tasks, Dev Container commands, npm lifecycle scripts and Git hooks |
| Dependencies | Published malicious npm versions, supported lockfiles, nested declarations and selected package archives |
| Source code | JS/TS data flows, Python deserialization, decoded input reaching execution and selected credential flows into requests |
| Project files | Shell and workflow commands, Python packaging, MCP settings, AI instructions and binary headers |
| Social engineering | Setup instructions, clipboard replacement and historical network indicators |

See [rule coverage and limits](docs/scan-coverage.md) for supported formats and [evaluation results](docs/evaluation.md) for incident-based examples and open-source controls.

## Run locally

Use Node.js 22 and npm. Run the following commands in a trusted checkout of RepoPeek.

```sh
git clone https://github.com/sanyu1225/RepoPeek.git
cd RepoPeek
npm ci
npm run dev
```

Visit [localhost:3000](http://localhost:3000). The web app exports to static files and requires no application server in production.

### Scan a directory

Keep the assignment in a separate directory. Run these commands from the RepoPeek checkout.

```sh
npm run build:cli
node apps/cli/dist/repopeek.cjs ../assignment --json --fail-on high
```

Exit code `1` means the selected risk threshold was reached. Exit code `2` indicates a scan error or unavailable checks under `--strict` when the risk threshold was not reached. Inspect `incomplete` and `checks` even on exit code `0`.

## Contributing

**Share a detection example without writing scanner code.** Copy a [small JSON example](examples/README.md), add a harmless match and a similar case that should pass, then run `npm run test:examples`. To suggest a pattern without a pull request, use the detection form below.

Bug reports, translations and documentation improvements are welcome. Please follow the [community guidelines](CODE_OF_CONDUCT.md).

- **Found a false positive or missed detection?** [Report a detection issue](https://github.com/sanyu1225/RepoPeek/issues/new?template=detection.yml) with the expected result and a minimal harmless example.
- **Something broke?** [File a bug](https://github.com/sanyu1225/RepoPeek/issues/new?template=bug.yml) with your platform, steps and observed behavior.
- **Have an idea?** [Propose a feature](https://github.com/sanyu1225/RepoPeek/issues/new?template=feature.yml) and describe who it helps.
- **Ready to submit a change?** Fork the repository, branch from `main`, run the checks below and [open a pull request](https://github.com/sanyu1225/RepoPeek/compare). Include a matching example and a benign control for new rules.

```sh
npm test
npm run typecheck
npm run build
```

Read the [contribution guide](CONTRIBUTING.md) for the review process and the [development guide](docs/development.md) for browser testing, packaging and deployment.

## Security

Keep private repositories, secrets, live malicious links and executable samples out of public issues and pull requests. For vulnerabilities in RepoPeek itself, follow the [security reporting guide](SECURITY.md).

## License

RepoPeek is available under the [MIT License](LICENSE). Third-party dependencies retain their respective licenses. [Build notices](docs/development.md#release-candidates) accompany the packaged files.
