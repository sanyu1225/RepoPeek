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

test("reports imported pickle and joblib calls across modules without reading model artifacts", async () => {
  const input = inventory({
    "Home.py": "import pickle as model\r\nmodel.load(sample)\r\n",
    "pages/1_Model.py": ["from joblib import (load as read_model, dump)", "", "def render():", "    return read_model(sample)"].join("\n"),
    "app/__main__.py": "from pickle import loads\n(loads)(sample)",
    "Notebook/example.ipynb": "not parsed",
    "artifacts/model.pkl": "not read",
    "utils.py": "import pickle\npickle.loads(fixture)",
  });
  const report = await analyzePython(input);

  assert.deepEqual(input.reads, ["Home.py", "app/__main__.py", "pages/1_Model.py", "utils.py"]);
  assert.ok(report.checks.every(check => check.status === "checked"));
  assert.deepEqual(report.findings.map(({ phase, path, line, detail }) => [phase, path, line, detail.values?.api]), [
    ["Python", "Home.py", 2, "pickle.load"],
    ["Python", "app/__main__.py", 2, "pickle.loads"],
    ["Python", "pages/1_Model.py", 4, "joblib.load"],
    ["Python", "utils.py", 2, "pickle.loads"],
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

test("checks direct response and decoded input to Python execution calls without evaluating examples", async () => {
  const result = await analyzePython(inventory({
    "nested/helpers.py": "import requests as client\nexec(client.get('/example').text)",
    "other.pyw": "from base64 import b64decode as decode\neval(decode('MQ==').decode())",
    "normal.py": [
      "import base64",
      "def render(eval):",
      "    eval(base64.b64decode('MQ=='))",
      "print(base64.b64decode('MQ=='))",
      "exec('pass')",
      "def local(base64):",
      "    eval(base64.b64decode('MQ=='))",
    ].join("\n"),
  }));
  assert.deepEqual(result.findings.map(f => [f.path, f.line, f.detail.key]), [
    ["nested/helpers.py", 2, "pythonDynamic"], ["other.pyw", 2, "pythonDynamic"],
  ]);
  assert.equal(result.checks.filter(c => c.status === "checked").length, 3);
});

test("traces Python assignments at definition time and reports origins without exposing values", async () => {
  const result = await analyzePython(inventory({
    "a.py": "import requests as client\nresponse = client.get('/example')\ndata = response.content\nresponse = None\nexec(data.decode())",
    "b.py": "from base64 import b64decode as decode\nvalue = decode('MQ==')\neval(value)",
    "c.py": "import os as env\nfrom httpx import post as send\ntoken = env.getenv('DEMO_TOKEN')\nbody = {'value': token}\nsend('/example', json=body)",
    "d.py": "import os, requests\nrequests.post('/sample', data=os.environ['DEMO_API_KEY'])",
    "e.py": "import os, requests\nrequests.post('/sample', data=os.environ.get('DEMO_PASSWORD'))",
  }));
  assert.deepEqual(result.findings.map(f=>[f.path,f.origin?.line,f.line,f.detail.key]), [
    ["a.py",2,5,"pythonDynamic"],["b.py",2,3,"pythonDynamic"],["c.py",3,5,"pythonSecret"],
    ["d.py",2,2,"pythonSecret"],["e.py",2,2,"pythonSecret"],
  ]);
  assert.doesNotMatch(JSON.stringify(result), /DEMO_/);
});

test("Python flows respect local shadows, overwrites, branches and trace limits", async () => {
  const result = await analyzePython(inventory({
    "safe.py": "import os, requests\nt = os.getenv('DEMO_TOKEN')\nt = 'demo'\nrequests.post('/sample', data=t)\nrequests.post('/sample', json=os.getenv('LANG'))\ndef f(os):\n    requests.post('/sample', data=os.getenv('DEMO_TOKEN'))",
    "branch.py": "import requests\nif flag:\n    x = requests.get('/example').text\nexec(x)",
    "limit.py": "x = 'pass'\n" + "x = x\n".repeat(40) + "exec(x)",
  }));
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.checks.map(c=>c.reason?.key), ["pythonPartial","pythonPartial",undefined]);
});
