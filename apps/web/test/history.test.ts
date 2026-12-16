import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { readHistory } from "../src/lib/history";

const name = "candidate/demo";
const sha = "a".repeat(40);
const base = "b".repeat(40);
const api = "https://api.github.com";
const repo = `${api}/repos/${name}`;
const owner = `${api}/users/candidate`;
const sample = `${repo}/commits?sha=${sha}&per_page=30`;
const upstream = `${api}/repos/team/demo/commits?per_page=1`;
const compare = `${repo}/compare/${base}...${sha}?per_page=1`;
const created_at = "2024-01-02T00:00:00Z";
const parent = { full_name: "team/demo", url: "https://example.invalid" };
const signal = new AbortController().signal;

function mock(t: TestContext, overrides: Record<string, unknown>) {
  const calls: string[] = [];
  const data: Record<string, unknown> = {
    [repo]: { created_at, fork: true, parent },
    [owner]: { created_at },
    [sample]: [{ sha, author: { id: 5 } }],
    [upstream]: [{ sha: base }],
    ...overrides,
  };
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push(url);
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    const item = data[url];
    return item instanceof Response ? item : Response.json(item);
  });
  return calls;
}

test("history pins both revisions, ignores provider links and counts only linked accounts", async t => {
  const files = [{ filename: "assets/demo #1.ts", status: "added", blob_url: "https://example.invalid" }];
  const calls = mock(t, {
    [sample]: [{ sha, author: { id: 5 } }, { sha: base, author: { id: 5 } }, { sha, author: null }],
    [compare]: { base_commit: { sha: base }, files },
  });
  const result = await readHistory(name, sha, signal);
  assert.deepEqual(new Set(calls), new Set([repo, owner, sample, upstream, compare]));
  assert.deepEqual(result.owner, { data: "2024-01-02" });
  assert.deepEqual(result.commits, { data: { count: 3, authors: 1, unlinked: 1, limited: false } });
  assert.deepEqual(result.repo, { data: {
    date: "2024-01-02", parent: "team/demo",
    comparison: { data: { base, files: [{ path: "assets/demo #1.ts", status: "added" }], limited: false } },
  } });
});

test("history preserves independent metadata when the owner is rate limited or commit sample mismatches", async t => {
  const calls = mock(t, {
    [repo]: { created_at, fork: false },
    [owner]: new Response(null, { status: 429 }),
    [sample]: [{ sha: base }],
  });
  const report = await readHistory(name, sha, signal);
  assert.equal(calls.length, 3);
  assert.deepEqual(report.owner, { error: { key: "rateLimit" } });
  assert.deepEqual(report.commits, { error: null });
  assert.deepEqual(report.repo, { data: { date: "2024-01-02", parent: null } });
});

test("history rejects unsafe upstream names before any followup request", async t => {
  const calls = mock(t, { [repo]: { created_at, fork: true, parent: { full_name: "team/.." } } });
  const report = await readHistory(name, sha, signal);
  assert.deepEqual(report.repo, { error: null });
  assert.equal(calls.length, 3);
});

test("history never links invalid changed paths or treats omitted comparisons as zero changes", async t => {
  mock(t, { [compare]: { base_commit: { sha: base }, files: [{ filename: "../sample", status: "added" }] } });
  const { repo } = await readHistory(name, sha, signal);
  assert.ok("data" in repo && repo.data.parent);
  assert.deepEqual(repo.data.comparison, { error: null });
});

test("history marks capped change lists and commit samples", async t => {
  mock(t, {
    [sample]: Array.from({ length: 30 }, () => ({ sha, author: null })),
    [compare]: { base_commit: { sha: base }, files: Array.from({ length: 300 }, (_, i) =>
      ({ filename: `demo/${i}.ts`, status: "modified" })) },
  });
  const report = await readHistory(name, sha, signal);
  assert.ok("data" in report.commits && report.commits.data.limited);
  assert.ok("data" in report.repo && report.repo.data.parent);
  const diff = report.repo.data.comparison;
  assert.ok("data" in diff && diff.data.limited);
});

test("history cancels before acquisition and rejects invalid input", async t => {
  const calls = mock(t, {});
  await assert.rejects(readHistory(name, sha, AbortSignal.abort()), { name: "AbortError" });
  await assert.rejects(readHistory("team/../repo", sha, signal), /Invalid revision/);
  assert.equal(calls.length, 0);
});
