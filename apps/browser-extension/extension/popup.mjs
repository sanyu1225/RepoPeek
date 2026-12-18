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
const duration = document.querySelector("#duration");
document.querySelector("#duration-label").textContent = message("durationLabel");
const settings = await chrome.storage.local.get({ autoScan: false, dismissSeconds: 0 });
toggle.checked = settings.autoScan;
for (const seconds of [0, 5, 10, 15, 30]) {
  const label = seconds ? chrome.i18n.getMessage("seconds", [String(seconds)]) : message("manual");
  duration.add(new Option(label, String(seconds), false, seconds === settings.dismissSeconds));
}
duration.addEventListener("change", () => chrome.storage.local.set({ dismissSeconds: Number(duration.value) }));
toggle.addEventListener("change", () => chrome.storage.local.set({ autoScan: toggle.checked }));

try {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const target = repositoryTarget(tab?.url);
  status.textContent = target?.name ?? message("unsupported");
  if (target) {
    let report;
    async function update() {
      const info = await chrome.tabs.sendMessage(tab.id, "scan-status").catch(() => null);
      const state = !toggle.checked ? "off" : info?.url === target.url ? info.state : "reload";
      const current = toggle.checked && info?.url === target.url ? info : null;
      report = current?.report;
      status.textContent = [target.name, message("state_" + state),
        current?.filesRead ? chrome.i18n.getMessage("filesRead", [String(current.filesRead)]) :
          (current?.deep || current?.pending) && message("checkingFiles"),
        current?.sha?.slice(0, 7),
        state === "notice" && current.path + (current.line ? ":" + current.line : ""),
        !current?.pending && current?.partial && state !== "partial" && message("state_partial"),
        current?.reason === "rateLimit" && message("rateLimit")].filter(Boolean).join(" · ");
    }
    await update();
    setInterval(update, 700);
    button.hidden = false;
    button.disabled = false;
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await chrome.tabs.create({ url: report ?? scannerUrl(target, language) });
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
