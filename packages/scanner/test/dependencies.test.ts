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

test("pnpm prefers the declared manager, preserves scoped versions and skips local references", async () => {
  const requested: string[] = [];
  const report = await analyzeDependencies({
    status: "read", text: JSON.stringify({ packageManager: "pnpm@9.0.0", dependencies: { "@scope/pkg": "1.x" } }),
  }, async path => {
    assert.equal(path, "pnpm-lock.yaml");
    return { status: "read", text: `lockfileVersion: '6.0'\npackages:\n  '/@scope/pkg@1.2.3(peer@1)':\n    resolution: {integrity: ${integrity}}\n  'file:local': {}\n` };
  }, async pkg => {
    requested.push(pkg.name + "@" + pkg.version);
    assert.equal(pkg.integrity, integrity);
    return { files: [], partial: false };
  });
  assert.deepEqual(requested, ["@scope/pkg@1.2.3"]);
  assert.ok(report.checks.some(c => c.reason?.key === "dependencyCoverage"));
});

test("unsupported or malformed pnpm lockfile reports incomplete without downloads", async () => {
  for (const text of ["lockfileVersion: 99\npackages: {}", "packages: ["]) {
    const report = await analyzeDependencies(manifest, async path => path === "package-lock.json"
      ? { status: "missing" } : { status: "read", text }, async () => assert.fail("no package should be fetched"));
    assert.equal(report.checks[0]?.path, "pnpm-lock.yaml");
    assert.equal(report.checks[0]?.reason?.key, "dependencyLock");
  }
});
