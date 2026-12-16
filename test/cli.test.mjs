import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile, rm, symlink, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parse } from "yaml";
const run = (...args) => spawnSync(process.execPath, ["apps/cli/dist/repopeek.cjs", ...args], {encoding: "utf8"});
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "repopeek-test-"));
  t.after(() => rm(root, {recursive:true, force:true}));
  return root;
}

test("CLI redacts command text, handles project rules and fails at the chosen threshold", async t => {
  const root = await fixture(t);
  await writeFile(join(root, "package.json"), JSON.stringify({scripts:{postinstall:"echo PRIVATE_FIXTURE"}}));
  await writeFile(join(root, ".mcp.json"), '{"mcpServers":{"demo":{"command":"echo"}}}');
  const result = run("--json", root);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /PRIVATE_FIXTURE/);
  assert.match(result.stdout, /redacted/);
  assert.equal(JSON.parse(result.stdout).priority, "review");
  assert.equal(run("--fail-on", "review", root).status, 1);
  await writeFile(join(root,"sample.ts"), 'const data = {label:process.env.DEMO_TOKEN}; fetch("/demo", {body:data.label});');
  assert.equal(run(root).status, 1);
  assert.equal(run("--fail-on", "never", root).status, 0);
});

test("CLI does not follow links and reports oversized files and unsupported entries", async t => {
  const root = await fixture(t);
  await mkdir(join(root,"node_modules"));
  await writeFile(join(root,"node_modules","unused.ts"), "const =");
  await symlink("node_modules/unused.ts", join(root,"shortcut.ts"));
  await writeFile(join(root,"large.ts"), " ".repeat(1024 * 1024 + 1));
  const result = run("--strict", "--json", root);
  assert.equal(result.status, 2);
  const report = JSON.parse(result.stdout);
  assert.ok(report.incomplete);
  assert.ok(report.checks.some(c => c.reason?.key === "unsupportedEntry"));
  assert.ok(report.checks.some(c => c.reason?.key === "readLimit"));
  assert.doesNotMatch(result.stdout, /unused.ts/);
});

test("workflow and action manifests parse", async () => {
  for (const path of ["action.yml",".github/workflows/ci.yml",".github/workflows/advisories.yml"]) {
    assert.ok(parse(await readFile(path, "utf8")).name);
  }
});

test("CLI reads binary headers without decoding or printing the payload", async t => {
  const root = await fixture(t);
  await writeFile(join(root,"sample.bin"),Buffer.from("feedfacfff","hex"));
  const result = run("--json",root);
  assert.match(result.stdout,/Mach-O header/);
  assert.doesNotMatch(result.stdout,/feedfacf/);
  assert.equal(result.status,0);
});
