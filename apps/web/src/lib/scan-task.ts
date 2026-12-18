import type { ScanReport } from "@repopeek/scanner";
import type { LockedPackage } from "@repopeek/scanner/dependencies";
import { createRepositoryReader, readWebSources, resolveRepository, type Host } from "./github";
import { createCheckCache, type CleanPaths } from "./scan-cache";
import type { LocalInput } from "./local";
import { ScanError, type ScanMessage } from "./scan-message";

const cache = createCheckCache();

export const groups = ["config", "launch", "dependencies", "web", "source", "python", "automation", "project"] as const;
export type Group = typeof groups[number] | "archive";
export type Progress = { reused: number; completed: number; files: number; total: number; group: Group };
export type Report = {
  host?: Host; name: string; sha?: string; local?: boolean; reused?: number;
  findings: ScanReport["findings"];
  checkGroups: Partial<Record<Group, ScanReport<ScanMessage>["checks"]>>;
};
export type RemoteInventory = { status: "read"; paths: string[]; truncated: boolean; batchSize: 4 | 6 | 10 };
export type Job = LocalInput | { kind: "remote"; reuse?: CleanPaths; inventory:
  RemoteInventory | { status: "unavailable"; reason: ScanMessage } };
export type Request = { parallelWeb: true } | { path: string; inventory: boolean } | { dependency: LockedPackage };
export type Reply = { progress: Progress } | { result: Pick<Report, "findings" | "checkGroups" | "reused">; clean?: CleanPaths } |
  { error: ScanMessage } | { request: Request };

export async function runScan(input: string | LocalInput, signal: AbortSignal, update: (state: Progress) => void): Promise<Report> {
  const revision = typeof input === "string" ? await resolveRepository(input, signal) : undefined;
  const read = revision && createRepositoryReader(revision, signal);
  const tree = revision && await readWebSources(revision, { read, signal });
  signal.throwIfAborted();
  const ids = revision?.host === "github.com" && tree?.status === "read" ? tree.blobIds : undefined;
  const job: Job = typeof input !== "string" ? input : {
    kind: "remote", reuse: ids && revision ? cache.lookup(revision.name, ids) : undefined,
    inventory: tree?.status === "read"
      ? { status: "read", paths: tree.paths, truncated: tree.truncated, batchSize: tree.batchSize }
      : { status: "unavailable", reason: tree?.reason ?? { key: "webTreeUnreadable" } },
  };
  // The worker never chooses a host. Only the pinned reader and the validated
  // registry adapter handle remote I/O. Local jobs have neither capability.
  let webWorker: Worker | undefined;
  // Keep JS/TS flow analysis in one worker. Only independent web checks run
  // in parallel, sharing the same pinned reader and its pending downloads.
  async function scanWeb() {
    if (job.kind !== "remote" || !tree || tree.status !== "read") return;
    try {
      const helper = new Worker(new URL("./web.worker.ts", import.meta.url));
      webWorker = helper;
      return await new Promise<ScanReport<ScanMessage> | undefined>(resolve => {
        helper.onerror = event => { event.preventDefault(); resolve(undefined); };
        helper.onmessageerror = () => resolve(undefined);
        helper.onmessage = ({data, ports}: MessageEvent<{ path: string } | { result?: ScanReport<ScanMessage> }>) => {
          if (signal.aborted) return;
          if ("path" in data) {
            tree.read(data.path).then(file => ports[0].postMessage(file), () => resolve(undefined));
          } else resolve(data.result);
        };
        helper.postMessage(job.inventory);
      });
    } catch {
      return undefined;
    } finally {
      webWorker?.terminate();
    }
  }
  async function respond(req: Request) {
    if (!read || signal.aborted) throw new Error();
    if ("parallelWeb" in req) return scanWeb();
    if ("dependency" in req) {
      const { readNpmPackage } = await import("./npm");
      return readNpmPackage(req.dependency, signal);
    }
    if (tree?.status === "read") {
      if (req.inventory) return tree.read(req.path);
      if (revision?.host === "github.com") return tree.readKnown(req.path);
    }
    return read(req.path);
  }
  const worker = new Worker(new URL("./scan.worker.ts", import.meta.url));
  try {
    return await new Promise<Report>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      worker.onerror = () => reject(new ScanError({ key: "workerFailed" }));
      worker.onmessage = ({ data, ports }: MessageEvent<Reply>) => {
        if (signal.aborted) return;
        if ("progress" in data) return update(data.progress);
        if ("error" in data) return reject(new ScanError(data.error));
        if ("request" in data) {
          respond(data.request).then(value => ports[0].postMessage(value), reject);
          return;
        }
        if (ids && revision && data.clean) cache.replace(revision.name, ids, data.clean);
        const localName = job.kind === "folder" ? job.files[0].webkitRelativePath.split("/")[0]
          : job.kind === "zip" ? job.files[0].name : "";
        resolve({ ...(revision ?? { name: localName, local: true }), ...data.result });
      };
      worker.postMessage(job);
    });
  } finally { worker.terminate(); webWorker?.terminate(); }
}
