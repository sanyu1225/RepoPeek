import { analyze, redactReport, type FileResult, type ScanReport } from "@repopeek/scanner";
import { analyzeLaunch } from "@repopeek/scanner/launch";
import { analyzeDependencies, type PackageFiles } from "@repopeek/scanner/dependencies";
import { analyzeWeb, type WebSources } from "@repopeek/scanner/web";
import { analyzePython } from "@repopeek/scanner/python";
import { analyzeAutomation } from "@repopeek/scanner/automation";
import { analyzeProject } from "@repopeek/scanner/project";
import { cleanPaths, type CleanPaths } from "./scan-cache";
import { analyzeSource } from "@repopeek/scanner/source";
import { configurationPaths } from "./github";
import { localSources } from "./local";
import { ScanError, type ScanMessage } from "./scan-message";
import type { Job, Request, Reply, Group, Report } from "./scan-task";

const send = (data: Reply, transfer: Transferable[] = []) => self.postMessage(data, { transfer });

function request<T>(request: Request) {
  return new Promise<T>(resolve => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = event => { port1.close(); resolve(event.data); };
    send({ request }, [port2]);
  });
}

async function scan(job: Job) {
  const local = job.kind !== "remote" ? await localSources(job) : undefined;
  const inventory = job.kind === "remote" ? job.inventory : local!;
  const read = (path: string, fromTree = false) => local
    ? local.read(path, fromTree ? 1024 * 1024 : 256 * 1024)
    : request<FileResult<ScanMessage>>({ path, inventory: fromTree });
  const seen = new Set<string>();
  const reuse = job.kind === "remote" ? job.reuse : undefined;
  const clean: CleanPaths | undefined = reuse ? {} : undefined;
  let reused = 0;
  let completed = 0;
  let group: Group = "config";
  const progress = () => send({ progress: {
    completed, reused, files: seen.size, total: inventory.status === "read" ? inventory.paths.length : 0, group,
  } });
  const sources: WebSources<ScanMessage> = inventory.status === "unavailable" ? inventory : {
    ...inventory, async read(path) {
      const file = await read(path, true);
      if (file.status === "read" && !seen.has(path)) {
        seen.add(path);
        if (seen.size % 10 === 1) progress();
      }
      return file;
    },
  };
  const result: Pick<Report, "findings" | "checkGroups"> = { findings: [], checkGroups: {} };
  const add = (raw: ScanReport<ScanMessage>) => {
    const report = redactReport(raw);
    if (clean && (group === "source" || group === "python" || group === "automation")) {
      clean[group] = cleanPaths(raw);
    }
    result.checkGroups[group] = report.checks;
    for (const finding of report.findings) result.findings.push(finding);
    completed++;
  };
  progress();
  const files = Object.fromEntries(await Promise.all(configurationPaths.map(async path => [path, await read(path)] as const)));
  const config = analyze<ScanMessage>(files);
  add(config);
  const manifest = files["package.json"];
  const manifestIssue = config.checks.filter(check => check.path === "package.json" && check.status !== "checked");
  group = "launch";
  progress();
  const launch = await analyzeLaunch<ScanMessage>(manifest, read);
  if (!launch.checks.length) launch.checks = manifestIssue;
  add(launch);
  group = "dependencies";
  progress();
  const dependencies = await analyzeDependencies<ScanMessage>(manifest, read, async dependency =>
    local ? undefined : request<PackageFiles | undefined>({ dependency }));
  if (!dependencies.checks.length) dependencies.checks = manifestIssue;
  if (local) for (const check of dependencies.checks) {
    if (check.reason?.key === "dependencyArchive") check.reason = { key: "localOffline" };
  }
  add(dependencies);
  const parallel = job.kind === "remote" && job.inventory.status === "read" &&
    navigator.hardwareConcurrency >= 4 && job.inventory.batchSize === 10 &&
    job.inventory.paths.filter(path => /\.(?:m?js(?:\.download)?|jsx)$/i.test(path)).length >= 64;
  const web = parallel ? request<ScanReport<ScanMessage> | undefined>({ parallelWeb: true }) : undefined;
  for (const [key, analyzeFiles] of [
    ["source", analyzeSource], ["python", analyzePython], ["automation", analyzeAutomation],
  ] as const) {
    group = key;
    progress();
    add(await analyzeFiles<ScanMessage>(sources, path => {
      if (!reuse?.[key]?.has(path)) return false;
      reused++;
      return true;
    }));
  }
  group = "web";
  progress();
  const parallelReport = await web;
  if (parallelReport) {
    for (const check of parallelReport.checks) if (check.status === "checked") seen.add(check.path);
  }
  add(parallelReport ?? await analyzeWeb<ScanMessage>(sources));
  group = "project";
  progress();
  add(await analyzeProject<ScanMessage>(sources));
  if (local?.unsupported.length) {
    const reported = new Set(Object.values(result.checkGroups).flat().map(item => item?.path));
    const extra = local.unsupported.filter(path => !reported.has(path));
    if (extra.length) result.checkGroups.archive = extra.map(path => ({
      path, status: "unavailable", reason: { key: "localUnsupported" },
    }));
  }
  progress();
  send({ result: { ...result, reused }, clean });
}

self.onmessage = ({ data }: MessageEvent<Job>) => {
  scan(data).catch(error => send({ error: error instanceof ScanError ? error.localized : { key: "scanFailed" } }));
};
