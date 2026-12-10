import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeDependencies } from "../src/dependencies";

const manifest = { status: "read", text: '{"dependencies":{"ordinary":"^1.0.0"}}' } as const;
const integrity = `sha512-${"A".repeat(86)}==`;

test("prioritizes locked install hooks, caps reads, and keeps npm evidence separate", async () => {
  const requested: string[] = [];
  const entries = Object.fromEntries(["ordinary", "b", "c", "d", "e"].map(name => [
    `node_modules/${name}`, { version: "1.0.0", integrity, hasInstallScript: name === "e" },
  ]));
  const report = await analyzeDependencies(manifest, async () => ({
    status: "read", text: JSON.stringify({ packages: entries }),
  }), async ({ name }) => {
    requested.push(name);
    return name === "e" ? {
      files: [{ path: "index.js", text: 'import { spawn } from "node:child_process";\nconst sample = () => fetch("/fixture");' }],
      partial: false,
    } : undefined;
  });
  assert.deepEqual(requested, ["e", "ordinary", "b", "c"]);
  assert.ok(report.checks.some(check => check.reason?.key === "dependencyCoverage"));
  assert.equal(report.findings[0]?.phase, "Dependency");
  assert.equal(report.findings[0]?.dependency?.name, "e");
  assert.equal(report.findings[0]?.line, 1);
});

test("skips workspaces and reports lockfile coverage gaps", async () => {
  const report = await analyzeDependencies(manifest, async () => ({
    status: "read",
    text: JSON.stringify({ packages: { "node_modules/ordinary": { link: true, resolved: "packages/ordinary" } } }),
  }), async () => assert.fail("must not download a workspace"));
  assert.equal(report.checks[0]?.reason?.key, "dependencyCoverage");
});
