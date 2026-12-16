import type { ScanReport } from "@repopeek/scanner";
import type { Host } from "./github";

export type ToolReport = {
  host?: Host;
  name: string;
  sha?: string;
  reused?: number;
  findings: ScanReport["findings"];
  checkGroups: Partial<Record<string, ScanReport["checks"]>>;
};

type Reference = { path: string; rule: string; pkg: string };
export type Snapshot = {
  name: string;
  host: Host;
  sha: string;
  saved: string;
  refs: Reference[];
  unavailable: number;
};

export const storageKey = "repopeek.snapshots.v1";

function validTarget(host: unknown, name: unknown, sha: unknown) {
  return typeof host === "string" && ["github.com", "bitbucket.org", "gitlab.com", "gitee.com"].includes(host) &&
    typeof name === "string" && name.length <= 512 &&
    /^[a-z0-9_][a-z0-9_.-]*(\/[a-z0-9_][a-z0-9_.-]*)+$/i.test(name) &&
    (host === "gitlab.com" || name.split("/").length === 2) &&
    typeof sha === "string" && /^[a-f0-9]{40}$/i.test(sha);
}

// New scans run against the same revision. Never include paths, findings or existing URL parameters.
export function scanHash({ host, name, sha }: Pick<ToolReport, "host" | "name" | "sha">) {
  if (host !== "github.com" || !validTarget(host, name, sha)) return;
  const repo = `https://github.com/${name}/commit/${sha}`;
  return "#" + new URLSearchParams({ repo, scan: "1" }).toString();
}

// Never copy command strings, links or arbitrary metadata into saved references.
export function safeLabel(text: string) {
  if (text.length > 512 || /[\\\x00-\x1f?&#=:;`$|<>]/.test(text) ||
      /(?:gh[pousr]_|github_pat_|npm_|sk-|AKIA)[a-z0-9_-]{12,}/i.test(text)) return "[redacted]";
  return text;
}

function reference({ path, rule, pkg }: Reference) {
  return { path: safeLabel(path), rule: safeLabel(rule), pkg: safeLabel(pkg) };
}

export function snapshot({ host, name, sha, findings, checkGroups }: ToolReport): Snapshot | undefined {
  if (!host || !sha || !validTarget(host, name, sha)) return;
  return {
    host, name, sha, saved: new Date().toISOString(),
    refs: findings.map(f => reference({
      path: f.path, rule: f.detail.key, pkg: f.dependency ? `${f.dependency.name}@${f.dependency.version}` : "",
    })),
    unavailable: Object.values(checkGroups).reduce((n, checks) =>
      n + (checks?.filter(check => check.status === "unavailable").length ?? 0), 0),
  };
}

export function parseHistory(raw: string | null): Snapshot[] {
  if (raw === null) return [];
  const items = JSON.parse(raw);
  if (!Array.isArray(items) || items.length > 20 || items.some(s =>
    !s || !validTarget(s.host, s.name, s.sha) || !Number.isSafeInteger(s.unavailable) || s.unavailable < 0 ||
    typeof s.saved !== "string" || !Number.isFinite(Date.parse(s.saved)) ||
    !Array.isArray(s.refs) || !s.refs.every((ref: Reference) => ref &&
      typeof ref.path === "string" && typeof ref.pkg === "string" && typeof ref.rule === "string")
  )) throw new Error("Invalid history");
  return items.map(({ name, host, sha, saved, refs, unavailable }: Snapshot) => ({
    name, host, sha, saved: new Date(saved).toISOString(), refs: refs.map(reference), unavailable,
  }));
}

export function remember(items: Snapshot[], next: Snapshot) {
  return [next, ...items.filter(item =>
    item.sha !== next.sha || item.host !== next.host || item.name !== next.name)].slice(0, 20);
}

// Match repeated rule occurrences as a multiset and ignore line shifts.
function extra(refs: Reference[], baseline: Reference[]) {
  const key = (ref: Reference) => JSON.stringify([ref.path, ref.rule, ref.pkg]);
  const counts = new Map<string, number>();
  for (const ref of baseline) counts.set(key(ref), (counts.get(key(ref)) ?? 0) + 1);
  return refs.filter(ref => {
    const id = key(ref);
    const remaining = counts.get(id) ?? 0;
    if (!remaining) return true;
    counts.set(id, remaining - 1);
    return false;
  });
}

export function compareScans(before: Snapshot, now: Snapshot) {
  if (before.host !== now.host || before.name !== now.name) return;
  return { added: extra(now.refs, before.refs), absent: extra(before.refs, now.refs) };
}
