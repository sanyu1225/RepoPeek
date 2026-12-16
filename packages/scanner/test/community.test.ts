import assert from "node:assert/strict";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { analyze, type FileResult, type ScanReport } from "../src/index";
import { analyzeAutomation } from "../src/automation";
import { analyzeDependencies } from "../src/dependencies";
import { analyzeProject } from "../src/project";
import { analyzePython } from "../src/python";
import { analyzeSource } from "../src/source";
import { analyzeWeb } from "../src/web";

// A submitted path is only a virtual filename. Never open it, import it or fetch dependencies.
async function inspect(path: string, text: string) {
  const file = { status: "read", text } as const;
  const source = {
    status: "read" as const, paths: [path], truncated: false,
    async read(key: string): Promise<FileResult> {
      return key === path ? file : { status: "missing" };
    },
  };
  const reports: ScanReport[] = [analyze({[path]: file}), await analyzeSource(source),
    await analyzeProject(source), await analyzePython(source), await analyzeAutomation(source),
    await analyzeWeb(source)];
  if (path === "package.json") reports.push(await analyzeDependencies(file, source.read, async () => undefined));
  return reports;
}

const directory = join(process.cwd(), "examples");
const examples = readdirSync(directory).filter(name => name.endsWith(".json")).sort();
assert.ok(examples.length > 0);
for (const name of examples) {
  test("community example " + name, async () => {
    assert.match(name, /^[a-z0-9-]+\.json$/);
    const file = join(directory, name);
    const stat = lstatSync(file);
    assert.ok(stat.isFile() && stat.size <= 16384, "Use a regular JSON file up to 16 KiB");
    const data = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual(Object.keys(data).sort(), ["control","description","match","path","rule"]);
    for (const value of Object.values(data)) assert.ok(typeof value === "string" && value.trim());
    assert.match(data.path, /^(?!\/)(?!.*\.\.)(?!.*\/\/)[\w./-]+$/);
    assert.match(data.rule, /^[A-Za-z]+$/);
    for (const kind of ["match","control"]) {
      const reports = await inspect(data.path, data[kind]);
      const checked = reports.filter(r => r.checks.some(c => c.path === data.path && c.status === "checked"));
      assert.ok(checked.length, kind + " must have a completed check");
      const rules = checked.flatMap(r => r.findings.filter(f => f.path === data.path).map(f => f.detail.key));
      assert.equal(rules.includes(data.rule), kind === "match", kind + " expected rule " + data.rule + ", saw " + rules.join(", "));
    }
  });
}
