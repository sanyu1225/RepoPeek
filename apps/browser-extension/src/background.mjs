import { analyzeLaunch } from "@repopeek/scanner/launch";
import { fetchRepository, launchSourceReader } from "../../web/src/lib/github";
import { repositoryTarget, scannerUrl } from "../extension/target.mjs";

const active = new Map();
const risk = new Set(["shellPipe", "launchEval", "processCall", "processCrossCall"]);
async function scan(target) {
  const { name, sha, files } = await fetchRepository(target.url);
  const report = await analyzeLaunch(files["package.json"], launchSourceReader(name, sha));
  const finding = report.findings.find(item => risk.has(item.detail.key));
  if (!finding) return null;
  return {
    rule: finding.detail.key, path: finding.path, line: finding.line,
    report: scannerUrl({ url: `https://github.com/${name}/commit/${sha}` }, chrome.i18n.getUILanguage()),
  };
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const target = repositoryTarget(sender.url);
  if (message !== "check-repository" || !target || sender.frameId !== 0) return;
  (async () => {
    const { autoScan } = await chrome.storage.local.get({ autoScan: false });
    if (!autoScan) return null;
    if (!active.has(target.url)) {
      active.set(target.url, scan(target).finally(() => active.delete(target.url)));
    }
    return active.get(target.url);
  })().then(respond, () => respond(null));
  return true;
});
