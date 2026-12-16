import { repositoryTarget, scannerUrl } from "./target.mjs";

const language = chrome.i18n.getUILanguage();
const message = key => chrome.i18n.getMessage(key);
document.documentElement.lang = message("languageTag");
document.querySelector("#privacy").textContent = message("privacy");
const status = document.querySelector("#status");
const button = document.querySelector("#open");
button.textContent = message("openReport");

const toggle = document.querySelector("#auto");
document.querySelector("#auto-label").textContent = message("autoLabel");
toggle.checked = (await chrome.storage.local.get({ autoScan: false })).autoScan;
toggle.addEventListener("change", () => chrome.storage.local.set({ autoScan: toggle.checked }));

try {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const target = repositoryTarget(tab?.url);
  status.textContent = target?.name ?? message("unsupported");
  if (target) {
    async function update() {
      const info = await chrome.tabs.sendMessage(tab.id, "scan-status").catch(() => null);
      const state = !toggle.checked ? "off" : info?.url === target.url ? info.state : "reload";
      status.textContent = [target.name, message("state_" + state), info?.sha?.slice(0, 7),
        info?.state === "warning" && info.partial && message("state_partial"),
        info?.reason === "rateLimit" && message("rateLimit")].filter(Boolean).join(" · ");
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
        status.textContent = message("openError");
        button.disabled = false;
      }
    });
  }
} catch {
  status.textContent = message("openError");
}
