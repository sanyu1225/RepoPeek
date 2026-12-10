// Run before hydration so the static English entry can route to the preferred language.
export const localeBootstrap = `(() => {
  const paths = { en: "/", "zh-TW": "/zh-TW/", "zh-CN": "/zh-CN/" };
  if (!Object.values(paths).includes(location.pathname)) return;
  const url = new URL(location.href);
  const choice = url.searchParams.get("lang");
  let preferred;
  if (Object.hasOwn(paths, choice)) {
    preferred = choice;
    try { localStorage.setItem("repopeek.locale", choice); } catch {}
  } else {
    if (location.pathname !== "/") return;
    try { preferred = localStorage.getItem("repopeek.locale"); } catch {}
  }
  if (!Object.hasOwn(paths, preferred)) {
    try {
      const locale = new Intl.Locale(navigator.languages[0] || navigator.language).maximize();
      preferred = locale.language !== "zh" ? "en" : locale.script === "Hant" ? "zh-TW" : locale.script === "Hans" ? "zh-CN" : "en";
    } catch { preferred = "en"; }
  }
  const path = paths[preferred];
  if (url.pathname !== path) {
    url.pathname = path;
    location.replace(url.href);
  }
})();`;
