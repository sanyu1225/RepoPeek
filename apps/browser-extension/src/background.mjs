import { analyzeLaunch } from "@repopeek/scanner/launch";
import { analyzeWeb } from "@repopeek/scanner/web";
import { analyzeSource } from "@repopeek/scanner/source";
import { analyze, prioritize } from "@repopeek/scanner";
import { createRepositoryReader, resolveRepository, readRepository, readWebSources } from "../../web/src/lib/github";
import { repositoryTarget, scannerUrl } from "../extension/target.mjs";

const active = new Map();
const risk = new Set(["shellPipe", "launchEval", "launchResponseEval", "processCall", "processCrossCall", "taskPipe", "clipboardOverwrite",
  "readmePipe", "readmeEncoded"]);
// Bump when the alert rules change. Entries live only for this worker lifetime.
const rulesVersion = 9;
const cache = new Map();
async function scan(target) {
  const revision = await resolveRepository(target.url);
  const { name, sha } = revision;
  const key = JSON.stringify([rulesVersion, name, sha]);
  if (cache.has(key)) return cache.get(key);
  const read = createRepositoryReader(revision);
  const inventory = readWebSources(revision, { read });
  const [repository, web, source] = await Promise.all([
    readRepository(revision, read),
    inventory.then(analyzeWeb),
    inventory.then(analyzeSource),
  ]);
  const { files } = repository;
  const config = analyze(files);
  const launch = await analyzeLaunch(files["package.json"], read);
  const checks = [...config.checks, ...launch.checks, ...web.checks, ...source.checks];
  const partial = checks.some(item => item.status === "unavailable");
  const candidates = [...config.findings, ...launch.findings, ...web.findings, ...source.findings]
    .filter(item => item.phase === "Source" || risk.has(item.detail.key));
  const ordered = prioritize(candidates).ordered;
  // A documentation example must never hide an actionable warning.
  const finding = ordered.find(item => item.detail.key !== "readmePipe") ?? ordered[0];
  const state = finding?.detail.key === "readmePipe" ? "notice" : finding ? "warning" : partial ? "partial" : "complete";
  const result = { state, sha, partial };
  if (finding) {
    const url = new URL(scannerUrl({ url: `https://github.com/${name}/commit/${sha}` }, chrome.i18n.getUILanguage()));
    const params = new URLSearchParams(url.hash.slice(1));
    params.set("scan", "1");
    params.set("path", finding.path);
    params.set("rule", finding.detail.key);
    params.set("line", String(finding.line ?? ""));
    url.hash = params.toString();
    Object.assign(result, {rule: finding.detail.key, path: finding.path, line: finding.line, report: url.href});
  }
  if (!partial) {
    if (cache.size >= 100) cache.delete(cache.keys().next().value);
    cache.set(key, result);
  }
  return result;
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type === "notice-badge" && sender.frameId === 0 && sender.tab) {
    const tabId = sender.tab.id;
    if (message.visible) chrome.action.setBadgeBackgroundColor({ tabId, color: "#FFCE57" });
    chrome.action.setBadgeText({ tabId, text: message.visible ? "!" : "" });
    return;
  }
  const target = repositoryTarget(sender.url);
  if (message !== "check-repository" || !target || sender.frameId !== 0) return;
  (async () => {
    const { autoScan } = await chrome.storage.local.get({ autoScan: false });
    if (!autoScan) return null;
    if (!active.has(target.url)) {
      active.set(target.url, scan(target).finally(() => active.delete(target.url)));
    }
    return active.get(target.url);
  })().then(respond, error => respond({ state: "failed", reason: error?.localized?.key }));
  return true;
});
