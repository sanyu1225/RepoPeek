import { parseDocument } from "yaml";

export const lockfiles = { npm: "package-lock.json", pnpm: "pnpm-lock.yaml", yarn: "yarn.lock" } as const;
export type LockPath = typeof lockfiles[keyof typeof lockfiles];
type Entry = { name: string; metadata: unknown; top: boolean; registryHash?: boolean; packageKey?: string };

export function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function classic(text: string): Entry[] {
  const entries: Entry[] = [];
  for (const stanza of text.replace(/^#.*$/gm, "").trim().split(/\n(?=\S)/)) {
    const [header, ...fields] = stanza.split("\n");
    const descriptors = header.trim().replace(/:$/, "").split(/,\s+/).map(s => s.replace(/^"|"$/g, ""));
    const names = descriptors.map(s => /^(@?[^@]+)@([^:]+)$/.exec(s)?.[1]);
    const name = names[0];
    const metadata: Record<string, string> = {};
    for (const field of fields) {
      const match = /^  (version|integrity)\s+"?([^"\s]+)"?\s*$/.exec(field);
      if (match) metadata[match[1]] = match[2];
    }
    entries.push({ name: name && names.every(n => n === name) && header.trimEnd().endsWith(":") ? name : "", metadata, top: true });
  }
  return entries;
}

export function parseLock(path: LockPath, text: string): Entry[] | undefined {
  try {
    text = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
    if (path === lockfiles.npm) {
      const packages = object(JSON.parse(text).packages);
      if (!packages) return;
      return Object.entries(packages).filter(([key]) => key.startsWith("node_modules/")).map(([key, metadata]) => {
        const name = key.slice(key.lastIndexOf("node_modules/") + 13);
        return { name, metadata, top: key === "node_modules/" + name, packageKey: key };
      });
    }
    if (path === lockfiles.yarn && /^# yarn lockfile v1\s*$/m.test(text)) return classic(text);
    const doc = parseDocument(text, { schema: "core", prettyErrors: false });
    if (doc.errors.length || doc.warnings.length) return;
    const data = object(doc.toJS({ maxAliasCount: 0 }));
    if (!data) return;
    if (path === lockfiles.pnpm) {
      if (!/^(?:5|6|9)(?:\.\d+)?$/.test(String(data.lockfileVersion))) return;
      const packages = object(data.packages);
      if (!packages) return;
      return Object.entries(packages).map(([key, value]) => {
        const record = object(value);
        const resolution = object(record?.resolution);
        const match = /^\/?(@[^/]+\/[^/@]+|[^/@]+)[@/]([^(_]+)(?:[(_].*)?$/.exec(key);
        return { name: match?.[1] ?? "", top: true, metadata: {
          version: match?.[2], integrity: resolution?.integrity, hasInstallScript: record?.requiresBuild,
        } };
      });
    }
    if (!object(data.__metadata)) return;
    return Object.entries(data).filter(([key]) => key !== "__metadata").map(([, value]) => {
      const record = object(value);
      const match = /^(@?[^@]+)@npm:([^:]+)$/.exec(String(record?.resolution));
      return { name: match?.[1] ?? "", metadata: { version: match?.[2] === record?.version ? record?.version : undefined },
        top: true, registryHash: true };
    });
  } catch { return undefined; }
}
