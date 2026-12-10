import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { valid } from "semver";

const slowMistReport = "https://slowmist.medium.com/threat-intelligence-uncovering-a-web3-interview-scam-bb366694b7f3";
const reviewed = [
  { name: "@solana/web3.js", id: "MAL-2024-11183" },
  { name: "animatecss-tailwind-adapter", id: "MAL-2026-17665" },
  { name: "animatecss-tailwind-bridge", id: "MAL-2026-17666" },
  { name: "axios", id: "MAL-2026-2307" },
  { name: "chalk", id: "MAL-2025-46969" },
  { name: "chalk-template", id: "MAL-2025-46970" },
  { name: "debug", id: "MAL-2025-46974" },
  { name: "redux-ace", id: "MAL-2025-31949", refinement: { versions: ["1.0.3"], url: slowMistReport } },
  { name: "rtk-logger", id: "MAL-2025-42073", refinement: { versions: ["1.11.5"], url: slowMistReport } },
  { name: "tailwind-animatecss-uniform", id: "MAL-2026-17667" },
];
const maxRecords = 64;
const maxVersions = 512;
const maxRecordBytes = 512 * 1024;
const advisoryId = /^MAL-\d{4}-\d{1,9}$/;
const npmName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const snapshot = new URL("../src/advisories.ts", import.meta.url);

function exactVersions(value, id) {
  if (!Array.isArray(value) || value.length > maxVersions || value.some(version =>
    typeof version !== "string" || valid(version) !== version)) {
    throw new Error(`Invalid exact npm versions in ${id}`);
  }
  return value;
}

function packageWide(affected) {
  const ranges = affected.ranges;
  const events = ranges?.[0]?.events;
  return Array.isArray(ranges) && ranges.length === 1 && ranges[0]?.type === "SEMVER" &&
    Array.isArray(events) && events.length === 1 && events[0]?.introduced === "0" && Object.keys(events[0]).length === 1;
}

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export async function buildCatalog(entries, readRecord = readAdvisory) {
  const ids = new Set();
  if (!Array.isArray(entries) || !entries.length || entries.length > maxRecords) {
    throw new Error(`Expected 1 to ${maxRecords} reviewed advisory records`);
  }
  for (const { id, name, refinement } of entries) {
    if (typeof id !== "string" || !advisoryId.test(id) || ids.has(id) ||
        typeof name !== "string" || name.length > 214 || !npmName.test(name)) {
      throw new Error("Invalid or duplicate reviewed advisory");
    }
    if (refinement && (!exactVersions(refinement.versions, id).length ||
        typeof refinement.url !== "string" || !refinement.url.startsWith("https://"))) {
      throw new Error(`Invalid reviewed refinement for ${id}`);
    }
    ids.add(id);
  }

  const versions = new Map();
  const omitted = [];
  for (const { id, name, refinement } of [...entries].sort((a, b) => compare(a.id, b.id))) {
    const record = await readRecord(id);
    if (record?.id !== id) throw new Error(`Unexpected advisory ID for ${id}`);
    if (typeof record.withdrawn === "string" && record.withdrawn) {
      omitted.push({ id, reason: "withdrawn" });
      continue;
    }
    if (record.withdrawn !== undefined || typeof record.modified !== "string" ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(record.modified) ||
        !Number.isFinite(Date.parse(record.modified)) || !Array.isArray(record.affected)) {
      throw new Error(`Malformed OSV record ${id}`);
    }

    const affected = record.affected.filter(entry => entry?.package?.ecosystem === "npm" && entry.package.name === name);
    if (!affected.length) throw new Error(`No npm package ${name} in ${id}`);
    const explicit = affected.flatMap(entry => entry.versions === undefined ? [] : exactVersions(entry.versions, id));
    const refined = !explicit.length && refinement && affected.every(packageWide);
    const selected = refined ? refinement.versions : explicit;
    if (!selected.length) {
      omitted.push({ id, reason: "no exact versions" });
      continue;
    }

    for (const version of selected) {
      const key = `${name}@${version}`;
      if (versions.has(key)) continue;
      versions.set(key, {
        name, version, id, url: `https://osv.dev/vulnerability/${id}`, modified: record.modified,
        ...(refined ? { reviewUrl: refinement.url } : {}),
      });
      if (versions.size > maxVersions) throw new Error(`Advisory catalog exceeds ${maxVersions} exact versions`);
    }
  }
  return { entries: [...versions.values()].sort((a, b) => compare(a.name, b.name) || compare(a.version, b.version)), omitted };
}

export async function readAdvisory(id, request = fetch) {
  if (typeof id !== "string" || !advisoryId.test(id)) throw new Error("Invalid advisory ID");
  const response = await request(`https://api.osv.dev/v1/vulns/${id}`, {
    headers: { accept: "application/json" }, credentials: "omit", redirect: "error", signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > maxRecordBytes) {
    await response.body?.cancel();
    throw new Error(`Unreadable OSV response for ${id} (HTTP ${response.status})`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      bytes += value.byteLength;
      if (bytes > maxRecordBytes) throw new Error(`OSV response for ${id} exceeds ${maxRecordBytes} bytes`);
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

export function renderCatalog(entries) {
  const records = entries.map(entry => `${JSON.stringify(entry, null, 2).replace(/^/gm, "  ")},`).join("\n");
  return `// Generated by packages/scanner/scripts/refresh-npm-advisories.mjs.\n` +
    `// Published advisory metadata only. This is a reviewed subset of OSV.\n` +
    `type NpmAdvisory = {\n` +
    `  name: string;\n  version: string;\n  id: string;\n  url: string;\n  modified: string;\n  reviewUrl?: string;\n};\n\n` +
    `export const npmAdvisories: readonly NpmAdvisory[] = [\n${records}\n];\n`;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--check")) throw new Error("Expected --check or no arguments");
  const catalog = await buildCatalog(reviewed);
  const generated = renderCatalog(catalog.entries);
  for (const { id, reason } of catalog.omitted) console.log(`Omitted ${id} (${reason})`);
  if (args[0] === "--check") {
    if (await readFile(snapshot, "utf8") !== generated) throw new Error("Bundled npm advisory catalog differs from OSV");
  } else {
    // Save only after every reviewed record has been read and validated.
    const tmp = new URL(`./advisories-${process.pid}.tmp`, snapshot);
    await writeFile(tmp, generated, { flag: "wx" });
    try { await rename(tmp, snapshot); }
    finally { await rm(tmp, { force: true }); }
  }
  console.log(`${catalog.entries.length} known affected npm versions`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
