"use client"

import { useTranslations } from "next-intl"
import { useEffect, useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { readNpmPackage } from "@/lib/npm"
import { fetchRepository, launchSourceReader } from "@/lib/github"
import { analyze, exampleFiles } from "@repopeek/scanner"
import { ScanError, type ScanMessage } from "@/lib/scan-message"

type Report = {
  name: string
  sha?: string
  result: ReturnType<typeof analyze>
}

const sampleResult = analyze(exampleFiles)

function ScannerReport({ name, sha, result, preview = false }: Report & { preview?: boolean }) {
  const t = useTranslations("Scanner")
  const message = useTranslations("ScanMessage")
  const repoUrl = sha ? `https://github.com/${name}/tree/${sha}` : undefined
  const coverage = { checked: 0, missing: 0, unavailable: 0 }
  for (const check of result.checks) coverage[check.status]++
  const incomplete = coverage.unavailable > 0
  const findings = preview ? result.findings.slice(0, 2) : result.findings

  return (
    <section className={preview ? "scan-report scan-preview" : "scan-report"} aria-label={t(preview ? "preview" : "report")}>
      <div className="report-title">
        <div>
          <p className="report-type">{t(preview ? "preview" : sha ? "report" : "sample")}</p>
          <h2>{name}</h2>
        </div>
        {repoUrl && <a href={repoUrl}>{t("commit")} <code>{sha?.slice(0, 7)}</code></a>}
      </div>

      {!preview && (
        <div className="report-coverage" data-incomplete={incomplete}>
          <strong>
            {t(incomplete ? findings.length ? "partialReport" : "partialEmpty" :
              findings.length ? "coverageComplete" : "empty")}
          </strong>
          <p>{t("coverageCounts", coverage)}</p>
        </div>
      )}

      {findings.length ? (
        <ul className="findings">
          {findings.map(({ phase, title, path, detail, line, chain, dependency }, index) => {
            const source = line ? `${path}:${line}` : path
            const encodedPath = path.split("/").map(encodeURIComponent).join("/")
            const fragment = line ? `#L${line}` : ""
            const dependencyLabel = dependency && `${dependency.name}@${dependency.version}`
            const href = dependency
              ? `https://www.npmjs.com/package/${dependency.name}/v/${dependency.version}`
              : sha && `https://github.com/${name}/blob/${sha}/${encodedPath}${fragment}`
            return (
              <li key={`${path}-${index}`}>
                <span className="phase">{t(phase)}</span>
                <div>
                  <h3>{typeof title === "string" ? title : message(title.key, title.values)}</h3>
                  <p>{message(detail.key, detail.values)}</p>
                  {chain && <p><code>{chain.join(" → ")}</code></p>}
                  {dependencyLabel
                    ? <p><a href={href}>{dependencyLabel}</a> <code>{source}</code></p>
                    : href ? <a href={href}><code>{source}</code></a> : <code>{source}</code>}
                </div>
              </li>
            )
          })}
        </ul>
      ) : null}

      {!preview && <details className="file-coverage" open={incomplete ? true : undefined}>
        <summary>{t("coverage")}</summary>
        <ul>
          {result.checks.map(({ path, status, reason }) => (
            <li key={`${path}-${status}-${reason?.key ?? ""}`}>
              <code>{path}</code>
              <span>{t(status)}{reason ? ` · ${message(reason.key, reason.values)}` : ""}</span>
            </li>
          ))}
        </ul>
      </details>}
    </section>
  )
}

export function Scanner() {
  const t = useTranslations("Scanner")
  const message = useTranslations("ScanMessage")
  const [repository, setRepository] = useState("")
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState<ScanMessage | null>(null)
  const [scanning, setScanning] = useState(false)

  useEffect(() => {
    const target = new URLSearchParams(window.location.hash.slice(1)).get("repo")
    if (target?.startsWith("https://github.com/") && target.length <= 512) {
      setRepository(current => current || target)
    }
  }, [])

  async function scan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (scanning) return

    setError(null)
    setReport(null)
    setScanning(true)

    try {
      const { name, sha, files } = await fetchRepository(repository)
      const result = analyze(files)
      const [{ analyzeLaunch }, { analyzeDependencies }] = await Promise.all([
        import("@repopeek/scanner/launch"),
        import("@repopeek/scanner/dependencies"),
      ])
      const manifest = files["package.json"]
      const [launch, dependencies] = await Promise.all([
        analyzeLaunch(manifest, launchSourceReader(name, sha)),
        analyzeDependencies(manifest, () => launchSourceReader(name, sha)("package-lock.json"), readNpmPackage),
      ])
      result.findings.push(...launch.findings, ...dependencies.findings)
      result.checks.push(...launch.checks, ...dependencies.checks)
      setReport({ name, sha, result })
    } catch (cause) {
      setError(cause instanceof ScanError ? cause.localized : { key: "scanFailed" })
    } finally {
      setScanning(false)
    }
  }

  function showExample() {
    setError(null)
    setReport({
      name: t("exampleName"),
      result: sampleResult,
    })
  }

  return (
    <div className="scan-workspace">
      <div className="scan-panel" id="scanner">
        <header className="scan-header">
          <h2>{t("new")}</h2>
          <span>{t("public")}</span>
        </header>

        <div className="scan-body">
          <form onSubmit={scan} aria-busy={scanning}>
            <label htmlFor="repo-url">{t("input")}</label>
            <div className="scan-field">
              <Input
                id="repo-url"
                type="text"
                placeholder="https://github.com/owner/repo"
                value={repository}
                onChange={(event) => {
                  setRepository(event.currentTarget.value)
                  setError(null)
                }}
                required
                disabled={scanning}
                maxLength={512}
                spellCheck={false}
                autoCapitalize="none"
                autoComplete="off"
                aria-invalid={Boolean(error)}
                aria-describedby={error ? "scan-error" : "scan-hint"}
              />
              <Button type="submit" disabled={scanning}>{t(scanning ? "scanning" : "submit")}</Button>
            </div>
            <div className="scan-form-foot">
              <p id="scan-hint">{t.rich("hint", { code: (value) => <code>{value}</code> })}</p>
              <Button type="button" variant="ghost" disabled={scanning} onClick={showExample}>{t("example")}</Button>
            </div>
          </form>
          {error && <p id="scan-error" role="alert" className="scan-error">{message(error.key, error.values)}</p>}
          <p className="screen-reader" role="status" aria-live="polite">
            {scanning ? t("fetching")
              : report ? t("ready", { count: report.result.findings.length })
              : ""}
          </p>
          {report && <ScannerReport {...report} />}
        </div>
      </div>
      {!report && !scanning && !error && (
        <ScannerReport name={t("exampleName")} result={sampleResult} preview />
      )}
    </div>
  )
}
