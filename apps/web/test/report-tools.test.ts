import assert from "node:assert/strict";
import { test } from "node:test";
import { compareScans, parseHistory, remember, scanHash, snapshot, type ToolReport } from "../src/lib/report-tools";

const report: ToolReport = {
  name: "fixture/repo", host: "github.com", sha: "a".repeat(40),
  findings: [{
    path: "demo.js", line: 1, phase: "Source", title: "example-title",
    detail: { key: "sourceSensitive", values: { demo: "example-value" } },
  }],
  checkGroups: { source: [{ path: "other.ts", status: "unavailable" }] },
};

test("report links pin only GitHub revisions and exclude report details", () => {
  const link = scanHash(report)!;
  const params = new URLSearchParams(link.slice(1));
  assert.equal(params.get("repo"), "https://github.com/fixture/repo/commit/" + report.sha);
  assert.equal(params.get("scan"), "1");
  assert.deepEqual([...params.keys()], ["repo", "scan"]);
  assert.equal(scanHash({ ...report, host: "gitlab.com" }), undefined);
  assert.equal(scanHash({ ...report, name: "fixture/.." }), undefined);
  assert.equal(scanHash({ ...report, sha: "main" }), undefined);
  assert.equal(snapshot({ ...report, sha: undefined }), undefined);
});

test("local scan history keeps minimal valid snapshots and caps distinct revisions", () => {
  const saved = snapshot(report)!;
  assert.equal(saved.unavailable, 1);
  const raw = JSON.stringify([saved]);
  assert.doesNotMatch(raw, /example-title|example-value|other.ts/);
  assert.deepEqual(parseHistory(raw), [saved]);
  assert.deepEqual(parseHistory(null), []);
  assert.throws(() => parseHistory(JSON.stringify([{ ...saved, host: "example.invalid" }])));
  assert.throws(() => parseHistory(JSON.stringify([{ ...saved, refs: [null] }])));
  let items = [saved];
  for (let i = 0; i < 22; i++) items = remember(items, { ...saved, sha: String(i).padStart(40, "0") });
  assert.equal(items.length, 20);
  assert.deepEqual(remember(items, items[0]), items);
  assert.ok(items.every(item => item.sha !== saved.sha));
});

test("revision comparisons ignore line shifts and preserve duplicate occurrences and package context", () => {
  const first = snapshot(report)!;
  const second = snapshot({
    ...report, sha: "b".repeat(40),
    findings: [{ ...report.findings[0], line: 9 }, report.findings[0]],
  })!;
  assert.deepEqual(compareScans(first, second), { added: first.refs, absent: [] });
  assert.deepEqual(compareScans(second, first), { added: [], absent: first.refs });
  const pkg = snapshot({ ...report, findings: [
    { ...report.findings[0], dependency: { name: "demo", version: "1.0.0" } },
  ] })!;
  assert.deepEqual(compareScans(first, pkg), { added: pkg.refs, absent: first.refs });
  assert.equal(compareScans(first, { ...second, name: "other/repo" }), undefined);
});

test("saved scan references strip credential-like labels, query strings and unexpected fields", () => {
  const data = snapshot({ ...report, findings: [
    { ...report.findings[0], path: "fixture.js?token=example" },
    { ...report.findings[0], path: "ghp_abcdefghijklmnop.js" },
  ] })!;
  const parsed = parseHistory(JSON.stringify([{ ...data, text: "extra-value" }]));
  assert.doesNotMatch(JSON.stringify(parsed), /example|ghp_|extra-value/);
});
