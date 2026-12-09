import type en from "@/i18n/en.json";

export type ScanMessage = {
  key: keyof typeof en.ScanMessage;
  values?: Record<string, string | number>;
};

export class ScanError extends Error {
  constructor(readonly localized: ScanMessage) {
    super(localized.key);
    this.name = "ScanError";
  }
}
