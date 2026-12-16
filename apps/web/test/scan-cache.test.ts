import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanPaths, createCheckCache } from "../src/lib/scan-cache";
import { analyzeSource } from "../../../packages/scanner/src/source";
import { analyzePython } from "../../../packages/scanner/src/python";
import { analyzeAutomation } from "../../../packages/scanner/src/automation";

const a = "a".repeat(40);
const b = "b".repeat(40);
const repo = "fixture/example";

test("incremental scans isolate repository, blob, path and check group", () => {
  const cache = createCheckCache();
  const clean = { source: new Set(["src/a.ts", "missing", "invalid"]) };
  const ids = { "src/a.ts": a, invalid: "branch" };
  cache.replace(repo, ids, clean);
  assert.deepEqual(cache.lookup(repo, ids), { source: new Set(["src/a.ts"]) });
  assert.deepEqual(cache.lookup("another/example", ids), {});
  assert.deepEqual(cache.lookup(repo, { "src/a.ts": b }), {});
  assert.deepEqual(cache.lookup(repo, { "src/moved.ts": a }), {});
  assert.deepEqual(cache.lookup(repo, {}), {});
  cache.replace(repo, {}, {});
  assert.deepEqual(cache.lookup(repo, ids), {});
});

test("incremental cache excludes failures, unavailable coverage and findings, and caps retained entries", () => {
  const clean = cleanPaths({
    checks: [
      { path: "unread", status: "missing" }, { path: "partial", status: "checked" },
      { path: "partial", status: "unavailable" }, { path: "review", status: "checked" }, { path: "ok", status: "checked" },
    ],
    findings: [{ path: "review", phase: "Source", title: "demo", detail: { key: "sourceSensitive" } }],
  });
  assert.deepEqual(clean, new Set(["ok"]));
  const paths = Array.from({ length: 2100 }, (_, i) => "script-" + i);
  const ids = Object.fromEntries(paths.map(path => [path, a]));
  const cache = createCheckCache();
  cache.replace(repo, ids, { python: new Set(paths) });
  assert.equal(cache.lookup(repo, ids).python?.size, 2048);
});

test("unchanged JS consumers still get new evidence when an imported value changes", async () => {
  const cache = createCheckCache();
  const ids = { "demo.ts": a, "helper.ts": b };
  const scan = (value: string) => {
    const reuse = cache.lookup(repo, ids);
    return analyzeSource({
      status: "read", paths: Object.keys(ids), truncated: false,
      async read(path) {
        return { status: "read", text: path === "helper.ts" ? "export const demo = " + value :
          'import {demo} from "./helper"; fetch("/fixture", {body:demo})' };
      },
    }, path => reuse.source?.has(path) ?? false);
  };
  const initial = await scan('atob("QQ==")');
  cache.replace(repo, ids, { source: cleanPaths(initial) });
  ids["helper.ts"] = "c".repeat(40);
  assert.equal(cache.lookup(repo, ids).source?.has("demo.ts"), true);
  const next = await scan("process.env.DEMO_TOKEN");
  assert.equal(next.findings.find(item => item.detail.key === "sourceFlow")?.origin?.path, "helper.ts");
});

test("unchanged independent script checks skip file reads and preserve checked coverage", async () => {
  for (const [analyze, path] of [[analyzePython, "demo.py"], [analyzeAutomation, "demo.sh"]] as const) {
    const report = await analyze({
      status: "read", paths: [path], truncated: false,
      async read() { throw new Error("unchanged file was fetched"); },
    }, file => file === path);
    assert.deepEqual(report, { checks: [{ path, status: "checked" }], findings: [] });
  }
});
