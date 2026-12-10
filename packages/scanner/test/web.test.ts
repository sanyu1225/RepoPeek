import assert from "node:assert/strict";
import { test } from "node:test";
import type { FileResult } from "../src/index";
import { analyzeWeb } from "../src/web";

function sources(files: Record<string, string>) {
  const reads: string[] = [];
  return {
    reads,
    status: "read" as const,
    paths: Object.keys(files),
    truncated: false,
    async read(path: string): Promise<FileResult> {
      reads.push(path);
      return Object.hasOwn(files, path) ? { status: "read", text: files[path] } : { status: "missing" };
    },
  };
}

test("follows a saved HTML bundle and finds a named minified copy handler", async () => {
  const bundle = "assets/bundle v1.js.download";
  const page = "captures/interview.html";
  const input = sources({
    [page]: '<script type="module" src="../assets/bundle%20v1.js.download?v=1#script"></script>',
    [bundle]: [
      "function mount() {",
      '  const c = e => e.clipboardData && (e.clipboardData.setData("text/plain", "Test text"), e.preventDefault());',
      '  document.addEventListener("copy", c);',
      "}",
    ].join("\n"),
  });

  const report = await analyzeWeb(input);

  assert.deepEqual(input.reads, [page, bundle]);
  assert.deepEqual(report.findings.map(({ phase, path, line, chain }) => ({ phase, path, line, chain })), [
    { phase: "Web", path: bundle, line: 2, chain: [page, bundle] },
  ]);
  assert.deepEqual(report.checks, [{ path: page, status: "checked" }, { path: bundle, status: "checked" }]);
});

test("maps inline evidence to the HTML line and ignores script data and unrelated handlers", async () => {
  const handler = 'window.addEventListener("copy", e => { e.clipboardData?.setData("text/plain", "Example"); e.preventDefault(); });';
  const page = "document.html";
  const report = await analyzeWeb(sources({
    [page]: [
      `<!-- <script>${handler}</script> -->`,
      `<script type="application/json">${JSON.stringify(handler)}</script>`,
      "<script>",
      'const example = e => { e.clipboardData.setData("text/plain", "Example"); e.preventDefault(); };',
      'function mount(example) { window.addEventListener("copy", example); }',
      'document.addEventListener("copy", e => { e.clipboardData.setData("text/plain", "Example"); });',
      'document.addEventListener("click", e => e.preventDefault());',
      handler,
      "</script>",
    ].join("\n"),
  }));

  assert.deepEqual(report.findings.map(({ path, line }) => ({ path, line })), [{ path: page, line: 8 }]);
});

test("reports unreadable, missing, and unsupported coverage without following unsafe references", async () => {
  const input = sources({
    "base.htm": '<base href="https://example.invalid/"><script src="redirected.js"></script>',
    "nested/page.html": [
      '<script src="//example.invalid/remote.js"></script>',
      '<script src="https://example.invalid/remote.js"></script>',
      '<script src="../../outside.js"></script>',
      '<script src="%2fexample.invalid/encoded.js"></script>',
      '<script src="/missing.js"></script>',
      '<script src="../bad.js"></script>',
    ].join(""),
    "bad.js": "function {",
  });
  const report = await analyzeWeb(input);

  assert.deepEqual(input.reads, ["base.htm", "nested/page.html", "missing.js", "bad.js"]);
  assert.deepEqual(report.checks.filter(check => check.status !== "checked"), [
    { path: "base.htm", status: "unavailable", reason: { key: "webScriptUnsupported" } },
    { path: "nested/page.html", status: "unavailable", reason: { key: "webScriptUnsupported" } },
    { path: "missing.js", status: "missing" },
    { path: "bad.js", status: "unavailable", reason: { key: "webScriptParse" } },
  ]);
});

test("reports truncated inventories and stops at the HTML and script limits", async () => {
  const pages = Object.fromEntries(Array.from({ length: 13 }, (_, index) =>
    [`page${index}.htm`, '<script src="first.js"></script><script>void 0;</script>']));
  const input = sources({ ...pages, "first.js": "void 0;" });
  const report = await analyzeWeb({ ...input, truncated: true });

  assert.equal(input.reads.length, 13);
  assert.equal(input.reads.at(-1), "first.js");
  assert.deepEqual(report.checks.flatMap(check => check.reason?.key ?? []), ["webTreeTruncated", "webLimit", "webLimit"]);
});
