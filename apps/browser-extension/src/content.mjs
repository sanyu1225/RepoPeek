import { repositoryTarget } from "../extension/target.mjs";

const zh = /^zh/i.test(chrome.i18n.getUILanguage());
const labels = {
  sourceIndicator: zh ? "出現資安事件報告列出的主機" : "Host named in a published incident report",
  sourceFlow: zh ? "網路請求含有敏感資料" : "Sensitive data in a request",
  sourceDecode: zh ? "動態執行的程式碼包含解碼資料" : "Decoded input in dynamic code",
  sourceSensitive: zh ? "存取敏感檔案" : "Sensitive file access",
  sourceEnvironment: zh ? "存取敏感環境變數" : "Sensitive environment access",
  sourceEscapes: zh ? "字串有大量跳脫序列，可能經過混淆" : "Many escape sequences may indicate obfuscation",
  sourceNames: zh ? "識別字可能經過混淆" : "Possibly obfuscated identifiers",
  sourceNetwork: zh ? "同一檔案有敏感資料存取與網路請求" : "Sensitive access and networking in one file",
  sourceExecution: zh ? "同一檔案有編碼與執行呼叫" : "Encoding and execution calls in one file",
  readmePipe: zh ? "README 範例直接執行下載內容" : "README suggests executing a download",
  readmeEncoded: zh ? "README 範例含編碼的 PowerShell 指令" : "README suggests an encoded PowerShell command",
  taskPipe: zh ? "開啟資料夾時會將下載內容傳給 Shell" : "Folder-open task pipes a download into a shell",
  shellPipe: zh ? "下載工具的輸出被傳給 Shell" : "Download output is piped into a shell",
  launchEval: zh ? "網路請求與動態程式碼執行出現在同一個檔案" : "Network access and dynamic code evaluation in one file",
  launchResponseEval: zh ? "網路回應被傳入動態程式碼執行" : "Network response passed to dynamic code execution",
  processCall: zh ? "網路請求與子程序呼叫出現在同一個檔案" : "Network access and a subprocess call in one file",
  processCrossCall: zh ? "同一啟動流程包含網路請求與子程序呼叫" : "Network access and a subprocess call in the same launch trace",
  clipboardOverwrite: zh ? "複製時覆寫剪貼簿文字" : "Clipboard text overwrite on copy",
};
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
  panel.style.cssText = "position:fixed;bottom:16px;right:16px;max-width:min(370px,85vw);z-index:2147483647;background:#16231f;color:#fff;border:2px solid #f4bc68;border-radius:10px;padding:16px;font:15px/1.5 system-ui;box-shadow:0 4px 20px #0005;overflow-wrap:anywhere";
  const title = document.createElement("strong");
  title.textContent = zh ? "RepoPeek 發現可疑行為" : "RepoPeek found suspicious behavior";
  const details = document.createElement("p");
  details.textContent = (labels[result.rule] ?? (zh ? "請檢查原始碼" : "Review the source")) + " · " + result.path + (result.line ? ":" + result.line : "");
  const link = document.createElement("a");
  link.href = result.report;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.style.color = "#90ecc3";
  link.textContent = zh ? "查看此 commit 的掃描頁" : "Review this commit in RepoPeek";
  const close = document.createElement("button");
  close.style.marginInlineStart = "12px";
  close.textContent = zh ? "關閉" : "Dismiss";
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
