import { binaryPath, headerLimit } from "../../../../packages/scanner/src/binary";
import type { FileResult } from "@repopeek/scanner";
import { validPath } from "./github";
import { ScanError, type ScanMessage } from "./scan-message";

export type LocalInput = { kind: "folder" | "zip"; files: File[] };
type Result = FileResult<ScanMessage>;
type Entry = { path: string; size: number; bytes?: () => Promise<Uint8Array> };
const MiB = 1024 * 1024;
const maxEntries = 10000;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const invalid = () => new ScanError({ key: "localInvalid" });
const limit = () => new ScanError({ key: "localLimit" });

function validate(path: string) {
  if (!validPath(path) || path.length > 1024 || /^[a-z]:/i.test(path)) throw invalid();
}

const table = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});

function checksum(bytes: Uint8Array) {
  let crc = -1;
  for (const byte of bytes) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8);
  return ~crc >>> 0;
}

async function inflate(input: Uint8Array<ArrayBuffer>, size: number) {
  const reader = new Blob([input]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const output = new Uint8Array(size);
  let offset = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (offset + chunk.value.length > size) throw invalid();
      output.set(chunk.value, offset);
      offset += chunk.value.length;
    }
    if (offset !== size) throw invalid();
    return output;
  } finally { void reader.cancel().catch(() => {}); }
}

// ZIP32 only. Index the central directory without extracting to disk. Each selected
// member must agree with its local header, declared expansion size and CRC.
async function zipEntries(file: File): Promise<Entry[]> {
  if (file.size > 32 * MiB) throw limit();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const u16 = (i: number) => view.getUint16(i, true);
  const u32 = (i: number) => view.getUint32(i, true);
  let end = bytes.length - 22;
  const min = Math.max(0, end - 65535);
  while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
  if (end < min || u32(end + 4) !== 0 || u16(end + 8) !== u16(end + 10)) throw invalid();
  const count = u16(end + 10);
  let pos = u32(end + 16);
  const directory = pos;
  if (pos + u32(end + 12) !== end) throw invalid();
  if (count > maxEntries) throw limit();
  const entries: Entry[] = [];
  const spans: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || u32(pos) !== 0x02014b50 || u16(pos + 34)) throw invalid();
    const flags = u16(pos + 8), method = u16(pos + 10), crc = u32(pos + 16);
    const packed = u32(pos + 20), size = u32(pos + 24), length = u16(pos + 28);
    const start = u32(pos + 42), mode = u32(pos + 38) >>> 28;
    if (length > 4096 || start + 30 > directory || u32(start) !== 0x04034b50 ||
        u16(start + 6) !== flags || u16(start + 8) !== method || u16(start + 26) !== length) throw invalid();
    const path = decoder.decode(bytes.subarray(pos + 46, pos + 46 + length));
    const data = start + 30 + length + u16(start + 28);
    if (data + packed > directory || decoder.decode(bytes.subarray(start + 30, start + 30 + length)) !== path) throw invalid();
    spans.push([start, data + packed]);
    pos += 46 + length + u16(pos + 30) + u16(pos + 32);
    validate(path.replace(/\/$/, ""));
    if (path.endsWith("/")) continue;
    if ((flags & ~0x80e) || (mode && mode !== 8) || (method !== 0 && method !== 8)) {
      entries.push({ path, size });
      continue;
    }
    entries.push({ path, size, bytes: async () => {
      const input = bytes.subarray(data, data + packed);
      const output = method === 8 ? await inflate(input, size) : input;
      if (output.length !== size || checksum(output) !== crc) throw invalid();
      return output;
    } });
  }
  if (pos !== end) throw invalid();
  spans.sort((a, b) => a[0] - b[0]);
  if (spans.some(([start], i) => i && start < spans[i - 1][1])) throw invalid();
  return entries;
}

export async function localSources(input: LocalInput) {
  if (!input.files.length || input.files.length > maxEntries) throw limit();
  let entries: Entry[];
  try {
    entries = input.kind === "zip" ? await zipEntries(input.files[0]) : input.files.map(file => ({
      path: file.webkitRelativePath, size: file.size, bytes: async () => new Uint8Array(await file.arrayBuffer()),
    }));
  } catch (e) { throw e instanceof ScanError ? e : invalid(); }
  if (!entries.length) throw invalid();
  const root = entries[0].path.split("/")[0] + "/";
  const strip = (input.kind === "folder" || !root.startsWith("."))
    && entries.every(entry => entry.path.startsWith(root));
  const index = new Map<string, Entry>();
  let total = 0;
  for (const entry of entries) {
    validate(entry.path);
    const path = strip ? entry.path.slice(root.length) : entry.path;
    if (index.has(path)) throw invalid();
    index.set(path, entry);
    total += entry.size;
    if (total > 128 * MiB) throw limit();
  }
  // Reject a path that would have to represent both a file and a directory.
  for (const path of index.keys()) {
    for (let at = path.indexOf("/"); at !== -1; at = path.indexOf("/", at + 1)) {
      if (index.has(path.slice(0, at))) throw invalid();
    }
  }
  const read = async (path: string, maxBytes = MiB): Promise<Result> => {
    const entry = index.get(path);
    if (!entry) return { status: "missing" };
    if (!entry.bytes) return { status: "unavailable", reason: { key: "localUnsupported" } };
    if (entry.size > maxBytes) return { status: "unavailable", reason: { key: "sizeLimit", values: { kilobytes: maxBytes / 1024 } } };
    try {
      const bytes = await entry.bytes();
      if (binaryPath.test(path)) return { status: "read", text: "", header: bytes.slice(0, headerLimit) };
      try { return { status: "read", text: decoder.decode(bytes).replace(/^\uFEFF/, "") }; }
      catch { return { status: "unavailable", reason: { key: "invalidEncoding" } }; }
    } catch { return { status: "unavailable", reason: { key: "unreadableFile" } }; }
  };
  const unsupported = [...index].filter(([, entry]) => !entry.bytes).map(([path]) => path);
  return { unsupported, status: "read" as const, paths: [...index.keys()], truncated: false, read };
}
