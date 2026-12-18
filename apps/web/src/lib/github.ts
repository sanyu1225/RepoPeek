import { binaryPath, headerLimit } from "../../../../packages/scanner/src/binary";
import type { FileResult } from "@repopeek/scanner";
import { ScanError, type ScanMessage } from "./scan-message";

export const configurationPaths = [
  "package.json",
  ".vscode/tasks.json",
  ".vscode/settings.json",
  ".devcontainer/devcontainer.json",
  ".devcontainer.json",
] as const;

const requestTimeoutMs = 12_000;
const maxResponseBytes = 256 * 1024;
const webFileBytes = 1024 * 1024;
const treeResponseBytes = 4 * webFileBytes;
const treeBatchSize = 4;
const maxSubtrees = 48;
const maxFallbackEntries = 50_000;
const cachedTextBytes = 8 * webFileBytes;
const cachedFiles = 512;

type RepositoryFile = FileResult<ScanMessage>;
export type Host = "github.com" | "gitlab.com" | "bitbucket.org" | "gitee.com";
type Revision = { host: Host; name: string; sha: string };
type Repository = Revision & {
  files: Record<string, RepositoryFile>;
};
type TextFile = Exclude<RepositoryFile, { status: "read" }> |
  { status: "read"; text: string; bytes: number; header?: Uint8Array };
type RepositoryReader = (path: string, maxBytes?: number) => Promise<RepositoryFile>;

const fullSha = /^[a-f0-9]{40}$/i;

type RepositoryRef = { kind: "branch" | "commit"; value: string };

function branchName(encoded: string): string {
  let name: string;
  try {
    name = decodeURIComponent(encoded);
  } catch {
    throw new ScanError({ key: "invalidRepository" });
  }

  // Git ref names are single path values, even when the branch contains slashes.
  if (
    name === "@" || name.endsWith(".") || name.includes("..") || name.includes("@{") ||
    /[\s~^:?*\[\\]/.test(name) ||
    [...name].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) ||
    name.split("/").some((part) => !part || part.startsWith(".") || part.endsWith(".lock"))
  ) {
    throw new ScanError({ key: "invalidRepository" });
  }

  return name;
}

function repositoryTarget(input: string): { host: Host; name: string; ref?: RepositoryRef } {
  const remote = /^https:\/\/(gitlab\.com|bitbucket\.org|gitee\.com)\/([^?#\s]+?)\/?(?:[?#].*)?$/i.exec(input.trim());
  if (remote) {
    const host = remote[1].toLowerCase() as Host;
    const parts = remote[2].replace(/\.git$/i, "").split("/");
    if (parts.length < 2 || (host !== "gitlab.com" && parts.length !== 2) ||
        parts.some(part => !/^[a-z0-9_][a-z0-9_.-]*$/i.test(part))) {
      throw new ScanError({ key: "invalidRepository" });
    }
    return { host, name: parts.join("/") };
  }
  const match = input.trim().match(
    /^((?:https:\/\/)?github\.com\/)?([a-z\d](?:[a-z\d-]{0,37}[a-z\d])?)\/([a-z\d._-]{1,104})(?:\/(tree|commit)\/([^\r\n?#]+?))?\/?([?#][^\r\n]*)?$/i,
  );
  const host = match?.[1];
  const owner = match?.[2];
  const repo = match?.[3].replace(/\.git$/i, "");
  const refPath = match?.[4]?.toLowerCase();
  const value = match?.[5];

  if (!owner || !repo || repo.length > 100 || repo === "." || repo === ".." ||
      (!host && (refPath || match?.[6]))) {
    throw new ScanError({ key: "invalidRepository" });
  }

  const name = `${owner}/${repo}`;
  if (value === undefined) return { host: "github.com", name };
  if (refPath === "tree") return { host: "github.com", name, ref: { kind: "branch", value: branchName(value) } };
  if (!fullSha.test(value)) throw new ScanError({ key: "invalidRepository" });

  return { host: "github.com", name, ref: { kind: "commit", value } };
}

export async function request(url: string, scanSignal?: AbortSignal): Promise<Response> {
  try {
    scanSignal?.throwIfAborted();
    const timeout = AbortSignal.timeout(requestTimeoutMs);
    return await fetch(url, {
      credentials: "omit",
      redirect: "error",
      signal: scanSignal ? AbortSignal.any([scanSignal, timeout]) : timeout,
    });
  } catch (error) {
    scanSignal?.throwIfAborted();
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new ScanError({ key: "timeout" });
    }

    throw new ScanError({ key: "connection" });
  }
}

function sizeLimit(maxBytes: number): ScanMessage {
  return { key: "sizeLimit", values: { kilobytes: maxBytes / 1024 } };
}

export async function readText(response: Response, maxBytes = maxResponseBytes, binary = false) {
  if (Number(response.headers.get("content-length")) > maxBytes) {
    void response.body?.cancel().catch(() => {});
    throw new ScanError(sizeLimit(maxBytes));
  }

  const header = binary ? new Uint8Array(headerLimit) : undefined;
  const reader = response.body?.getReader();

  if (!reader) {
    return { text: "", bytes: 0 };
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytesRead = 0;
  let text = "";

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) {
        if (header) return { text: "", bytes: bytesRead, header: header.slice(0, bytesRead) };
        return { text: text + decoder.decode(), bytes: bytesRead };
      }

      bytesRead += value.byteLength;

      if (bytesRead > maxBytes) {
        throw new ScanError(sizeLimit(maxBytes));
      }

      if (header) {
        const start = bytesRead - value.length;
        if (start < headerLimit) header.set(value.subarray(0, headerLimit - start), start);
      } else text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    if (error instanceof TypeError) {
      throw new ScanError({ key: "invalidEncoding" });
    }
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new ScanError({ key: "timeout" });
    }
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function requestFailure(response: Response): ScanMessage {
  if (
    response.status === 429 ||
    (response.status === 403 &&
      (response.headers.get("x-ratelimit-remaining") === "0" ||
        response.headers.has("retry-after")))
  ) {
    return { key: "rateLimit" };
  }

  return { key: "httpStatus", values: { status: response.status } };
}

function cancelBody(response: Response): void {
  void response.body?.cancel().catch(() => {});
}

export async function resolveCommit(name: string, ref?: RepositoryRef, signal?: AbortSignal): Promise<string> {
  // With no explicit ref, GitHub lists commits on the repository's default branch.
  const endpoint = !ref ? "commits?per_page=1"
    : ref.kind === "branch" ? `branches/${encodeURIComponent(ref.value)}`
    : `commits/${ref.value}`;
  const response = await request(`https://api.github.com/repos/${name}/${endpoint}`, signal);

  if (!response.ok) {
    cancelBody(response);

    switch (response.status) {
      case 404:
        throw new ScanError({ key: ref ? "refNotFound" : "repositoryNotFound" });
      case 409:
        throw new ScanError({ key: "emptyRepository" });
      case 422:
        if (ref) throw new ScanError({ key: "refNotFound" });
        throw new ScanError(requestFailure(response));
      default:
        throw new ScanError(requestFailure(response));
    }
  }

  const { text } = await readText(response);
  let data: unknown;

  try {
    data = JSON.parse(text);
  } catch {
    throw new ScanError({ key: "invalidCommitResponse" });
  }

  if (!ref && Array.isArray(data) && data.length === 0) {
    throw new ScanError({ key: "emptyRepository" });
  }

  let sha: unknown;
  if (ref && data && typeof data === "object") {
    if (ref.kind === "commit" && "sha" in data) sha = data.sha;
    if (ref.kind === "branch" && "name" in data && data.name === ref.value && "commit" in data &&
        data.commit && typeof data.commit === "object" && "sha" in data.commit) sha = data.commit.sha;
  } else if (!ref && Array.isArray(data)) {
    sha = data[0]?.sha;
  }

  if (typeof sha !== "string" || !fullSha.test(sha) ||
      (ref?.kind === "commit" && sha.toLowerCase() !== ref.value.toLowerCase())) {
    throw new ScanError({ key: "invalidCommit" });
  }

  return sha;
}

async function metadata(url: string, signal?: AbortSignal) {
  const response = await request(url, signal);
  if (!response.ok) {
    cancelBody(response);
    throw new ScanError(response.status === 404 ? { key: "repositoryNotFound" } : requestFailure(response));
  }
  const { text } = await readText(response);
  try { return JSON.parse(text); }
  catch { throw new ScanError({ key: "invalidCommitResponse" }); }
}

async function hostedCommit(host: Exclude<Host, "github.com">, name: string, signal?: AbortSignal) {
  let sha: unknown;
  if (host === "bitbucket.org") {
    const base = `https://api.bitbucket.org/2.0/repositories/${name}`;
    const project = await metadata(base + "?fields=mainbranch.name", signal);
    if (typeof project?.mainbranch?.name !== "string") throw new ScanError({ key: "emptyRepository" });
    const branch = branchName(encodeURIComponent(project.mainbranch.name));
    sha = (await metadata(base + "/refs/branches/" + encodeURIComponent(branch) + "?fields=target.hash", signal))?.target?.hash;
  } else {
    const endpoint = host === "gitlab.com"
      ? `https://gitlab.com/api/v4/projects/${encodeURIComponent(name)}/repository/commits?per_page=1`
      : `https://gitee.com/api/v5/repos/${name}/commits?per_page=1`;
    const commits = await metadata(endpoint, signal);
    if (Array.isArray(commits) && !commits.length) throw new ScanError({ key: "emptyRepository" });
    sha = host === "gitlab.com" ? commits?.[0]?.id : commits?.[0]?.sha;
  }
  if (typeof sha !== "string" || !fullSha.test(sha)) throw new ScanError({ key: "invalidCommit" });
  return sha;
}

function fileUrl(host: Host, name: string, sha: string, path: string) {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  switch (host) {
    case "gitlab.com": return `https://gitlab.com/api/v4/projects/${encodeURIComponent(name)}/repository/files/${encodeURIComponent(path)}/raw?ref=${sha}`;
    case "bitbucket.org": return `https://api.bitbucket.org/2.0/repositories/${name}/src/${sha}/${encoded}`;
    case "gitee.com": return `https://gitee.com/api/v5/repos/${name}/raw/${encoded}?ref=${sha}`;
    case "github.com": return `https://raw.githubusercontent.com/${name}/${sha}/${encoded}`;
  }
}

export function evidenceUrl(host: Host, name: string, sha: string, path?: string, line?: number) {
  const view = host === "bitbucket.org" ? "src" : (host === "gitlab.com" ? "-/" : "") + (path ? "blob" : "tree");
  const suffix = path ? "/" + path.split("/").map(encodeURIComponent).join("/") : "";
  const anchor = line ? (host === "bitbucket.org" ? "#lines-" : "#L") + line : "";
  return `https://${host}/${name}/${view}/${sha}${suffix}${anchor}`;
}

async function readFile({ host, name, sha }: Revision, path: string, signal?: AbortSignal, maxBytes?: number): Promise<TextFile> {
  try {
    const response = await request(fileUrl(host, name, sha, path), signal);

    if (!response.ok) {
      cancelBody(response);
      if (response.status === 404) {
        return { status: "missing" };
      }

      return { status: "unavailable", reason: requestFailure(response) };
    }

    const text = await readText(response, maxBytes, binaryPath.test(path));
    signal?.throwIfAborted();
    return { status: "read", ...text };
  } catch (error) {
    signal?.throwIfAborted();
    return {
      status: "unavailable",
      reason: error instanceof ScanError ? error.localized : { key: "unreadableFile" },
    };
  }
}

function fileWithinLimit(file: TextFile, limit: number): RepositoryFile {
  if (file.status === "read") return file.bytes <= limit
    ? { status: "read", text: file.text, ...(file.header && { header: file.header }) }
    : { status: "unavailable", reason: sizeLimit(limit) };
  if (file.status === "unavailable" && file.reason.key === "sizeLimit") {
    return { status: "unavailable", reason: sizeLimit(limit) };
  }
  return file;
}

export function validPath(path: unknown): path is string {
  return typeof path === "string" && !/[\\\u0000-\u001f\u007f\ud800-\udfff]/u.test(path) &&
    path.split("/").every(part => part && part !== "." && part !== "..");
}

export function createBlobCache() {
  const entries = new Map<string, { file: TextFile; weight: number }>();
  let bytes = 0;
  return {
    get(key: string) {
      const entry = entries.get(key);
      if (!entry) return;
      entries.delete(key);
      entries.set(key, entry);
      return entry.file;
    },
    put(key: string, file: TextFile) {
      if (entries.has(key)) return;
      const weight = 2 * key.length + (file.status === "read" ? 2 * file.text.length + (file.header?.length ?? 0) : 0);
      entries.set(key, { file, weight });
      bytes += weight;
      while (entries.size > cachedFiles || bytes > cachedTextBytes) {
        const [old, entry] = entries.entries().next().value!;
        entries.delete(old);
        bytes -= entry.weight;
      }
    },
    clear() { entries.clear(); bytes = 0; },
  };
}

export function createRepositoryReader(revision: Revision, signal?: AbortSignal,
  shared?: { blobs: ReturnType<typeof createBlobCache>; ids: Record<string, string> }): RepositoryReader {
  const pending = new Map<string, Promise<TextFile>>();
  const cache = createBlobCache();

  async function getFile(path: string) {
    const cached = cache.get(path);
    if (cached) return cached;
    const active = pending.get(path);
    if (active) return active;

    // Only the extension opts into reuse across commits. Require the same
    // public GitHub repository, exact path and validated inventory blob ID.
    const id = shared?.ids[path];
    const key = revision.host === "github.com" && id && fullSha.test(id)
      ? JSON.stringify([revision.name, path, id]) : undefined;
    const hit = key && shared?.blobs.get(key);
    if (hit) return hit;

    // Readers with smaller limits can share the same pinned response.
    const fetchFile = readFile(revision, path, signal, webFileBytes).then(file => {
      if (file.status === "unavailable" && file.reason.key !== "sizeLimit") return file;
      if (key && file.status === "read" && !signal?.aborted) shared?.blobs.put(key, file);
      cache.put(path, file);
      return file;
    }).finally(() => pending.delete(path));
    pending.set(path, fetchFile);
    return fetchFile;
  }

  return async (path, maxBytes = maxResponseBytes) => {
    signal?.throwIfAborted();
    if (!validPath(path)) return { status: "unavailable", reason: { key: "webFileUnsupported" } };
    const file = await getFile(path);
    signal?.throwIfAborted();
    return fileWithinLimit(file, maxBytes);
  };
}

export function launchSourceReader(name: string, sha: string, host: Host = "github.com") {
  const revision = { host, name, sha };
  return async (path: string) => fileWithinLimit(await readFile(revision, path), maxResponseBytes);
}

type TreeEntry = { path: string; size?: number; blobSha?: string; treeSha?: string };
type Tree = { entries: TreeEntry[]; truncated: boolean };

async function readTree(name: string, sha: string, recursive: boolean, signal?: AbortSignal): Promise<Tree> {
  const response = await request(`https://api.github.com/repos/${name}/git/trees/${sha}${recursive ? "?recursive=1" : ""}`, signal);
  if (!response.ok) {
    cancelBody(response);
    throw new ScanError(requestFailure(response));
  }

  let data: unknown;
  const { text } = await readText(response, treeResponseBytes);
  try { data = JSON.parse(text); }
  catch { throw new ScanError({ key: "webTreeUnreadable" }); }
  if (!data || typeof data !== "object" || !("tree" in data) || !Array.isArray(data.tree) ||
      !("truncated" in data) || typeof data.truncated !== "boolean") {
    throw new ScanError({ key: "webTreeUnreadable" });
  }

  const entries: TreeEntry[] = data.tree.map(entry => {
    if (!entry || !validPath(entry.path) || (!recursive && entry.path.includes("/"))) {
      throw new ScanError({ key: "webTreeUnreadable" });
    }
    if (entry.type === "blob" && (entry.mode === "100644" || entry.mode === "100755")) {
      if (!Number.isSafeInteger(entry.size) || entry.size < 0) throw new ScanError({ key: "webTreeUnreadable" });
      return { path: entry.path, size: entry.size, blobSha: typeof entry.sha === "string" && fullSha.test(entry.sha) ? entry.sha : undefined };
    }
    if (!recursive && entry.type === "tree") {
      if (entry.mode !== "040000" || typeof entry.sha !== "string" || !fullSha.test(entry.sha)) {
        throw new ScanError({ key: "webTreeUnreadable" });
      }
      return { path: entry.path, treeSha: entry.sha };
    }
    return { path: entry.path };
  });
  return { entries, truncated: data.truncated };
}

async function recoverTree({ name, sha }: Revision, partial: TreeEntry[], signal?: AbortSignal): Promise<Tree> {
  const entries = new Map<string, TreeEntry>();
  const queue = [{ prefix: "", sha }];
  const trees = new Map<string, Promise<Tree>>();
  let truncated = false;
  let firstFailure: unknown;

  function load(hash: string) {
    const existing = trees.get(hash);
    if (existing) return existing;
    const pending = readTree(name, hash, false, signal);
    trees.set(hash, pending);
    return pending;
  }

  let index = 0;
  while (index < queue.length && entries.size < maxFallbackEntries) {
    signal?.throwIfAborted();
    const batch = queue.slice(index, index + treeBatchSize);
    index += batch.length;
    const results = await Promise.allSettled(batch.map(({ sha }) => load(sha)));
    signal?.throwIfAborted();

    let rateLimited = false;
    for (const [offset, result] of results.entries()) {
      if (result.status === "rejected") {
        firstFailure ??= result.reason;
        truncated = true;
        if (result.reason instanceof ScanError && result.reason.localized.key === "rateLimit") rateLimited = true;
        continue;
      }

      const { prefix } = batch[offset];
      truncated ||= result.value.truncated;
      for (const entry of result.value.entries) {
        if (entries.size >= maxFallbackEntries) {
          truncated = true;
          break;
        }
        const path = prefix + entry.path;
        entries.set(path, { ...entry, path });
        if (entry.treeSha) {
          if (queue.length < maxSubtrees) queue.push({ prefix: path + "/", sha: entry.treeSha });
          else truncated = true;
        }
      }
    }
    if (rateLimited) break;
  }

  if (!entries.size && !partial.length && firstFailure) throw firstFailure;
  if (index < queue.length) truncated = true;
  if (truncated) {
    for (const entry of partial) if (!entries.has(entry.path)) entries.set(entry.path, entry);
  }
  return { entries: [...entries.values()], truncated };
}

// Construct pages from the pinned revision. Provider-supplied links are never fetched.
async function hostedTree({ host, name, sha }: Revision, signal?: AbortSignal): Promise<Tree> {
  const pageSize = 100;
  const bitbucketDepth = 8;
  const base = host === "gitlab.com"
    ? `https://gitlab.com/api/v4/projects/${encodeURIComponent(name)}/repository/tree?ref=${sha}&recursive=true&per_page=${pageSize}`
    : host === "bitbucket.org"
    ? `https://api.bitbucket.org/2.0/repositories/${name}/src/${sha}/?max_depth=${bitbucketDepth}&pagelen=${pageSize}`
    : `https://gitee.com/api/v5/repos/${name}/git/trees/${sha}?recursive=1`;
  const entries: TreeEntry[] = [];
  const seen = new Set<string>();
  let truncated = false;
  const invalid = () => new ScanError({ key: "webTreeUnreadable" });

  try {
    for (let page = 1; page <= maxSubtrees; page++) {
      const response = await request(host === "gitee.com" ? base : base + "&page=" + page, signal);
      if (!response.ok) {
        cancelBody(response);
        throw new ScanError(requestFailure(response));
      }
      const { text } = await readText(response, treeResponseBytes);
      const data = JSON.parse(text);
      const rows = host === "gitlab.com" ? data : host === "gitee.com" ? data?.tree : data?.values;
      if (!Array.isArray(rows)) throw invalid();
      for (const row of rows) {
        if (!validPath(row?.path) || seen.has(row.path) || typeof row.type !== "string") throw invalid();
        if (seen.size >= maxFallbackEntries) return { entries, truncated: true };
        seen.add(row.path);
        if (host === "bitbucket.org") {
          if (row.type === "commit_directory" && row.path.split("/").length >= bitbucketDepth) truncated = true;
          if (row.commit && row.commit.hash !== sha) throw invalid();
        }
        const regular = host === "bitbucket.org"
          ? row.type === "commit_file" && (!row.attributes || (Array.isArray(row.attributes) &&
              row.attributes.every((attr: unknown) => attr === "executable")))
          : row.type === "blob" && ["100644", "100755"].includes(String(row.mode));
        // GitLab omits blob sizes. The streaming reader still enforces the byte cap.
        if (regular && row.size != null && (!Number.isSafeInteger(row.size) || row.size < 0)) throw invalid();
        entries.push(regular ? { path: row.path, size: row.size ?? 0 } : { path: row.path });
      }
      if (host === "gitee.com") return { entries, truncated: data.truncated !== false };
      const more = host === "bitbucket.org" ? Boolean(data.next)
        : rows.length >= pageSize || Boolean(response.headers.get("x-next-page"));
      if (!more) return { entries, truncated };
      if (!rows.length) throw invalid();
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (!entries.length) throw error;
  }
  return { entries, truncated: true };
}

// Bound in-flight file payloads on slower connections and large-file trees.
// This controls scheduling only. All supported paths are still inspected.
function remoteBatchSize(files: Map<string, number>): 4 | 6 | 10 {
  const network = (globalThis.navigator as Navigator & {
    connection?: { effectiveType?: string; saveData?: boolean };
  } | undefined)?.connection;
  if (network?.saveData || /^(slow-2g|2g|3g)$/.test(network?.effectiveType ?? "")) return 4;
  if (files.size < 32) return 6;
  let bytes = 0;
  for (const size of files.values()) bytes += Math.min(size, webFileBytes);
  return bytes > files.size * 128 * 1024 ? 4 : 10;
}

export async function readWebSources(
  revision: Revision,
  { signal, read = createRepositoryReader(revision, signal) }: { signal?: AbortSignal; read?: RepositoryReader } = {},
) {
  const { host, name, sha } = revision;
  signal?.throwIfAborted();

  try {
    let tree: Tree | undefined;
    if (host === "github.com") {
      try {
        tree = await readTree(name, sha, true, signal);
      } catch (error) {
        if (!(error instanceof ScanError) || error.localized.key !== "sizeLimit") throw error;
      }
      if (!tree || tree.truncated) tree = await recoverTree(revision, tree?.entries ?? [], signal);
    } else {
      tree = await hostedTree(revision, signal);
    }
    signal?.throwIfAborted();

    const blobIds: Record<string, string> = Object.create(null);
    const regularFiles = new Map<string, number>();
    const otherPaths = new Set<string>();
    for (const entry of tree.entries) {
      if (entry.blobSha) blobIds[entry.path] = entry.blobSha;
      if (entry.size === undefined) otherPaths.add(entry.path);
      else regularFiles.set(entry.path, entry.size);
    }

    const { truncated } = tree;
    // A complete tree establishes absence. A truncated tree cannot.
    const readKnown: RepositoryReader = async (path, limit) => {
      signal?.throwIfAborted();
      if (!validPath(path) || otherPaths.has(path)) return { status: "unavailable", reason: { key: "webFileUnsupported" } };
      if (!truncated && !regularFiles.has(path)) return { status: "missing" };
      return read(path, limit);
    };
    return {
      status: "read" as const,
      blobIds,
      readKnown,
      batchSize: remoteBatchSize(regularFiles),
      paths: [...regularFiles.keys(), ...otherPaths],
      truncated,
      read: async (path: string): Promise<RepositoryFile> => {
        signal?.throwIfAborted();
        const size = regularFiles.get(path);
        if (size === undefined) {
          if (otherPaths.has(path)) return { status: "unavailable", reason: { key: "webFileUnsupported" } };
          if (truncated) return { status: "unavailable", reason: { key: "webTreeTruncated" } };
          return { status: "missing" };
        }
        if (size > webFileBytes) {
          return { status: "unavailable", reason: sizeLimit(webFileBytes) };
        }
        return read(path, webFileBytes);
      },
    };
  } catch (error) {
    signal?.throwIfAborted();
    const reason: ScanMessage = error instanceof ScanError ? error.localized : { key: "webTreeUnreadable" };
    return { status: "unavailable", reason } as const;
  }
}

export async function resolveRepository(input: string, signal?: AbortSignal): Promise<Revision> {
  const { host, name, ref } = repositoryTarget(input);
  const sha = host === "github.com" ? await resolveCommit(name, ref, signal) : await hostedCommit(host, name, signal);
  signal?.throwIfAborted();
  return { host, name, sha };
}

export async function readRepository(
  revision: Revision,
  read: RepositoryReader = launchSourceReader(revision.name, revision.sha, revision.host),
): Promise<Repository> {
  const files = await Promise.all(
    configurationPaths.map(async (path) => [path, await read(path)] as const),
  );

  return { ...revision, files: Object.fromEntries(files) };
}

export async function fetchRepository(input: string) {
  return readRepository(await resolveRepository(input));
}
