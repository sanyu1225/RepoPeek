import { repositoryTarget } from "../extension/target.mjs";

const message = key => chrome.i18n.getMessage(key);
let current;
let banner;
let dismissSeconds = 0;
let timer;
function dismiss() {
  clearTimeout(timer);
  banner?.remove();
  banner = undefined;
}

function scheduleDismissal() {
  clearTimeout(timer);
  if (!banner || !dismissSeconds || document.hidden || banner.matches(":hover, :focus-within")) return;
  timer = setTimeout(dismiss, dismissSeconds * 1000);
}
document.addEventListener("visibilitychange", scheduleDismissal);

function badge(visible) {
  chrome.runtime.sendMessage({ type: "notice-badge", visible }).catch(() => {});
}
let connection;
let enabled = false;
let status = { state: "off" };
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message === "scan-status") respond({ ...status, url: current });
});

function refresh() {
  const url = enabled && repositoryTarget(location.href)?.url;
  if (url === current) return;
  current = url;
  connection?.disconnect();
  connection = undefined;
  dismiss();
  if (status.state === "notice") badge(false);
  status = { state: url ? "scanning" : "off" };
  if (!url) return;
  const port = chrome.runtime.connect({ name: "check-repository" });
  connection = port;
  function failed() {
    status = status.pending ? { ...status, pending: false, partial: true } : { state: "failed" };
  }
  port.onDisconnect.addListener(() => {
    if (connection === port) failed();
  });
  port.onMessage.addListener(result => {
    if (connection !== port || repositoryTarget(location.href)?.url !== url) return;
    if (result.state !== "scanning" && !result.pending) {
      connection = undefined;
      port.disconnect();
    }
    if (result.state === "failed") {
      failed();
      status.reason = result.reason;
      return;
    }
    const alreadyShown = status.state === "warning" && status.report === result.report;
    status = result;
    if (result.state === "notice") badge(true);
    if (result.state === "warning" && !alreadyShown) {
      dismiss();
      showWarning(result);
    }
  });
}

function showWarning(result) {
  banner = document.createElement("aside");
  const root = banner.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = `
    button {
      position:absolute; top:8px; right:8px; width:34px; height:34px;
      display:grid; place-items:center; padding:0; border:0; border-radius:50%;
      background:transparent; color:#d7e8e1; cursor:pointer; font:24px/1 system-ui;
    }
    button:hover { color:white; }
    :focus-visible { outline:2px solid #90ecc3; outline-offset:2px; }
    strong { display:block; padding-right:32px; }
    p { margin:10px 0; }
  `;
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
  close.type = "button";
  close.title = message("dismiss");
  close.setAttribute("aria-label", close.title);
  close.textContent = "×";
  close.onclick = dismiss;
  panel.append(title, details, link, close);
  root.append(style, panel);
  banner.addEventListener("mouseenter", scheduleDismissal);
  banner.addEventListener("mouseleave", scheduleDismissal);
  banner.addEventListener("focusin", scheduleDismissal);
  banner.addEventListener("focusout", () => queueMicrotask(scheduleDismissal));
  document.body.append(banner);
  scheduleDismissal();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.dismissSeconds) {
    dismissSeconds = changes.dismissSeconds.newValue ?? 0;
    scheduleDismissal();
  }
  if (changes.autoScan) {
    enabled = changes.autoScan.newValue === true;
    refresh();
  }
});
chrome.storage.local.get({ autoScan: false, dismissSeconds: 0 }).then(state => {
  dismissSeconds = state.dismissSeconds;
  enabled = state.autoScan;
  refresh();
});
window.navigation?.addEventListener("currententrychange", refresh);
document.addEventListener("turbo:load", refresh);
