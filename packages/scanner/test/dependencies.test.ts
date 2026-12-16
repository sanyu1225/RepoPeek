import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeDependencies } from "../src/dependencies";

const manifest = { status: "read", text: '{"dependencies":{"ordinary":"^1.0.0"}}' } as const;
const integrity = `sha512-${"A".repeat(86)}==`;

test("prioritizes locked install hooks, caps reads, and keeps npm evidence separate", async () => {
  const requested: string[] = [];
  const entries = Object.fromEntries(["ordinary", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m"].map(name => [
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
  assert.deepEqual(requested, ["e", "ordinary", "b", "c", "d", "f", "g", "h", "i", "j", "k", "l"]);
  assert.deepEqual(report.checks.find(check => check.reason?.key === "dependencyBudget")?.reason?.values,
    { selected: 12, available: 13 });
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

test("checks known npm manifest versions without fetching packages or requiring a lockfile", async () => {
  const report = await analyzeDependencies({
    status: "read", text: '{\n  "dependencies": {\n    "redux-ace": "1.0.3",\n    "logger": "npm:rtk-logger@^1.11.0"\n  }\n}',
  }, async () => ({ status: "missing" }), async () => assert.fail("must not fetch an unpinned package"));

  assert.deepEqual(report.findings.map(finding => [finding.detail.key, finding.advisory?.id, finding.path, finding.line]), [
    ["dependencyAdvisoryExact", "MAL-2025-31949", "package.json", 3],
    ["dependencyAdvisoryRange", "MAL-2025-42073", "package.json", 4],
  ]);
  assert.ok(report.checks.some(check => check.reason?.key === "dependencyLock"));
});

test("points to a known transitive locked version without downloading it", async () => {
  const archived: string[] = [];
  const report = await analyzeDependencies(manifest, async () => ({
    status: "read", text: JSON.stringify({ packages: {
      "node_modules/ordinary": { version: "1.0.0", integrity },
      "node_modules/ordinary/node_modules/redux-ace": { version: "1.0.3", integrity },
    } }, null, 2),
  }), async ({ name }) => {
    archived.push(name);
    return { files: [], partial: false };
  });

  assert.deepEqual(archived, ["ordinary"]);
  assert.equal(report.findings[0]?.detail.key, "dependencyAdvisoryLocked");
  assert.equal(report.findings[0]?.path, "package-lock.json");
  assert.equal(report.findings[0]?.line, 8);
  assert.ok(report.checks.some(check => check.reason?.key === "dependencyAdvisoryArchiveSkipped"));
});

test("checks the manifest range when npm's lock does not establish a different resolution", async () => {
  const properties = { dependencies: { "redux-ace": "^1.0.0", "rtk-logger": "latest" } };
  for (const rootMatches of [true, false]) {
    const report = await analyzeDependencies({ status: "read", text: JSON.stringify(properties) }, async () => ({
      status: "read", text: JSON.stringify({ packages: {
        "": rootMatches ? properties : {},
        "node_modules/redux-ace": { version: "1.0.2", integrity },
      } }),
    }), async () => ({ files: [], partial: false }));
    assert.equal(report.findings.some(finding => finding.detail.key === "dependencyAdvisoryRange"), !rootMatches);
    assert.ok(report.checks.some(check => check.reason?.key === "dependencyAdvisoryUnresolved"));
  }
});

test("retains indirect archive slots with bounded concurrency and checks advisories beyond the budget", async () => {
  const direct = Object.fromEntries(Array.from({ length: 16 }, (_, i) => ["example-" + i, "1.0.0"]));
  const names = [...Object.keys(direct), ...Array.from({ length: 6 }, (_, i) => "indirect-" + i)];
  const packages = {
    ...Object.fromEntries(names.map(name => ["node_modules/" + name, { version: "1.0.0", integrity }])),
    "node_modules/example-0/node_modules/ansi-styles": { version: "6.2.2", integrity },
  };
  let active = 0;
  let peak = 0;
  const requested: string[] = [];
  const report = await analyzeDependencies(
    { status: "read", text: JSON.stringify({ dependencies: direct }) },
    async () => ({ status: "read", text: JSON.stringify({ packages }) }),
    async ({ name }) => {
      requested.push(name);
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return { files: [], partial: false };
    },
  );
  assert.equal(peak, 3);
  assert.deepEqual(requested, [...names.slice(0, 8), ...names.slice(16, 20)]);
  assert.equal(report.findings[0].advisory?.id, "MAL-2025-46967");
  assert.ok(report.checks.some(c => c.reason?.key === "dependencyAdvisoryArchiveSkipped"));
  assert.deepEqual(report.checks.find(c => c.reason?.key === "dependencyBudget")?.reason?.values,
    { selected: 12, available: 22 });
});

test("scans workspace lock metadata even when the root has no direct dependencies", async () => {
  const report = await analyzeDependencies(
    { status: "read", text: '{"workspaces":["examples/*"]}' },
    async () => ({ status: "read", text: JSON.stringify({ packages: {
      "node_modules/color-name": { version: "2.0.1", integrity },
    } }) }),
    async () => assert.fail("a bundled advisory must not trigger archive access"),
  );
  assert.equal(report.findings[0]?.advisory?.id, "MAL-2025-46972");
  assert.equal(report.findings[0]?.detail.key, "dependencyAdvisoryLocked");
});

test("checks historical indicators in traced hooks without parsing shell text as JavaScript", async () => {
  const host = "sfrclak[.]com".replace("[.]", ".");
  const report = await analyzeDependencies(manifest, async () => ({
    status: "read", text: JSON.stringify({ packages: { "node_modules/ordinary": { version: "1.0.0", integrity } } }),
  }), async () => ({
    files: [{ path: "demo.sh", text: '# fixture\n# https://' + host + '/example', traced: true }], partial: false,
  }));
  assert.deepEqual(report.findings.map(f => [f.detail.key, f.line, f.phase, f.dependency?.name]),
    [["sourceIndicator", 2, "Dependency", "ordinary"]]);
  assert.ok(report.checks.every(c => c.status === "checked"));
});
