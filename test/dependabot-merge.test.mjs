import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const fakeGh = `#!/usr/bin/env node
const { appendFileSync, existsSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
const scenario = process.env.SCENARIO;
const repo = 'owner/repo';
const head = 'a'.repeat(40);
const original = 'd'.repeat(40);
const repaired = ['repair-pass', 'repair-protected', 'repair-rename', 'repair-unrecognized'].includes(scenario);
const bot = { login: 'dependabot[bot]', type: 'Bot' };
const pr = {
  number: 1, state: 'open', draft: scenario === 'draft', merged: false, mergeable: true,
  user: scenario === 'human' ? { login: 'person', type: 'User' } : bot,
  base: { ref: 'main', repo: { full_name: repo } },
  head: { ref: 'dependabot/npm_and_yarn/example', sha: head, repo: { full_name: repo } },
};
const print = data => console.log(JSON.stringify(data));
const record = action => appendFileSync(process.env.CALLS, action + '\\n');
const repeat = name => {
  const marker = process.env.CALLS + '.' + name;
  const seen = existsSync(marker);
  writeFileSync(marker, '');
  return seen;
};
const path = args.find(arg => arg.startsWith('repos/')) ?? '';
if (args[0] === 'api') {
  if (path.includes('/pulls?')) print([[pr]]);
  else if (path.endsWith('/pulls/1')) {
    if (repeat('head') && scenario === 'head-changed') pr.head.sha = 'c'.repeat(40);
    print(pr);
  } else if (path.includes('/git/ref/heads/main')) console.log(repeat('base') && scenario === 'base-changed' ? 'c'.repeat(40) : 'b'.repeat(40));
  else if (path.includes('/pulls/1/commits?')) print([[{
    sha: repaired ? original : head, author: bot, commit: { message: 'chore(deps): Bump example' },
  }, ...(repaired ? [{ sha: head, author: { login: 'copilot-swe-agent[bot]' }, commit: {
    message: scenario === 'repair-unrecognized' ? 'Unrelated edit' : 'fix: Repair Dependabot CI compatibility',
  } }] : [])]]);
  else if (path.includes('/compare/' + original + '...')) print({ files: [{
    filename: scenario === 'repair-protected' ? '.github/workflows/ci.yml' : 'test/tsconfig.json',
    ...(scenario === 'repair-rename' ? { previous_filename: 'scripts/merge-dependabot.sh' } : {}),
  }] });
  else if (path.includes('/compare/')) console.log(scenario === 'stale' ? 1 : 0);
  else if (path.includes('/workflows/ci.yml/runs')) print({ workflow_runs: [{
    id: 1, run_attempt: 1, head_branch: pr.head.ref, created_at: '2026-01-01T00:00:00Z',
    pull_requests: [{ number: 1, base: { ref: 'main' } }], status: 'completed',
    conclusion: scenario === 'ci-failure' ? 'failure' : 'success',
  }] });
  else if (path.includes('/attempts/1/jobs')) print([{ jobs: ['audit', 'test (24)', 'test (26)', 'verify'].map(name => ({
    name, conclusion: scenario === 'audit-failure' && name === 'audit' ? 'failure' : 'success',
  })) }]);
  else if (path.includes('/check-runs')) print({ check_runs: [{
    id: 1, app: { slug: scenario === 'preview-spoof' ? 'github-actions' : 'cloudflare-workers-and-pages' },
    status: 'completed', conclusion: 'success',
  }] });
  else throw new Error('Unexpected API call: ' + path);
} else if (args[0] === 'pr' && args[1] === 'checks') {
  print([{ name: 'Workers Builds: repopeek', bucket: scenario === 'preview-failure' ? 'fail' : 'pass' },
    { name: 'verify', bucket: 'pass' },
    { name: 'another check', bucket: scenario === 'pending' ? 'pending' : 'pass' }]);
} else if (args[0] === 'pr' && args[1] === 'merge') {
  if (!args.includes('--match-head-commit') || !args.includes(head)) throw new Error('Missing expected head SHA');
  record('merge');
} else if (args[0] === 'workflow' && args[1] === 'run') record('dispatch');
else throw new Error('Unexpected gh call: ' + args.join(' '));
`;

for (const scenario of ["pass", "human", "draft", "stale", "ci-failure", "audit-failure", "preview-failure", "preview-spoof", "pending", "head-changed", "base-changed", "repair-pass", "repair-protected", "repair-rename", "repair-unrecognized"]) {
  test(`Dependabot merge gate: ${scenario}`, () => {
    const dir = mkdtempSync(join(tmpdir(), "repopeek-merge-test-"));
    try {
      const calls = join(dir, "calls");
      writeFileSync(calls, "");
      writeFileSync(join(dir, "gh"), fakeGh, { mode: 0o755 });
      const result = spawnSync("bash", ["scripts/merge-dependabot.sh"], {
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: "owner/repo", SCENARIO: scenario, CALLS: calls },
        encoding: "utf8",
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(calls, "utf8"), ["pass", "repair-pass"].includes(scenario) ? "merge\ndispatch\n" : "");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
