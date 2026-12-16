import type { ScanReport } from "./index";

// Exact historical indicators in the publishers' IoC sections, not adjacent hosts.
// Store defanged strings so this catalog does not flag itself.
const axios = {
  id: "Google Threat Intelligence · 2026-03-31",
  url: "https://cloud.google.com/blog/topics/threat-intelligence/north-korea-threat-actor-targets-axios-npm-package",
};
const interview = {
  id: "Jamf Threat Labs · 2026-09-03",
  url: "https://www.jamf.com/blog/contagious-interview-trojanized-macos-installers/",
};
const socket = {
  id: "Socket · 2026-04-07",
  url: "https://www.socket.dev/blog/contagious-interview-campaign-spreads-across-5-ecosystems",
};
const indicators = new Map([
  ["apachelicense.vercel[.]app", socket],
  ["ngrok-free.vercel[.]app", socket],
  ["logkit.onrender[.]com", socket],
  ["logkit-tau.vercel[.]app", socket],
  ["66.45.225[.]94", socket],
  ["sfrclak[.]com", axios],
  ["142.11.206[.]73", axios],
  ["162.0.239[.]85", interview],
  ["147.124.202[.]205", interview],
]);

// Inspect literal HTTP(S) and WebSocket hosts only. Never resolve links or expose tokens.
export function indicatorFindings(path: string, text: string): ScanReport["findings"] {
  const result: ScanReport["findings"] = [];
  const seen = new Set<string>();
  const pattern = /\b(?:https?|wss?):\/\/([a-z\d.-]+)(?::\d{1,5})?(?=$|[\s/?#'"`<>])/gi;
  for (const match of text.matchAll(pattern)) {
    const host = match[1].toLowerCase().replace(/\.$/, "").replace(/\.(?=[^.]+$)/, "[.]");
    const advisory = indicators.get(host);
    if (!advisory || seen.has(host)) continue;
    seen.add(host);
    const line = text.slice(0, match.index).split(/\r\n?|\n/).length;
    result.push({ phase: "Source", path, line, advisory, title: { key: "sourceIndicatorTitle" },
      detail: { key: "sourceIndicator", values: { host } } });
    if (seen.size === indicators.size) break;
  }
  return result;
}
