import assert from "node:assert/strict";
import { test } from "node:test";
import { prioritize, type ScanReport } from "../src/index";

type Finding = ScanReport["findings"][number];
function item(key: Finding["detail"]["key"]): Finding {
  return { title: "demo", phase: "Source", path: "fixture.ts", detail: { key } };
}

test("rank concrete flows and exact advisories above co-occurrence and ranges without mutating evidence", () => {
  const input = [item("sourceNames"), item("sourceNetwork"), item("sourceFlow"),
    item("dependencyAdvisoryRange"), item("dependencyAdvisoryLocked"), item("installScript")];
  const report = prioritize(input);
  assert.equal(report.priority, "high");
  assert.deepEqual(report.counts, { high: 2, review: 2, info: 2 });
  assert.deepEqual(report.ordered.map(f => f.detail.key), [
    "sourceFlow", "dependencyAdvisoryLocked", "sourceNetwork", "dependencyAdvisoryRange", "sourceNames", "installScript",
  ]);
  assert.equal(input[0].detail.key, "sourceNames");
});

test("priority depends on evidence, never on counts or repository age", () => {
  assert.equal(prioritize([]).priority, "none");
  assert.equal(prioritize(Array(100).fill(item("installScript"))).priority, "info");
  assert.equal(prioritize([item("readmePipe")]).priority, "info");
  assert.equal(prioritize([item("readmePipe"), item("sourceExecution")]).priority, "review");
  assert.equal(prioritize([item("taskPipe")]).priority, "high");
});
