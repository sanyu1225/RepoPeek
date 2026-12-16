import { parseTree, type Node } from "jsonc-parser";
import { satisfies, validRange } from "semver";
import { indicatorFindings } from "./indicators";
import { npmAdvisories } from "./advisories";
import { lockfiles, object, parseLock, type LockPath } from "./lockfiles";
import { inspectSource } from "./launch";
import type { FileResult, ScanMessage, ScanReport } from "./index";

export type LockedPackage = { name: string; version: string; integrity: string | null };
export type PackageFiles = { files: { path: string; text: string; traced?: boolean }[]; partial: boolean; trace?: ScanReport<{ key: "dependencyPartial" }> };
const archiveLimit = 12;
const batchSize = 3;
const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const packageVersion = /^\d+\.\d+\.\d+(?:-[a-z\d.-]+)?(?:\+[a-z\d.-]+)?$/i;
const directFields = ["dependencies", "optionalDependencies", "devDependencies"];
const declaredFields = [...directFields, "peerDependencies"];
const advisoryNames = new Set(npmAdvisories.map(advisory => advisory.name));
const advisoryVersions = new Set(npmAdvisories.map(({ name, version }) => `${name}@${version}`));

type LockEntry = NonNullable<ReturnType<typeof parseLock>>[number];

function lineNumber(text: string, node: Node | undefined) {
  return node ? text.slice(0, node.parent?.offset ?? node.offset).split(/\r\n|\n|\r/).length : undefined;
}

function objectTree(text: string) {
  try { return parseTree(text.replace(/^\uFEFF/, " ")); }
  catch { return undefined; }
}

function propertyAt(root: Node | undefined, keys: string[]) {
  let node = root;
  for (const key of keys) {
    if (node?.type !== "object") return undefined;
    let property: Node | undefined;
    for (const child of node.children ?? []) {
      // Follow the same duplicate-key resolution as JSON.parse.
      if (child.children?.[0]?.value === key) property = child;
    }
    node = property?.children?.[1];
  }
  return node;
}

function checkAdvisories<Reason extends ScanMessage>(
  report: ScanReport<Reason>,
  config: Record<string, unknown>,
  manifestText: string,
  packages: LockEntry[],
  lockPath: LockPath,
  lockText?: string,
) {
  const lockedMatches = new Map<string, LockEntry>();
  for (const entry of packages) {
    const data = object(entry.metadata);
    const name = data?.name ?? entry.name;
    if (data?.link === true || typeof name !== "string" || typeof data?.version !== "string") continue;
    const key = `${name}@${data.version}`;
    if (advisoryVersions.has(key) && !lockedMatches.has(key)) lockedMatches.set(key, entry);
  }
  const declarations = declaredFields.flatMap(field => Object.entries(object(config[field]) ?? {}).flatMap(([declaredName, requirement]) => {
    // npm aliases declare the actual package name after the npm: prefix.
    const alias = typeof requirement === "string" && /^npm:((?:@[^/]+\/)?[^@]+)(?:@(.*))?$/.exec(requirement);
    const name = alias ? alias[1] : declaredName;
    if (!advisoryNames.has(name)) return [];
    const specifier = alias ? alias[2] : requirement;
    const range = typeof specifier === "string" && specifier.length <= 256 ? validRange(specifier) : null;
    return [{ field, declaredName, name, requirement, range }];
  }));
  if (!lockedMatches.size && !declarations.length) return;

  const manifestTree = declarations.length ? objectTree(manifestText) : undefined;
  const lockTree = lockPath === lockfiles.npm && lockText ? objectTree(lockText) : undefined;
  const topLevel = new Map(packages.filter(entry => entry.packageKey && entry.top).map(entry => [entry.name, entry]));
  const unresolvedNames = new Set<string>();
  for (const advisory of npmAdvisories) {
    const { name, version, id, url } = advisory;
    const title = { key: "dependencyAdvisoryTitle" as const, values: { name, version } };
    const locked = lockedMatches.get(`${name}@${version}`);
    if (locked) {
      const node = locked.packageKey ? propertyAt(lockTree, ["packages", locked.packageKey, "version"]) : undefined;
      const line = lockText ? lineNumber(lockText, node) : undefined;
      report.findings.push({ phase: "Dependency", path: lockPath, line, title, advisory: { id, url },
        detail: { key: "dependencyAdvisoryLocked" } });
      continue;
    }

    let match: { line?: number; requirement: string; exact: boolean } | undefined;
    let unresolved = false;
    for (const { field, declaredName, name: declaredPackage, requirement, range } of declarations) {
      if (declaredPackage !== name) continue;
      if (range === null) {
        unresolved = true;
        continue;
      }
      if (!satisfies(version, range) || match?.exact) continue;
      const lockedRequirement = propertyAt(lockTree, ["packages", "", field, declaredName]);
      const direct = object(topLevel.get(declaredName)?.metadata);
      if (lockedRequirement?.type === "string" && lockedRequirement.value === requirement &&
          direct?.link !== true && (direct?.name ?? declaredName) === name &&
          typeof direct?.version === "string" && satisfies(direct.version, range) && direct.version !== version) continue;
      const node = propertyAt(manifestTree, [field, declaredName]);
      match = { line: lineNumber(manifestText, node), requirement: String(requirement), exact: range === version };
    }
    if (match) {
      const { line, exact, requirement } = match;
      report.findings.push({ phase: "Dependency", path: "package.json", line, title, advisory: { id, url },
        detail: exact ? { key: "dependencyAdvisoryExact" } : { key: "dependencyAdvisoryRange", values: { range: requirement } } });
    } else if (unresolved) {
      unresolvedNames.add(name);
    }
  }
  if (unresolvedNames.size) report.checks.push({ path: "package.json", status: "unavailable",
    reason: { key: "dependencyAdvisoryUnresolved", values: { name: [...unresolvedNames].join(", ") } } });
}

function parse(text: string) {
  try { return object(JSON.parse(text.replace(/^\uFEFF/, ""))); }
  catch { return undefined; }
}

// Nested manifests are declaration-only. Never resolve registries from .npmrc.
export function checkNestedManifest<Reason extends ScanMessage>(report: ScanReport<Reason>, path: string, text: string) {
  const config = parse(text);
  if (!config || declaredFields.some(field => config[field] !== undefined && !object(config[field]))) {
    report.checks.push({ path, status: "unavailable", reason: { key: "projectPartial", values: { kind: "npm declarations" } } });
    return;
  }
  const nested: ScanReport<Reason> = { findings: [], checks: [] };
  checkAdvisories(nested, config, text, [], lockfiles.npm);
  for (const item of nested.findings) report.findings.push({ ...item, path });
  for (const check of nested.checks) report.checks.push({ ...check, path });
  if (!nested.checks.length) report.checks.push({ path, status: "checked",
    reason: { key: "dependencyAdvisoryCoverage", values: { count: npmAdvisories.length } } });
}

export async function analyzeDependencies<Reason extends ScanMessage>(
  manifest: FileResult<Reason> | undefined,
  readLock: (path: LockPath) => Promise<FileResult<Reason>>,
  readPackage: (dependency: LockedPackage) => Promise<PackageFiles | undefined>,
): Promise<ScanReport<Reason>> {
  const report: ScanReport<Reason> = { findings: [], checks: [] };
  const config = manifest?.status === "read" ? parse(manifest.text) : undefined;
  if (manifest?.status !== "read" || !config) return report;
  const advisoryCheck = { path: "package.json", status: "checked", reason: {
    key: "dependencyAdvisoryCoverage", values: { count: npmAdvisories.length },
  } } as const;
  const direct = new Set(directFields.flatMap(
    field => Object.keys(object(config?.[field]) ?? {}),
  ));
  const manager = typeof config.packageManager === "string" ? config.packageManager.split("@")[0] : "";
  const paths = manager === "pnpm" || manager === "yarn" || manager === "npm"
    ? [lockfiles[manager]] : Object.values(lockfiles);
  let path = paths[0];
  let lock = await readLock(path);
  for (const alternative of paths.slice(1)) {
    if (lock.status !== "missing") break;
    path = alternative;
    lock = await readLock(path);
  }
  const packages = lock.status === "read" ? parseLock(path, lock.text) : undefined;
  checkAdvisories(report, config, manifest.text, packages ?? [], path, lock.status === "read" ? lock.text : undefined);
  if (!direct.size && lock.status === "missing") {
    report.checks.push(advisoryCheck);
    return report;
  }
  if (!packages) {
    report.checks.push({
      path: lock.status === "missing" ? paths.join(" / ") : path, status: "unavailable",
      reason: lock.status === "unavailable" ? lock.reason : { key: "dependencyLock" },
    });
    report.checks.push(advisoryCheck);
    return report;
  }

  const candidates = new Map<string, { dependency: LockedPackage; priority: number }>();
  let incomplete = false;
  const lockedDirect = new Set<string>();
  for (const { name, metadata, top, registryHash } of packages) {
    const data = object(metadata);
    if (!packageName.test(name) || name.length > 214 || data?.link === true ||
        data?.name && data.name !== name || typeof data?.version !== "string" ||
        !packageVersion.test(data.version) || (!registryHash && (typeof data.integrity !== "string" ||
        !/^sha512-[a-z\d+/]{86}==$/i.test(data.integrity)))) {
      incomplete = true;
      continue;
    }

    const dependency = { name, version: data.version, integrity: typeof data.integrity === "string" ? data.integrity : null };
    if (top) lockedDirect.add(name);
    const key = `${name}@${dependency.version}`;
    const existing = candidates.get(key);
    if (existing && existing.dependency.integrity !== dependency.integrity) {
      incomplete = true;
      continue;
    }
    const priority = Number(data.hasInstallScript === true) * 2 + Number(top && direct.has(name));
    if (!existing || priority > existing.priority) candidates.set(key, { dependency, priority });
  }

  if ([...direct].some(name => !lockedDirect.has(name))) incomplete = true;
  const ordered = [...candidates.values()].sort((a, b) => b.priority - a.priority);
  // A small, explicit cap keeps a browser scan from downloading an entire dependency tree.
  const available = ordered.filter(({ dependency }) => {
    if (!advisoryVersions.has(`${dependency.name}@${dependency.version}`)) return true;
    report.checks.push({ path: `${dependency.name}@${dependency.version}`, status: "unavailable",
      reason: { key: "dependencyAdvisoryArchiveSkipped" } });
    return false;
  });
  // Keep all install hooks first. Reserve up to a third of the remaining budget
  // for indirect packages so large root manifests cannot crowd them out.
  const hooks = available.filter(item => item.priority >= 2).slice(0, archiveLimit);
  const indirect = available.filter(item => item.priority === 0);
  const remaining = archiveLimit - hooks.length;
  const roots = available.filter(item => item.priority === 1)
    .slice(0, remaining - Math.min(indirect.length, Math.ceil(remaining / 3)));
  const selected = [...hooks, ...roots, ...indirect.slice(0, remaining - roots.length)];
  if (incomplete || (!selected.length && direct.size)) {
    report.checks.push({ path, status: "unavailable", reason: { key: "dependencyCoverage" } });
  }
  if (available.length > selected.length) {
    report.checks.push({ path, status: "unavailable", reason: { key: "dependencyBudget",
      values: { selected: selected.length, available: available.length } } });
  } else if (!incomplete && (selected.length || !direct.size)) {
    report.checks.push({ path, status: "checked" });
  }

  function inspectPackage(dependency: LockedPackage, result?: PackageFiles) {
    const label = `${dependency.name}@${dependency.version}`;
    if (!result) {
      report.checks.push({ path: label, status: "unavailable", reason: { key: "dependencyArchive" } });
      return;
    }
    if (dependency.integrity === null) report.checks.push({
      path: label, status: "unavailable", reason: { key: "registryIntegrity" },
    });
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
      for (const finding of indicatorFindings(file.path, file.text)) {
        report.findings.push({ ...finding, phase: "Dependency", dependency });
      }
      // Hook paths were already inspected by the launch tracer.
      if (file.traced) continue;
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
    if (!partial && dependency.integrity === null) return;
    report.checks.push(partial
      ? { path: label, status: "unavailable", reason: { key: "dependencyPartial" } }
      : { path: label, status: "checked" });
  }
  for (let i = 0; i < selected.length; i += batchSize) {
    const batch = selected.slice(i, i + batchSize);
    const results = await Promise.all(batch.map(async ({ dependency }) => {
      try { return await readPackage(dependency); }
      catch { return undefined; }
    }));
    for (const [offset, { dependency }] of batch.entries()) inspectPackage(dependency, results[offset]);
  }
  report.checks.push(advisoryCheck);
  return report;
}
