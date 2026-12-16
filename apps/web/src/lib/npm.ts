import { analyzeLaunch } from "@repopeek/scanner/launch";
import type { LockedPackage, PackageFiles } from "@repopeek/scanner/dependencies";

const compressedLimit = 1_500_000;
const expandedLimit = 6_000_000;
const sourceLimit = 256 * 1024;
const fileLimit = 16;
const decoder = new TextDecoder("utf-8", { fatal: true });

async function readBytes(stream: ReadableStream<Uint8Array>, limit: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) {
        throw new Error("Archive exceeds the read limit");
      }
      chunks.push(value);
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  const joined = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.length; }
  return joined;
}

async function parseArchive(bytes: Uint8Array): Promise<PackageFiles> {
  const files: PackageFiles["files"] = [];
  const sources = new Map<string, Uint8Array>();
  let manifest: Uint8Array | undefined;
  let partial = false;
  let offset = 0;
  function field(start: number, length: number) {
    const value = bytes.subarray(offset + start, offset + start + length);
    const end = value.indexOf(0);
    return decoder.decode(end < 0 ? value : value.subarray(0, end));
  }

  while (offset + 512 <= bytes.length && bytes[offset] !== 0) {
    const name = field(0, 100);
    const prefix = field(345, 155);
    const pathname = prefix ? `${prefix}/${name}` : name;
    const sizeField = field(124, 12).trim();
    const type = field(156, 1);
    if (!/^[0-7]+$/.test(sizeField)) throw new Error("Invalid archive header");
    const size = Number.parseInt(sizeField, 8);
    const start = offset + 512;
    if (!Number.isSafeInteger(size) || start + size > bytes.length) throw new Error("Truncated archive");

    const isFile = type === "" || type === "0";
    const isSource = /\.(?:[cm]?[jt]s|[jt]sx|sh|bash)$/.test(pathname);
    if (isFile && pathname === "package/package.json" && size <= sourceLimit) {
      manifest = bytes.subarray(start, start + size);
    } else if (isFile && isSource) {
      const path = pathname.slice("package/".length);
      const safe = pathname.startsWith("package/") && /^[a-z0-9_.@/-]+$/i.test(path) &&
        !path.split("/").some(segment => !segment || segment === "." || segment === "..");
      if (safe && size <= sourceLimit) {
        sources.set(path, bytes.subarray(start, start + size));
      } else partial = true;
    } else if (["1", "2", "g", "x", "L", "K"].includes(type) || isFile && /\.(?:node|wasm|sh|ps1|exe|bat|cmd)$/i.test(pathname)) {
      partial = true;
    }
    offset = start + Math.ceil(size / 512) * 512;
  }
  const traced = new Set<string>();
  const hookFiles: PackageFiles["files"] = [];
  let trace: PackageFiles["trace"];
  try {
    const text = decoder.decode(manifest);
    const config = JSON.parse(text);
    if (!config || typeof config !== "object" || Array.isArray(config) ||
        config.scripts !== undefined && (!config.scripts || typeof config.scripts !== "object" || Array.isArray(config.scripts))) {
      partial = true;
    } else {
      trace = await analyzeLaunch<{ key: "dependencyPartial" }>({ status: "read", text }, async path => {
        const bytes = sources.get(path);
        if (!bytes) return { status: "missing" };
        const previous = hookFiles.find(file => file.path === path);
        if (previous) return { status: "read", text: previous.text };
        if (traced.size >= fileLimit) return { status: "unavailable", reason: { key: "dependencyPartial" } };
        traced.add(path);
        try {
          const text = decoder.decode(bytes);
          hookFiles.push({ path, text, traced: true });
          return { status: "read", text };
        } catch { return { status: "unavailable", reason: { key: "dependencyPartial" } }; }
      }, "installed-package");
    }
  } catch { partial = true; }
  for (const path of sources.keys()) {
    if (traced.has(path)) continue;
    if (/\.(?:ba)?sh$/.test(path)) { partial = true; continue; }
    if (files.length + traced.size >= fileLimit) { partial = true; break; }
    try { files.push({ path, text: decoder.decode(sources.get(path)!) }); }
    catch { partial = true; }
  }
  return { files: [...hookFiles, ...files], partial, trace };
}

export async function readNpmPackage(dependency: LockedPackage, signal?: AbortSignal): Promise<PackageFiles | undefined> {
  const { name, version } = dependency;
  let { integrity } = dependency;
  if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name) ||
      !/^\d+\.\d+\.\d+(?:-[a-z\d.-]+)?(?:\+[a-z\d.-]+)?$/i.test(version) ||
      (integrity !== null && !/^sha512-[a-z\d+/]{86}==$/i.test(integrity))) return undefined;
  const segments = name.split("/");
  const base = segments.map(encodeURIComponent).join("/");
  const archive = encodeURIComponent(`${segments.at(-1)}-${version}.tgz`);
  try {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(10_000);
    const options: RequestInit = { credentials: "omit", redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout };
    if (integrity === null) {
      const meta = await fetch(`https://registry.npmjs.org/${base}/${encodeURIComponent(version)}`, options);
      if (!meta.ok || !meta.body) return undefined;
      const record = JSON.parse(decoder.decode(await readBytes(meta.body, sourceLimit, signal)));
      if (record.name !== name || record.version !== version || typeof record.dist?.integrity !== "string" ||
          !/^sha512-[a-z\d+/]{86}==$/i.test(record.dist.integrity)) return undefined;
      integrity = record.dist.integrity;
    }
    const response = await fetch(`https://registry.npmjs.org/${base}/-/${archive}`, options);
    if (!response.ok || !response.body) {
      void response.body?.cancel().catch(() => {});
      return undefined;
    }
    const bytes = await readBytes(response.body, compressedLimit, signal);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-512", bytes));
    signal?.throwIfAborted();
    if (`sha512-${btoa(String.fromCharCode(...digest))}` !== integrity) return undefined;
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return parseArchive(await readBytes(stream, expandedLimit, signal));
  } catch { return undefined; }
}
