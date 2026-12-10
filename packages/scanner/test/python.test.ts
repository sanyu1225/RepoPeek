import assert from "node:assert/strict";
import { test } from "node:test";
import type { FileResult } from "../src/index";
import { analyzePython } from "../src/python";

function inventory(files: Record<string, string>) {
  const reads: string[] = [];
  return { status: "read" as const, paths: Object.keys(files), truncated: false, reads,
    async read(path: string): Promise<FileResult> {
      reads.push(path);
      return Object.hasOwn(files, path) ? { status: "read", text: files[path] } : { status: "missing" };
    },
  };
}

test("reports imported pickle and joblib calls in startup files without reading model artifacts", async () => {
  const input = inventory({
    "Home.py": "import pickle as model\r\nmodel.load(sample)\r\n",
    "pages/1_Model.py": ["from joblib import (load as read_model, dump)", "", "def render():", "    return read_model(sample)"].join("\n"),
    "app/__main__.py": "from pickle import loads\n(loads)(sample)",
    "Notebook/example.ipynb": "not parsed",
    "artifacts/model.pkl": "not read",
    "utils.py": "not a startup file",
  });
  const report = await analyzePython(input);

  assert.deepEqual(input.reads, ["Home.py", "app/__main__.py", "pages/1_Model.py"]);
  assert.ok(report.checks.every(check => check.status === "checked"));
  assert.deepEqual(report.findings.map(({ phase, path, line, detail }) => [phase, path, line, detail.values?.api]), [
    ["Python", "Home.py", 2, "pickle.load"],
    ["Python", "app/__main__.py", 2, "pickle.loads"],
    ["Python", "pages/1_Model.py", 4, "joblib.load"],
  ]);
});

test("ignores text, local lookalikes and common Python shadowing", async () => {
  const report = await analyzePython(inventory({ "app.py": [
    "import pickle as reader",
    "from joblib import load as restore",
    "from .pickle import load as local",
    "# reader.load(sample)",
    'example = "restore(sample)"',
    "local(sample)",
    "def parameter(reader):",
    "    reader.load(sample)",
    "def assignment():",
    "    reader.load(sample)",
    "    reader = local",
    "def local_import():",
    "    from fixtures import load as restore",
    "    restore(sample)",
    "[restore(sample) for restore in fixtures]",
    "with context() as restore:",
    "    restore(sample)",
    "reader = fixtures",
    "reader.load(sample)",
  ].join("\n") }));

  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.checks, [{ path: "app.py", status: "checked" }]);
});

test("keeps parse, read and inventory failures distinct", async () => {
  const input = inventory({ "setup.py": "def broken(\n" });
  const report = await analyzePython({
    ...input,
    truncated: true,
    paths: [...input.paths, "main.py"],
    read(path) { return path === "main.py" ? Promise.resolve({ status: "missing" }) : input.read(path); },
  });
  assert.deepEqual(report.checks.map(({ status, reason }) => [status, reason?.key]), [
    ["unavailable", "webTreeTruncated"], ["missing", undefined], ["unavailable", "pythonParse"],
  ]);
});
