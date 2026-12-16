import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeSource } from "../src/source";
import type { FileResult } from "../src/index";

// Static snippets only. No real profile data, external URLs or executable payloads.
function review(files: Record<string, string>) {
  return analyzeSource({
    status: "read", paths: Object.keys(files), truncated: false,
    async read(path) { return { status: "read", text: files[path] }; },
  });
}

test("interview assignment scans unreferenced modules across batches with paired evidence", async () => {
  const files = Object.fromEntries(["js", "mjs", "cjs", "jsx", "ts", "tsx", "cts", "mts"].map(ext =>
    ["unused/helpers/demo." + ext, [
      ext === "tsx" ? "const label: JSX.Element = <div/>;" : "// demo",
      'fs.readFileSync(path.join("fixtures", "Login Data"));',
      'fetch("/example");',
    ].join("\n")]));
  const report = await review(files);
  assert.equal(report.checks.length, 8);
  assert.equal(report.findings.length, 8);
  for (const finding of report.findings) {
    assert.equal(finding.line, 2);
    assert.deepEqual(finding.detail, { key: "sourceNetwork", values: { access: 2, network: 3 } });
  }
});

test("interview assignment recognizes file reads and bulk or sensitive environment access", async () => {
  const report = await review({
    "a.js": 'readFile("fixture/wallet.dat")',
    "b.js": 'fs.promises.readdir(`fixture/.ssh`)',
    "c.ts": 'const demo = {...process.env};\naxios.post("/example")',
    "d.js": 'const demo = process.env["DEMO_PRIVATE_KEY"]; fetch("/example")',
    "e.js": 'Object.entries(process.env); spawn("echo")',
  });
  assert.deepEqual(report.findings.map(f => f.detail.key),
    ["sourceSensitive", "sourceSensitive", "sourceNetwork", "sourceNetwork", "sourceEnvironment"]);
  assert.doesNotMatch(JSON.stringify(report), /DEMO_PRIVATE_KEY|wallet.dat/);
});

test("interview assignment distinguishes obfuscation from decoding with execution", async () => {
  const report = await review({
    "a.ts": 'const demo = "' + "\\x41".repeat(12) + '"',
    "b.js": 'let _0xaaaa, _0xbbbb, _0xcccc, _0xdddd;',
    "c.js": 'atob("QQ==");\nFunction("return 1");',
  });
  assert.deepEqual(report.findings.map(f => f.detail.key), ["sourceEscapes", "sourceNames", "sourceExecution"]);
  assert.deepEqual(report.findings[2].detail.values, { encoding: 1, execution: 2 });
});

test("normal interview app, comments and unrelated files do not produce combined alerts", async () => {
  const report = await review({
    "docs.ts": '// fs.readFile(".env")\nconst demo = "wallet.dat";',
    "client.js": 'const key = process.env.API_KEY; fetch("/example");',
    "decode.js": 'Buffer.from("QQ==", "base64"); /a/.exec("a"); readFile(".env.example");',
    "separate.js": 'Function("return 1")',
    "config.js": 'readFile("fixture/settings.json"); const mode = process.env.NODE_ENV',
    "notes.md": 'fs.readFile(".env")',
  });
  assert.deepEqual(report.findings, []);
  assert.equal(report.checks.length, 5);
});

test("interview coverage distinguishes absent, unreadable, invalid and truncated sources", async () => {
  const report = await analyzeSource({
    status: "read", paths: ["a.ts", "b.ts", "c.ts", "d.ts"], truncated: true,
    async read(path): Promise<FileResult> {
      if (path === "a.ts") return { status: "missing" };
      if (path === "b.ts") return { status: "unavailable", reason: { key: "limit" } };
      return { status: "read", text: path === "c.ts" ? "const =" : "export {}" };
    },
  });
  assert.deepEqual(report.checks.map(c => c.reason?.key ?? c.status),
    ["webTreeTruncated", "missing", "limit", "sourceParse", "checked"]);
  assert.equal((await review({})).checks[0].status, "missing");
  const unsupported = await analyzeSource({ status: "unavailable", reason: { key: "unsupported" } });
  assert.equal(unsupported.checks[0].reason?.key, "unsupported");
});
