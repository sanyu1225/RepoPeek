import type { FileResult, ScanReport } from "@repopeek/scanner";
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
export type Job = LocalInput | { kind: "remote"; reuse?: CleanPaths; inventory:
  { status: "read"; paths: string[]; truncated: boolean } | { status: "unavailable"; reason: ScanMessage } };
export type Request = { path: string; inventory: boolean } | { dependency: LockedPackage };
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
      ? { status: "read", paths: tree.paths, truncated: tree.truncated }
      : { status: "unavailable", reason: tree?.reason ?? { key: "webTreeUnreadable" } },
  };
  // The worker never chooses a host. Only the pinned reader and the validated
  // registry adapter handle remote I/O. Local jobs have neither capability.
  async function respond(req: Request) {
    if (!read || signal.aborted) throw new Error();
    if ("dependency" in req) {
      const { readNpmPackage } = await import("./npm");
      return readNpmPackage(req.dependency, signal);
    }
    const file: FileResult<ScanMessage> = req.inventory && tree?.status === "read"
      ? await tree.read(req.path) : await read(req.path);
    return file;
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
  } finally { worker.terminate(); }
}
