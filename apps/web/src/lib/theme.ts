export const storageKey = "repopeek-theme";

export const themeBootstrap = `try {
  var theme = localStorage.getItem(${JSON.stringify(storageKey)});
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
} catch {}`;
