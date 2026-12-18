import { analyzeLaunch } from "@repopeek/scanner/launch";
import { analyzeWeb } from "@repopeek/scanner/web";
import { analyzeSource } from "@repopeek/scanner/source";
import { analyze, prioritize, findingPriority } from "@repopeek/scanner";
import { createBlobCache, createRepositoryReader, resolveRepository, readRepository, readWebSources } from "../../web/src/lib/github";
import { repositoryTarget, scannerUrl } from "../extension/target.mjs";

const active = new Map();
const risk = new Set(["shellPipe", "launchEval", "launchResponseEval", "processCall", "processCrossCall", "taskPipe", "clipboardOverwrite",
  "readmePipe", "readmeEncoded"]);
// Bump when the alert rules change. Entries live only for this worker lifetime.
const rulesVersion = 10;
const cache = new Map();
const blobs = createBlobCache();

function summarize({ name, sha }, reports) {
  const partial = reports.some(report => report.checks.some(check => check.status === "unavailable"));
  const candidates = reports.flatMap(report => report.findings)
    .filter(item => item.phase === "Source" || risk.has(item.detail.key));
  const ordered = prioritize(candidates).ordered;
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
  return result;
}

async function scan(target, signal, publish) {
  const revision = await resolveRepository(target.url, signal);
  const { name, sha } = revision;
  const key = JSON.stringify([rulesVersion, name, sha]);
  if (cache.has(key)) return cache.get(key);
  const shared = { blobs, ids: Object.create(null) };
  const read = createRepositoryReader(revision, signal, shared);
  let early;
  function preview(report) {
    if (!early && report.findings.some(f => findingPriority(f) === "high" && risk.has(f.detail.key))) {
      early = { ...summarize(revision, [report]), pending: true };
      publish(early);
    }
  }

  // Check folder-open tasks even if the recursive tree takes several API calls.
  const tasks = ".vscode/tasks.json";
  const inventory = readWebSources(revision, { read, signal }).then(tree => {
    signal.throwIfAborted();
    if (tree.status !== "read") return tree;
    shared.ids = tree.blobIds;
    const scanning = { state: "scanning", sha, deep: true };
    if (!early) publish(scanning);
    const checked = new Set();
    let lastUpdate = Date.now();
    return {
      ...tree,
      async read(path) {
        const file = await tree.read(path);
        if (file.status === "read") checked.add(path);
        if (Date.now() - lastUpdate >= 1000) {
          lastUpdate = Date.now();
          publish({ ...(early ?? scanning), filesRead: checked.size });
        }
        return file;
      },
    };
  });
  const taskFile = read(tasks).then(file => {
    preview(analyze({ [tasks]: file }));
    return file;
  });
  // Never let a slow task probe block source analysis, or an unrelated
  // configuration file delay the launch trace.
  const startup = inventory.then(async tree => {
    const known = tree.status === "read" ? tree.readKnown : read;
    const manifest = known("package.json");
    const config = readRepository(revision, path => {
      if (path === tasks) return taskFile;
      return path === "package.json" ? manifest : known(path);
    }).then(({ files }) => analyze(files));
    const launch = manifest.then(file => analyzeLaunch(file, known)).then(report => {
      preview(report);
      return report;
    });
    return Promise.all([config, launch]);
  });
  const [[config, launch], web, source] = await Promise.all([
    startup,
    inventory.then(tree => analyzeWeb(tree)),
    inventory.then(tree => analyzeSource(tree)),
    taskFile, // Observe cancellation even when inventory fails first.
  ]);
  signal.throwIfAborted();
  const result = summarize(revision, [config, launch, web, source]);
  if (!result.partial) {
    if (cache.size >= 100) cache.delete(cache.keys().next().value);
    cache.set(key, result);
  }
  return result;
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === "notice-badge" && sender.frameId === 0 && sender.tab) {
    const tabId = sender.tab.id;
    if (message.visible) chrome.action.setBadgeBackgroundColor({ tabId, color: "#FFCE57" });
    chrome.action.setBadgeText({ tabId, text: message.visible ? "!" : "" });
    return;
  }
});

// One port per document, one shared scan per target. Only the last departure
// cancels the work. Joining tabs receive the current preliminary result too.
chrome.runtime.onConnect.addListener(port => {
  const sender = port.sender;
  const target = repositoryTarget(sender?.url);
  if (port.name !== "check-repository" || sender?.frameId !== 0 || !target) return port.disconnect();
  const key = target.url;
  let closed = false;
  let job;
  port.onDisconnect.addListener(() => {
    closed = true;
    if (job?.ports.delete(port) && !job.ports.size && active.get(key) === job) {
      active.delete(key);
      job.controller.abort();
    }
  });
  chrome.storage.local.get({ autoScan: false }).then(({ autoScan }) => {
    if (closed) return;
    if (!autoScan) return port.postMessage({ state: "off" });
    job = active.get(key);
    if (job) {
      job.ports.add(port);
      if (job.last) port.postMessage(job.last);
      return;
    }
    job = { ports: new Set([port]), controller: new AbortController() };
    active.set(key, job);
    const publish = message => {
      job.last = message;
      for (const client of job.ports) {
        try { client.postMessage(message); } catch { /* disconnect in flight */ }
      }
    };
    scan(target, job.controller.signal, publish).then(publish, error => {
      if (!job.controller.signal.aborted) publish({ state: "failed", reason: error?.localized?.key });
    }).finally(() => {
      if (active.get(key) === job) active.delete(key);
    });
  }).catch(() => { if (!closed) port.disconnect(); });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.autoScan && !changes.autoScan.newValue) {
    blobs.clear();
    cache.clear();
    for (const job of active.values()) job.controller.abort();
    active.clear();
  }
});
