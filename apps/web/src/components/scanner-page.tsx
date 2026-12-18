import { LanguagePicker } from "@/components/language-picker";
import { CodeLoupe } from "@/components/code-loupe";
import { Scanner } from "@/components/scanner";
import { ThemePreference } from "@/components/theme-preference";
import { dictionaries, localePaths, type Locale } from "@/i18n/config";

const checks = [
  ["VS Code", "editor", ".vscode/tasks.json · .vscode/settings.json"],
  ["npm", "install", "package.json"],
  ["Dev Containers", "container", "devcontainer.json"],
] as const;

export function ScannerPage({ locale }: { locale: Locale }) {
  const { Home, Navigation, Access } = dictionaries[locale];

  return (
    <div className="site-shell">
      <header className="site-header">
        <a className="wordmark" href={localePaths[locale]}>
          {/* The same scalable asset is used for the favicon and wordmark. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/repopeek-icon.svg" width="29" height="29" alt="" />
          <span>RepoPeek</span>
        </a>
        <div className="header-controls">
          <LanguagePicker locale={locale} label={Navigation.language} paths={localePaths} />
          <ThemePreference />
        </div>
      </header>

      <main className="workspace">
        <div className="workspace-title">
          <div>
            <h1>{Home.heading}</h1>
            <p>{Home.intro}</p>
          </div>
          <CodeLoupe />
        </div>
        <div className="workspace-grid">
          <Scanner />
          <aside className="scope" aria-labelledby="scope-title">
            <h2 id="scope-title">{Home.scope}</h2>
            <ul className="scope-checks">
              {checks.map(([tool, key, path]) => (
                <li key={tool}>
                  <h3>{tool}</h3>
                  <p>{Home[key]}</p>
                  <code>{path}</code>
                </li>
              ))}
              <li>
                <h3>{Home.launch}</h3>
                <p>{Home.launchNote}</p>
                <code>npm run &lt;script&gt;</code>
              </li>
              <li>
                <h3>{Home.dependencies}</h3>
                <p>{Home.dependencyScope}</p>
                <code>package-lock.json · pnpm-lock.yaml · yarn.lock</code>
              </li>
              <li>
                <h3>{Home.web}</h3>
                <p>{Home.webScope}</p>
                <code>README · *.html · *.js · *.ts · *.tsx</code>
              </li>
              <li>
                <h3>{Home.automation}</h3>
                <p>{Home.automationScope}</p>
                <code>*.py · *.sh · *.ps1 · Dockerfile · workflows</code>
              </li>
              <li>
                <h3>{Home.project}</h3>
                <p>{Home.projectScope}</p>
                <code>pyproject.toml · .husky · .mcp.json · AGENTS.md</code>
              </li>
            </ul>
            <p className="scope-note">{Home.note}</p>
          </aside>
        </div>

        <section className="access" aria-labelledby="access-title">
          <div className="access-heading">
            <h2 id="access-title">{Access.title}</h2>
            <p>{Access.intro}</p>
          </div>
          <div className="access-grid">
            <article className="access-item">
              <h3>{Access.webTitle}</h3>
              <p>{Access.webDescription}</p>
              <a href="#repo-url">{Access.webAction}</a>
            </article>
            <article className="access-item">
              <h3>{Access.extensionTitle}</h3>
              <p>{Access.extensionDescription}</p>
              <div className="extension-links">
                <a
                  href="https://chromewebstore.google.com/detail/repopeek/phkajpfondahpgkbfiionffonpdgopji"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {Access.extensionInstall}
                </a>
                <a href="/privacy.html">{Access.extensionPrivacy}</a>
              </div>
            </article>
          </div>
        </section>
      </main>
    </div>
  );
}
