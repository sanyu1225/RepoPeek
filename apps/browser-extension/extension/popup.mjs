import { repositoryTarget, scannerUrl } from "./target.mjs";

const language = chrome.i18n.getUILanguage();
const chinese = /^zh(?:-|$)/i.test(language);
const copy = chinese
  ? {
      open: "在 RepoPeek 開啟",
      unsupported: "請先開啟 GitHub repo、分支或 commit 頁面。",
      error: "無法開啟掃描工具，請再試一次。",
    }
  : {
      open: "Open in RepoPeek",
      unsupported: "Open a GitHub repository, branch or commit page first.",
      error: "Could not open the scanner. Try again.",
    };

document.documentElement.lang = chinese ? "zh-TW" : "en";
const status = document.querySelector("#status");
const button = document.querySelector("#open");
button.textContent = copy.open;

const toggle = document.querySelector("#auto");
document.querySelector("#auto-label").textContent = chinese ? "自動檢查 GitHub repo 並顯示提醒" : "Automatically check GitHub repos and show warnings";
toggle.checked = (await chrome.storage.local.get({ autoScan: false })).autoScan;
toggle.addEventListener("change", () => chrome.storage.local.set({ autoScan: toggle.checked }));

try {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const target = repositoryTarget(tab?.url);
  status.textContent = target?.name ?? copy.unsupported;
  if (target) {
    button.hidden = false;
    button.disabled = false;
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await chrome.tabs.create({ url: scannerUrl(target, language) });
        window.close();
      } catch {
        status.textContent = copy.error;
        button.disabled = false;
      }
    });
  }
} catch {
  status.textContent = copy.error;
}
