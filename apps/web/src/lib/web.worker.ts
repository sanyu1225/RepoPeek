import { analyzeWeb } from "@repopeek/scanner/web";
import type { FileResult } from "@repopeek/scanner";
import type { ScanMessage } from "./scan-message";
import type { RemoteInventory } from "./scan-task";

function read(path: string) {
  return new Promise<FileResult<ScanMessage>>(resolve => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = event => { port1.close(); resolve(event.data); };
    self.postMessage({ path }, { transfer: [port2] });
  });
}

self.onmessage = ({ data }: MessageEvent<RemoteInventory>) => {
  analyzeWeb<ScanMessage>({ ...data, read }).then(
    result => self.postMessage({ result }),
    () => self.postMessage({}), // Ask the primary worker to retry serially.
  );
};
