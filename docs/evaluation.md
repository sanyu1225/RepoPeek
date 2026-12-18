# Evaluating RepoPeek

The following checks measure different parts of the scanner. None estimates the probability that an arbitrary job offer is a scam.

## Reported incidents

Run `npm test` to replay the offline cases in [reference.test.ts](../packages/scanner/test/reference.test.ts) and [project.test.ts](../packages/scanner/test/project.test.ts).

| Public evidence | Harmless input | Observed result |
| --- | --- | --- |
| [SlowMist interview investigation](https://slowmist.medium.com/threat-intelligence-uncovering-a-web3-interview-scam-bb366694b7f3) | Two dependency declarations using the reported redux-ace and rtk-logger versions | Both high risk |
| [OSV 17665](https://osv.dev/vulnerability/MAL-2026-17665), [17666](https://osv.dev/vulnerability/MAL-2026-17666) and [17667](https://osv.dev/vulnerability/MAL-2026-17667) | Three exact declarations, plus a nested web manifest and a separate dummy npm credential | All three high risk. Nested version and credential reported separately |
| [Socket interview campaign](https://www.socket.dev/blog/contagious-interview-campaign-spreads-across-5-ecosystems) | Five historical hosts in inert strings | Five review findings. Suffix lookalikes did not match |

The incident inputs reconstruct selected evidence from public reports. They exercise known indicators and do not test discovery of unknown campaigns. No original malicious repository, package archive or credential is included. The five synthetic nonmatching versions are controls, not recommendations for installation.

## Public project controls

Run `npm run benchmark:projects` from a trusted RepoPeek checkout with Node.js 24. This opt-in test contacts raw.githubusercontent.com for [29 explicitly selected files at eight pinned commits](../test/reference-projects.mjs). It writes them under temporary directories, scans each directory offline and removes the files. No repository code or project installation runs. Missing downloads and high-priority alerts fail the command. The JSON output includes the full revision, findings and unavailable checks.

| Project | Files | High | Review | Unavailable checks |
| --- | ---: | ---: | ---: | ---: |
| Express | 5 | 0 | 1 | 11 |
| yocto-queue | 3 | 0 | 0 | 5 |
| p-limit | 3 | 0 | 0 | 5 |
| Flask | 4 | 0 | 0 | 1 |
| Requests | 4 | 0 | 0 | 1 |
| Lodash | 2 | 0 | 0 | 21 |
| Commander.js | 4 | 0 | 2 | 15 |
| Fastify | 4 | 0 | 0 | 28 |

All selected files downloaded. The three review findings came from version ranges in [Express](https://github.com/expressjs/express/blob/43fca52d28a422c8be48fd489cbd4f2d6152bab6/package.json#L41) and [Commander.js](https://github.com/tj/commander.js/blob/6d7d1143f1a681dae2116f216cf255212a6208f8/package.json#L52). Neither sample included a lockfile to establish the installed version.

Every project had incomplete checks. These included missing files outside the sample, unsupported launch commands, incomplete JS flows, Python syntax and packaging limitations. Counts refer to checks, so a single file can contribute several. The projects are presumed benign controls selected for varied code patterns. The result covers only the selected files, with no independent security audit of the projects.

## Synthetic source benchmark

Run `npm run benchmark --workspace=@repopeek/scanner` for the [labeled JS/TS cases](../packages/scanner/test/benchmark.test.ts) and generated workload. The recorded run flagged 18 of 18 expected high-priority cases and none of the 19 controls. Two samples had incomplete analysis. These hand-authored regression cases are small and overlap with rule development.
