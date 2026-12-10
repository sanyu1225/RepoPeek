// Exact versions confirmed in SlowMist's UltraX incident report. See the OSV records for
// the package-wide advisories. This bundled list deliberately makes no claim about other versions.
// https://slowmist.medium.com/threat-intelligence-uncovering-a-web3-interview-scam-bb366694b7f3
export const npmAdvisories = [
  { name: "redux-ace", version: "1.0.3", id: "MAL-2025-31949", url: "https://osv.dev/vulnerability/MAL-2025-31949" },
  { name: "rtk-logger", version: "1.11.5", id: "MAL-2025-42073", url: "https://osv.dev/vulnerability/MAL-2025-42073" },
] as const;
