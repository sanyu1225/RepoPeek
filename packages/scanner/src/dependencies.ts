import { inspectSource } from "./launch";
import type { FileResult, ScanMessage, ScanReport } from "./index";

export type LockedPackage = { name: string; version: string; integrity: string };
export type PackageFiles = { files: { path: string; text: string }[]; partial: boolean; trace?: ScanReport<{ key: "dependencyPartial" }> };
const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const packageVersion = /^\d+\.\d+\.\d+(?:-[a-z\d.-]+)?(?:\+[a-z\d.-]+)?$/i;

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function parse(text: string) {
  try { return object(JSON.parse(text.replace(/^\uFEFF/, ""))); }
  catch { return undefined; }
}

export async function analyzeDependencies<Reason extends ScanMessage>(
  manifest: FileResult<Reason> | undefined,
  readLock: () => Promise<FileResult<Reason>>,
  readPackage: (dependency: LockedPackage) => Promise<PackageFiles | undefined>,
): Promise<ScanReport<Reason>> {
  const report: ScanReport<Reason> = { findings: [], checks: [] };
  const config = manifest?.status === "read" ? parse(manifest.text) : undefined;
  const direct = new Set(["dependencies", "optionalDependencies", "devDependencies"].flatMap(
    field => Object.keys(object(config?.[field]) ?? {}),
  ));
  if (!direct.size) return report;

  const lock = await readLock();
  const packages = lock.status === "read" ? object(parse(lock.text)?.packages) : undefined;
  if (!packages) {
    report.checks.push({
      path: "package-lock.json", status: "unavailable",
      reason: lock.status === "unavailable" ? lock.reason : { key: "dependencyLock" },
    });
    return report;
  }

  const candidates = new Map<string, { dependency: LockedPackage; priority: number }>();
  let incomplete = false;
  const lockedDirect = new Set<string>();
  for (const [path, metadata] of Object.entries(packages)) {
    if (!path.startsWith("node_modules/")) continue;
    const name = path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
    const data = object(metadata);
    if (!packageName.test(name) || name.length > 214 || data?.link === true ||
        data?.name && data.name !== name || typeof data?.version !== "string" ||
        !packageVersion.test(data.version) || typeof data.integrity !== "string" ||
        !/^sha512-[a-z\d+/]{86}==$/i.test(data.integrity)) {
      incomplete = true;
      continue;
    }

    const dependency = { name, version: data.version, integrity: data.integrity };
    if (path === `node_modules/${name}`) lockedDirect.add(name);
    const key = `${name}@${dependency.version}`;
    const existing = candidates.get(key);
    if (existing && existing.dependency.integrity !== dependency.integrity) {
      incomplete = true;
      continue;
    }
    const priority = Number(data.hasInstallScript === true) * 2 + Number(direct.has(name));
    if (!existing || priority > existing.priority) candidates.set(key, { dependency, priority });
  }

  if ([...direct].some(name => !lockedDirect.has(name))) incomplete = true;
  const ordered = [...candidates.values()].sort((a, b) => b.priority - a.priority);
  // A small, explicit cap keeps a browser scan from downloading an entire dependency tree.
  const selected = ordered.slice(0, 4);
  if (incomplete || ordered.length > selected.length || !selected.length) {
    report.checks.push({ path: "package-lock.json", status: "unavailable", reason: { key: "dependencyCoverage" } });
  } else {
    report.checks.push({ path: "package-lock.json", status: "checked" });
  }

  const results = await Promise.all(selected.map(async ({ dependency }) => {
    try { return { dependency, result: await readPackage(dependency) }; }
    catch { return { dependency, result: undefined }; }
  }));
  for (const { dependency, result } of results) {
    const label = `${dependency.name}@${dependency.version}`;
    if (!result) {
      report.checks.push({ path: label, status: "unavailable", reason: { key: "dependencyArchive" } });
      continue;
    }
    let partial = result.partial;
    if (result.trace) {
      for (const finding of result.trace.findings) {
        report.findings.push({ ...finding, phase: "Dependency", dependency });
      }
      for (const check of result.trace.checks) {
        if (check.status === "checked") continue;
        partial = true;
        report.checks.push({ ...check, path: `${label}/${check.path}` });
      }
    }
    for (const file of result.files) {
      const source = inspectSource(file.text, file.path);
      if (!source) { partial = true; continue; }
      if (source.network === undefined) continue;
      for (const [api, line] of source.processCalls) {
        report.findings.push({ phase: "Dependency", path: file.path, line, dependency,
          title: { key: "processCallTitle", values: { api } }, detail: { key: "processCall" } });
      }
      for (const [line, title, detail] of [
        [source.evaluation, "launchEvalTitle", "launchEval"],
        [source.processCalls.size ? undefined : source.subprocess, "launchProcessTitle", "launchProcess"],
      ] as const) {
        if (line === undefined) continue;
        report.findings.push({
          phase: "Dependency", path: file.path, line, dependency,
          title: { key: title }, detail: { key: detail },
        });
      }
    }
    report.checks.push(partial
      ? { path: label, status: "unavailable", reason: { key: "dependencyPartial" } }
      : { path: label, status: "checked" });
  }
  return report;
}
