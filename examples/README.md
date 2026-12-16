# Share a detection example

Have a pattern the scanner should recognize? [Describe it in an issue](https://github.com/sanyu1225/RepoPeek/issues/new?template=detection.yml) or submit a pair of small examples. No TypeScript is needed to add a case for an existing rule.

1. Copy [folder-open.json](folder-open.json) or [python-decode.json](python-decode.json) to a new lowercase, hyphenated filename in this folder.
2. Set `description` to explain the risk, `path` to a virtual filename and `rule` to the finding's `detail.key` in a JSON report.
3. Put a harmless snippet in `match`. Change only the relevant behavior in `control` so the same rule stays quiet. Use fake values, relative paths and `example.invalid`. Never include credentials, real victim details, malware, live links or encoded payloads.
4. Run `npm ci` once in a trusted RepoPeek checkout, then `npm run test:examples`. [Open a PR](https://github.com/sanyu1225/RepoPeek/compare) with just the JSON file and explain the difference.

The test reads regular JSON files up to 16 KiB and passes each snippet to the scanner as one in-memory file. It never executes a snippet, installs target dependencies or requests network resources. Both cases need a completed check. The runner covers configuration, dependency declarations, JS/TS, Python, project, web and automation rules. For a new rule, a multi-file startup chain or a case that cannot be safely reduced, use the issue form first. Examples are regression tests and do not add new detection rules by themselves.
