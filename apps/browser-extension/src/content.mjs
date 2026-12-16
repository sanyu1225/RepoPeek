import { repositoryTarget } from "../extension/target.mjs";

const message = key => chrome.i18n.getMessage(key);
let current;
let banner;
let generation = 0;
let enabled = false;
let status = { state: "off" };
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message === "scan-status") respond({ ...status, url: current });
});

async function refresh() {
  const url = enabled && repositoryTarget(location.href)?.url;
  if (url === current) return;
  current = url;
  const revision = ++generation;
  banner?.remove();
  status = { state: url ? "scanning" : "off" };
  if (!url) return;
  const result = await chrome.runtime.sendMessage("check-repository").catch(() => null);
  if (revision !== generation || repositoryTarget(location.href)?.url !== url) return;
  status = result ?? { state: "failed" };
  if (status.state !== "warning") return;
  banner = document.createElement("aside");
  const root = banner.attachShadow({ mode: "closed" });
  const panel = document.createElement("section");
  panel.setAttribute("role", "alert");
  panel.lang = message("languageTag");
  panel.style.cssText = "position:fixed;bottom:16px;right:16px;max-width:min(370px,85vw);z-index:2147483647;background:#16231f;color:#fff;border:2px solid #f4bc68;border-radius:10px;padding:16px;font:15px/1.5 system-ui;box-shadow:0 4px 20px #0005;overflow-wrap:anywhere";
  const title = document.createElement("strong");
  title.textContent = message("warningTitle");
  const details = document.createElement("p");
  details.textContent = (message("rule_" + result.rule) || message("reviewSource")) + " · " + result.path + (result.line ? ":" + result.line : "");
  const link = document.createElement("a");
  link.href = result.report;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.style.color = "#90ecc3";
  link.textContent = message("reviewCommit");
  const close = document.createElement("button");
  close.style.marginInlineStart = "12px";
  close.textContent = message("dismiss");
  close.onclick = () => banner.remove();
  panel.append(title, details, link, close);
  root.append(panel);
  document.body.append(banner);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.autoScan) {
    enabled = changes.autoScan.newValue === true;
    refresh();
  }
});
chrome.storage.local.get({ autoScan: false }).then(state => { enabled = state.autoScan; refresh(); });
window.navigation?.addEventListener("currententrychange", refresh);
document.addEventListener("turbo:load", refresh);
