import { readText, request, resolveCommit, validPath } from "./github";
import { ScanError, type ScanMessage } from "./scan-message";

const api = "https://api.github.com";
const maxBytes = 1024 * 1024;
const sampleSize = 30;
const maxChangedFiles = 300;
const fullSha = /^[a-f0-9]{40}$/i;

function repository(value: unknown): value is string {
  return typeof value === "string" &&
    /^[a-z\d][a-z\d-]{0,38}\/(?!\.\.?$)[a-z\d._-]{1,100}$/i.test(value);
}

function created(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value) ||
      !Number.isFinite(Date.parse(value))) throw new Error();
  return value.slice(0, 10);
}

async function metadata(endpoint: string, signal: AbortSignal): Promise<unknown> {
  const response = await request(api + endpoint, signal);
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    if (response.status === 429 || response.headers.get("x-ratelimit-remaining") === "0") {
      throw new ScanError({ key: "rateLimit" });
    }
    throw new ScanError({ key: "httpStatus", values: { status: response.status } });
  }
  return JSON.parse((await readText(response, maxBytes)).text);
}

// The metadata endpoints are independent. Preserve useful context when one fails.
type Result<T> = { data: T } | { error: ScanMessage | null };

async function check<T>(signal: AbortSignal, load: () => Promise<T>): Promise<Result<T>> {
  try {
    const data = await load();
    signal.throwIfAborted();
    return { data };
  } catch (error) {
    signal.throwIfAborted();
    return { error: error instanceof ScanError ? error.localized : null };
  }
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || !value || Array.isArray(value)) throw new Error();
  return value as Record<string, unknown>;
}

async function sample(name: string, sha: string, signal: AbortSignal) {
  const list = await metadata(`/repos/${name}/commits?sha=${sha}&per_page=${sampleSize}`, signal);
  if (!Array.isArray(list) || list[0]?.sha !== sha || list.length > sampleSize) throw new Error();
  const authors = new Set<number>();
  let unlinked = 0;
  for (const item of list) {
    if (typeof item?.sha !== "string" || !fullSha.test(item.sha)) throw new Error();
    if (Number.isSafeInteger(item.author?.id)) authors.add(item.author.id);
    else unlinked++;
  }
  return { count: list.length, limited: list.length === sampleSize, authors: authors.size, unlinked };
}

const statuses = ["added", "removed", "modified", "renamed", "copied", "changed", "unchanged"] as const;
type Change = { path: string; status: typeof statuses[number] };

async function compare(name: string, sha: string, parent: string, signal: AbortSignal) {
  // Resolve the current upstream default once. Never follow API-provided links.
  const base = await resolveCommit(parent, undefined, signal);
  const result = record(await metadata(`/repos/${name}/compare/${base}...${sha}?per_page=1`, signal));
  if (!Array.isArray(result.files) || result.files.length > maxChangedFiles ||
      record(result.base_commit).sha !== base) throw new Error();
  const files: Change[] = result.files.map(item => {
    if (!validPath(item?.filename) || !statuses.includes(item.status)) throw new Error();
    return { path: item.filename, status: item.status };
  });
  return { base, files, limited: files.length === maxChangedFiles };
}

export async function readHistory(name: string, sha: string, signal: AbortSignal) {
  if (!repository(name) || !fullSha.test(sha)) throw new Error("Invalid revision");
  const [owner, commits, repo] = await Promise.all([
    check(signal, async () => created(record(await metadata(`/users/${name.split("/")[0]}`, signal)).created_at)),
    check(signal, () => sample(name, sha, signal)),
    check(signal, async () => {
      const info = record(await metadata(`/repos/${name}`, signal));
      const date = created(info.created_at);
      if (info.fork === false) return { date, parent: null };
      if (info.fork !== true) throw new Error();
      const parent = record(info.parent).full_name;
      if (!repository(parent)) throw new Error();
      return { date, parent, comparison: await check(signal, () => compare(name, sha, parent, signal)) };
    }),
  ]);
  return { owner, commits, repo };
}

export type HistoryReport = Awaited<ReturnType<typeof readHistory>>;
