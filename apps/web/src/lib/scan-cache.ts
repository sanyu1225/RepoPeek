import type { ScanReport } from "@repopeek/scanner";
import { safeLabel } from "./report-tools";

export type Independent = "source" | "python" | "automation";
export type CleanPaths = Partial<Record<Independent, Set<string>>>;

// Cache only successful, finding-free local checks. No source, messages or cross-file
// conclusions survive a scan. Missing and partial checks must always be retried.
export function cleanPaths(report: ScanReport) {
  const paths = new Set<string>();
  for (const check of report.checks) if (check.status === "checked" && safeLabel(check.path) === check.path) paths.add(check.path);
  for (const check of report.checks) if (check.status !== "checked") paths.delete(check.path);
  for (const finding of report.findings) paths.delete(finding.path);
  return paths;
}

type Entry = { group: Independent; path: string; blob: string };

// Each page instance runs one bundled ruleset. A reload starts a new cache.
// Retain one GitHub repository only, bounded by entry count and string payload.
export function createCheckCache() {
  let repo = "";
  let entries: Entry[] = [];
  return {
    lookup(name: string, ids: Record<string, string>): CleanPaths {
      const matches: CleanPaths = {};
      if (repo === name) for (const { group, path, blob } of entries) {
        if (Object.hasOwn(ids, path) && ids[path] === blob) (matches[group] ??= new Set()).add(path);
      }
      return matches;
    },
    replace(name: string, ids: Record<string, string>, clean: CleanPaths) {
      const next: Entry[] = [];
      let bytes = 0;
      for (const group of ["source", "python", "automation"] as const) {
        for (const path of clean[group] ?? []) {
          const blob = ids[path];
          if (!Object.hasOwn(ids, path) || typeof blob !== "string" || !/^[a-f\d]{40}$/i.test(blob)) continue;
          const size = (group.length + path.length + blob.length) * 2;
          if (next.length >= 2048 || bytes + size > 2 * 1024 * 1024) break;
          bytes += size;
          next.push({ group, path, blob });
        }
      }
      repo = name;
      entries = next;
    },
  };
}
