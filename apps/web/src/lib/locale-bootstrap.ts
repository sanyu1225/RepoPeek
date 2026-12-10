// Run before hydration so the static English entry can route to Traditional Chinese.
export const localeBootstrap = `(() => {
  if (location.pathname !== "/" && location.pathname !== "/zh-TW/") return;
  const url = new URL(location.href);
  const choice = url.searchParams.get("lang");
  let preferred;
  if (choice === "en" || choice === "zh-TW") {
    preferred = choice;
    try { localStorage.setItem("repopeek.locale", choice); } catch {}
  } else {
    if (location.pathname !== "/") return;
    try { preferred = localStorage.getItem("repopeek.locale"); } catch {}
  }
  if (preferred !== "en" && preferred !== "zh-TW") {
    try {
      const locale = new Intl.Locale(navigator.languages[0] || navigator.language).maximize();
      preferred = locale.language === "zh" && locale.script === "Hant" ? "zh-TW" : "en";
    } catch { preferred = "en"; }
  }
  const path = preferred === "zh-TW" ? "/zh-TW/" : "/";
  if (url.pathname !== path) {
    url.pathname = path;
    location.replace(url.href);
  }
})();`;
