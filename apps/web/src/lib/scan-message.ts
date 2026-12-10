import type en from "@/i18n/en.json";

import type { ScanMessage as ScannerMessage } from "@repopeek/scanner";

export type ScanMessage = ScannerMessage<keyof typeof en.ScanMessage>;

export class ScanError extends Error {
  constructor(readonly localized: ScanMessage) {
    super(localized.key);
    this.name = "ScanError";
  }
}
