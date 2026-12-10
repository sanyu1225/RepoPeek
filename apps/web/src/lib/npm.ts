import { shellCommands } from "@repopeek/scanner/launch";
import type { LockedPackage, PackageFiles } from "@repopeek/scanner/dependencies";

const compressedLimit = 1_500_000;
const expandedLimit = 6_000_000;
const sourceLimit = 256 * 1024;
const fileLimit = 16;
const decoder = new TextDecoder("utf-8", { fatal: true });

async function readBytes(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) {
        void reader.cancel().catch(() => {});
        throw new Error("Archive exceeds the read limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const joined = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.length; }
  return joined;
}

function parseArchive(bytes: Uint8Array): PackageFiles {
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
    const isSource = /\.(?:[cm]?[jt]s|[jt]sx)$/.test(pathname);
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
  const priority = new Set<string>();
  try {
    const scripts = JSON.parse(decoder.decode(manifest)).scripts ?? {};
    for (const hook of ["preinstall", "install", "postinstall"]) {
      if (!Object.hasOwn(scripts, hook)) continue;
      const { commands, partial: limited } = shellCommands(scripts[hook]);
      if (limited || !commands.length) partial = true;
      for (const command of commands) {
        const match = /^node\s+(?:"([^"]+)"|'([^']+)'|([\w./-]+))(?:\s+[\w./-]+)*$/.exec(command);
        const path = (match?.[1] ?? match?.[2] ?? match?.[3])?.replace(/^\.\//, "");
        if (path && sources.has(path)) priority.add(path);
        else partial = true;
      }
    }
  } catch { partial = true; }
  for (const path of new Set([...priority, ...sources.keys()])) {
    if (files.length >= fileLimit) { partial = true; break; }
    try { files.push({ path, text: decoder.decode(sources.get(path)!) }); }
    catch { partial = true; }
  }
  return { files, partial };
}

export async function readNpmPackage(dependency: LockedPackage): Promise<PackageFiles | undefined> {
  const { name, version, integrity } = dependency;
  if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name) ||
      !/^\d+\.\d+\.\d+(?:-[a-z\d.-]+)?(?:\+[a-z\d.-]+)?$/i.test(version) ||
      !/^sha512-[a-z\d+/]{86}==$/i.test(integrity)) return undefined;
  const segments = name.split("/");
  const base = segments.map(encodeURIComponent).join("/");
  const archive = encodeURIComponent(`${segments.at(-1)}-${version}.tgz`);
  try {
    const response = await fetch(`https://registry.npmjs.org/${base}/-/${archive}`, {
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok || !response.body) {
      void response.body?.cancel().catch(() => {});
      return undefined;
    }
    const bytes = await readBytes(response.body, compressedLimit);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-512", bytes));
    if (`sha512-${btoa(String.fromCharCode(...digest))}` !== integrity) return undefined;
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return parseArchive(await readBytes(stream, expandedLimit));
  } catch { return undefined; }
}
