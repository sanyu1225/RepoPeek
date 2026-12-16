import { binaryPath, headerLimit } from "../../packages/scanner/src/binary";
import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { analyze, findingPriority, prioritize, redactReport, type FileResult, type ScanReport } from "@repopeek/scanner";
import { analyzeLaunch } from "@repopeek/scanner/launch";
import { analyzeDependencies } from "@repopeek/scanner/dependencies";
import { analyzeAutomation } from "@repopeek/scanner/automation";
import { analyzeProject } from "@repopeek/scanner/project";
import { analyzeWeb } from "@repopeek/scanner/web";
import { analyzeSource } from "@repopeek/scanner/source";
import { analyzePython } from "@repopeek/scanner/python";

const usage = "repopeek [directory] [--json] [--fail-on high|review|never] [--strict]";
const MiB = 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true });

async function inventory(input: string) {
  const root = resolve(input);
  if (!(await lstat(root)).isDirectory()) throw new Error();
  const base = await realpath(root);
  const paths = new Map<string, number>();
  const skipped: ScanReport["checks"] = [];
  let total = 0, count = 0, truncated = false;
  const queue = [""];
  while (queue.length && !truncated) {
    const prefix = queue.pop()!;
    const dir = await opendir(join(base, prefix));
    for await (const entry of dir) {
      if (++count > 50000) { truncated = true; break; }
      const path = prefix + entry.name;
      if (entry.isDirectory() && (entry.name === "node_modules" || path === ".git")) {
        if (path === ".git") {
          const hooks = await lstat(join(base, ".git/hooks")).catch(() => undefined);
          if (hooks?.isDirectory()) queue.push(".git/hooks/");
        }
        continue;
      }
      if (path.length > 1024 || /[\\\x00-\x1f\x7f\ufffd]/.test(path) || (!entry.isDirectory() && !entry.isFile())) {
        skipped.push({ path: "[unsupported entry]", status: "unavailable", reason: { key: "unsupportedEntry" } });
      } else if (entry.isDirectory()) queue.push(path + "/");
      else paths.set(path, (await lstat(join(base, path))).size);
    }
  }
  async function read(path: string, limit = MiB): Promise<FileResult> {
    const size = paths.get(path);
    if (size === undefined) return truncated ? { status: "unavailable", reason: { key: "webTreeTruncated" } } : { status: "missing" };
    if (size > limit || total + size > 128 * MiB) return { status: "unavailable", reason: { key: "readLimit" } };
    total += size;
    try {
      const file = join(base, path);
      if (await realpath(file) !== file) throw new Error();
      const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size !== size) throw new Error();
        const data = Buffer.alloc(size + 1);
        const { bytesRead } = await handle.read(data, 0, data.length, 0);
        if (bytesRead !== size) throw new Error();
        if (binaryPath.test(path)) return { status: "read", text: "", header: data.subarray(0, Math.min(headerLimit, size)) };
        return { status: "read", text: decoder.decode(data.subarray(0, size)) };
      } finally { await handle.close(); }
    } catch { return { status: "unavailable", reason: { key: "unreadableFile" } }; }
  }
  return { status: "read" as const, paths: [...paths.keys()], read, truncated, skipped };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: "boolean" }, strict: { type: "boolean" }, help: { type: "boolean" },
      "fail-on": { type: "string", default: "high" }, summary: { type: "boolean" },
    },
  });
  if (values.help) { console.log(usage); return; }
  const threshold = values["fail-on"]!;
  if (positionals.length > 1 || !["high", "review", "never"].includes(threshold)) throw new Error();
  const sources = await inventory(positionals[0] ?? ".");
  const read = (path: string) => sources.read(path, 256 * 1024);
  const configs = ["package.json", ".vscode/tasks.json", ".vscode/settings.json", ".devcontainer/devcontainer.json", ".devcontainer.json"];
  const files = Object.fromEntries(await Promise.all(configs.map(async path => [path, await read(path)] as const)));
  const manifest = files["package.json"];
  const deps = await analyzeDependencies(manifest, read, async () => undefined);
  for (const check of deps.checks) if (check.reason?.key === "dependencyArchive") check.reason = { key: "localOffline" };
  const groups = {
    inventory: { findings: [], checks: sources.skipped }, config: analyze(files), dependencies: deps,
    launch: await analyzeLaunch(manifest, read), source: await analyzeSource(sources),
    web: await analyzeWeb(sources), python: await analyzePython(sources),
    automation: await analyzeAutomation(sources), project: await analyzeProject(sources),
  };
  const { findings, checks } = redactReport({
    findings: Object.values(groups).flatMap(group => group.findings),
    checks: Object.entries(groups).flatMap(([group, report]) => report.checks.map(check => ({ ...check, group }))),
  });
  const { counts, priority, ordered } = prioritize(findings);
  const unavailable = checks.filter(check => check.status === "unavailable");
  const summary = `RepoPeek · ${counts.high} high · ${counts.review} review · ${counts.info} info · ${unavailable.length} unavailable`;
  if (values.json) console.log(JSON.stringify({ schema: 1, priority, counts, incomplete: !!unavailable.length, findings: ordered, checks }));
  else {
    console.log(summary);
    if (!values.summary) {
      for (const item of ordered) console.log(findingPriority(item), item.detail.key, JSON.stringify(item.path), item.line ?? "");
      for (const item of unavailable) console.log("unavailable", item.reason?.key, JSON.stringify(item.path));
    }
  }
  if (threshold !== "never" && (counts.high || threshold === "review" && counts.review)) process.exitCode = 1;
  else if (values.strict && unavailable.length) process.exitCode = 2;
}

main().catch(() => { console.error("Cannot scan directory. Usage: " + usage); process.exitCode = 2; });
