import type { FileResult } from "@repopeek/scanner";
import { ScanError, type ScanMessage } from "./scan-message";

const configurationPaths = [
  "package.json",
  ".vscode/tasks.json",
  ".vscode/settings.json",
  ".devcontainer/devcontainer.json",
  ".devcontainer.json",
] as const;

const requestTimeoutMs = 12_000;
const maxResponseBytes = 256 * 1024;

type RepositoryFile = FileResult<ScanMessage>;
export type Host = "github.com" | "gitlab.com" | "bitbucket.org" | "gitee.com";
type Repository = {
  host: Host;
  name: string;
  sha: string;
  files: Record<string, RepositoryFile>;
};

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

async function request(url: string, scanSignal?: AbortSignal): Promise<Response> {
  try {
    const timeout = AbortSignal.timeout(requestTimeoutMs);
    return await fetch(url, {
      credentials: "omit",
      redirect: "error",
      signal: scanSignal ? AbortSignal.any([scanSignal, timeout]) : timeout,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new ScanError({ key: "timeout" });
    }

    throw new ScanError({ key: "connection" });
  }
}

async function readText(response: Response, maxBytes = maxResponseBytes): Promise<string> {
  const limitError = { key: "sizeLimit", values: { kilobytes: maxBytes / 1024 } } as const;
  if (Number(response.headers.get("content-length")) > maxBytes) {
    void response.body?.cancel().catch(() => {});
    throw new ScanError(limitError);
  }

  const reader = response.body?.getReader();

  if (!reader) {
    return "";
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytesRead = 0;
  let text = "";

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) {
        return text + decoder.decode();
      }

      bytesRead += value.byteLength;

      if (bytesRead > maxBytes) {
        throw new ScanError(limitError);
      }

      text += decoder.decode(value, { stream: true });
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

async function resolveCommit(name: string, ref?: RepositoryRef): Promise<string> {
  // With no explicit ref, GitHub lists commits on the repository's default branch.
  const endpoint = !ref ? "commits?per_page=1"
    : ref.kind === "branch" ? `branches/${encodeURIComponent(ref.value)}`
    : `commits/${ref.value}`;
  const response = await request(`https://api.github.com/repos/${name}/${endpoint}`);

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

  const text = await readText(response);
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

async function metadata(url: string) {
  const response = await request(url);
  if (!response.ok) {
    cancelBody(response);
    throw new ScanError(response.status === 404 ? { key: "repositoryNotFound" } : requestFailure(response));
  }
  const text = await readText(response);
  try { return JSON.parse(text); }
  catch { throw new ScanError({ key: "invalidCommitResponse" }); }
}

async function hostedCommit(host: Exclude<Host, "github.com">, name: string) {
  let sha: unknown;
  if (host === "bitbucket.org") {
    const base = `https://api.bitbucket.org/2.0/repositories/${name}`;
    const project = await metadata(base + "?fields=mainbranch.name");
    if (typeof project?.mainbranch?.name !== "string") throw new ScanError({ key: "emptyRepository" });
    const branch = branchName(encodeURIComponent(project.mainbranch.name));
    sha = (await metadata(base + "/refs/branches/" + encodeURIComponent(branch) + "?fields=target.hash"))?.target?.hash;
  } else {
    const endpoint = host === "gitlab.com"
      ? `https://gitlab.com/api/v4/projects/${encodeURIComponent(name)}/repository/commits?per_page=1`
      : `https://gitee.com/api/v5/repos/${name}/commits?per_page=1`;
    const commits = await metadata(endpoint);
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

async function readConfiguration(host: Host, name: string, sha: string, path: string, signal?: AbortSignal, maxBytes?: number): Promise<RepositoryFile> {
  try {
    const response = await request(fileUrl(host, name, sha, path), signal);

    if (!response.ok) {
      cancelBody(response);
      if (response.status === 404) {
        return { status: "missing" };
      }

      return { status: "unavailable", reason: requestFailure(response) };
    }

    return { status: "read", text: await readText(response, maxBytes) };
  } catch (error) {
    return {
      status: "unavailable",
      reason: error instanceof ScanError ? error.localized : { key: "unreadableFile" },
    };
  }
}

export function launchSourceReader(name: string, sha: string, host: Host = "github.com") {
  const signal = AbortSignal.timeout(requestTimeoutMs);
  return (path: string) => readConfiguration(host, name, sha, path, signal);
}

const webFileBytes = 1024 * 1024;

export async function readWebSources({ host, name, sha }: Pick<Repository, "host" | "name" | "sha">) {
  if (host !== "github.com") return { status: "unavailable", reason: { key: "webHostUnsupported" } } as const;

  try {
    const response = await request(`https://api.github.com/repos/${name}/git/trees/${sha}?recursive=1`);
    if (!response.ok) {
      cancelBody(response);
      throw new ScanError(requestFailure(response));
    }
    const data: unknown = JSON.parse(await readText(response, 4 * webFileBytes));
    if (!data || typeof data !== "object" || !("tree" in data) || !Array.isArray(data.tree) ||
        !("truncated" in data) || typeof data.truncated !== "boolean") {
      throw new ScanError({ key: "webTreeUnreadable" });
    }

    const regularFiles = new Map<string, number>();
    const otherPaths = new Set<string>();
    for (const entry of data.tree) {
      if (!entry || typeof entry.path !== "string" ||
          /[\\\u0000-\u001f\u007f\ud800-\udfff]/u.test(entry.path) ||
          entry.path.split("/").some((part: string) => !part || part === "." || part === "..")) {
        throw new ScanError({ key: "webTreeUnreadable" });
      }
      if (entry.type === "blob" && (entry.mode === "100644" || entry.mode === "100755")) {
        if (!Number.isSafeInteger(entry.size) || entry.size < 0) throw new ScanError({ key: "webTreeUnreadable" });
        regularFiles.set(entry.path, entry.size);
      } else {
        otherPaths.add(entry.path);
      }
    }

    const { truncated } = data;
    const signal = AbortSignal.timeout(requestTimeoutMs);
    return {
      status: "read" as const,
      paths: [...regularFiles.keys(), ...otherPaths],
      truncated,
      read: (path: string): Promise<RepositoryFile> => {
        const size = regularFiles.get(path);
        if (size === undefined) {
          if (otherPaths.has(path)) return Promise.resolve({ status: "unavailable", reason: { key: "webFileUnsupported" } });
          if (truncated) return Promise.resolve({ status: "unavailable", reason: { key: "webTreeTruncated" } });
          return Promise.resolve({ status: "missing" });
        }
        if (size > webFileBytes) {
          return Promise.resolve({ status: "unavailable", reason: { key: "sizeLimit", values: { kilobytes: webFileBytes / 1024 } } });
        }
        return readConfiguration(host, name, sha, path, signal, webFileBytes);
      },
    };
  } catch (error) {
    const reason: ScanMessage = error instanceof ScanError ? error.localized : { key: "webTreeUnreadable" };
    return { status: "unavailable", reason } as const;
  }
}

export async function resolveRepository(input: string) {
  const { host, name, ref } = repositoryTarget(input);
  const sha = host === "github.com" ? await resolveCommit(name, ref) : await hostedCommit(host, name);
  return { host, name, sha };
}

export async function readRepository({ host, name, sha }: Awaited<ReturnType<typeof resolveRepository>>): Promise<Repository> {
  const files = await Promise.all(
    configurationPaths.map(async (path) => [path, await readConfiguration(host, name, sha, path)] as const),
  );

  return { host, name, sha, files: Object.fromEntries(files) };
}

export async function fetchRepository(input: string) {
  return readRepository(await resolveRepository(input));
}
