const scannerOrigin = "https://repopeek.dev";
const nonRepositoryOwners = new Set([
  "apps", "collections", "features", "marketplace", "orgs", "settings",
  "sponsors", "topics", "users",
]);

export function repositoryTarget(tabUrl) {
  let url;
  try {
    url = new URL(tabUrl);
  } catch {
    return null;
  }

  if (url.origin !== "https://github.com" || url.username || url.password) return null;
  const match = /^\/([a-z\d](?:[a-z\d-]{0,37}[a-z\d])?)\/([a-z\d_.-]{1,100})(?:\/(tree|commit)\/([^?#]+?))?\/?$/i.exec(url.pathname);
  if (!match) return null;

  const [, owner, repo, kind, ref] = match;
  if (nonRepositoryOwners.has(owner.toLowerCase()) || repo === "." || repo === "..") return null;
  if (kind === "commit" && !/^[a-f\d]{40}$/i.test(ref)) return null;
  if (kind === "tree") {
    try {
      const decoded = decodeURIComponent(ref);
      if (!decoded || /[\s\\]/.test(decoded) || decoded.split("/").some(part => !part || part === "." || part === "..")) return null;
    } catch {
      return null;
    }
  }

  return { name: `${owner}/${repo}`, url: `https://github.com${url.pathname.replace(/\/$/, "")}` };
}

export function scannerUrl(target, language) {
  let path = "/";
  if (language) {
    try {
      const locale = new Intl.Locale(language).maximize();
      if (locale.language === "zh") {
        if (locale.script === "Hant") path = "/zh-TW/";
        if (locale.script === "Hans") path = "/zh-CN/";
      }
    } catch { /* Unknown languages use English. */ }
  }
  const url = new URL(path, scannerOrigin);
  url.hash = new URLSearchParams({ repo: target.url }).toString();
  return url.href;
}
