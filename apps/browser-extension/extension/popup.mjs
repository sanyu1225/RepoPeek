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
    const states = chinese
      ? { off: "自動檢查已關閉", scanning: "掃描中", warning: "發現可疑行為", complete: "已完成，未命中提醒規則", partial: "部分項目未能檢查", failed: "讀取失敗", reload: "請重新整理 repo 頁面" }
      : { off: "Automatic checks off", scanning: "Scanning", warning: "Suspicious behavior found", complete: "Completed without matching alert rules", partial: "Some checks incomplete", failed: "Could not read repository", reload: "Reload the repository tab" };
    async function update() {
      const info = await chrome.tabs.sendMessage(tab.id, "scan-status").catch(() => null);
      const state = !toggle.checked ? "off" : info?.url === target.url ? info.state : "reload";
      status.textContent = [target.name, states[state], info?.sha?.slice(0, 7),
        info?.state === "warning" && info.partial && states.partial,
        info?.reason === "rateLimit" && (chinese ? "GitHub 請求次數已達上限" : "GitHub rate limit reached")].filter(Boolean).join(" · ");
    }
    await update();
    setInterval(update, 700);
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
document.querySelector("#privacy").textContent = chinese ? "隱私說明" : "Privacy";
