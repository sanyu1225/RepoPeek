"use client"

import { useTranslations } from "next-intl"
import { useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { readNpmPackage } from "@/lib/npm"
import { evidenceUrl, type Host, fetchRepository, launchSourceReader, readWebSources } from "@/lib/github"
import { analyze, exampleFiles } from "@repopeek/scanner"
import { ScanError, type ScanMessage } from "@/lib/scan-message"

type Report = {
  host?: Host
  name: string
  sha?: string
  result: ReturnType<typeof analyze>
}

const sampleResult = analyze(exampleFiles)

function ScannerReport({ host = "github.com", name, sha, result, preview = false }: Report & { preview?: boolean }) {
  const t = useTranslations("Scanner")
  const message = useTranslations("ScanMessage")
  const repoUrl = sha ? evidenceUrl(host, name, sha) : undefined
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
            const dependencyLabel = dependency && `${dependency.name}@${dependency.version}`
            const href = dependency
              ? `https://www.npmjs.com/package/${dependency.name}/v/${dependency.version}`
              : sha && evidenceUrl(host, name, sha, path, line)
            return (
              <li key={`${path}-${index}`} tabIndex={-1} data-evidence={preview || dependency ? undefined : JSON.stringify([path, String(line ?? ""), detail.key])}>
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

  const started = useRef(false)
  const focusEvidence = useRef("")
  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1))
    const target = params.get("repo")
    if (target?.startsWith("https://github.com/") && target.length <= 512) {
      setRepository(current => current || target)
      if (!started.current && params.get("scan") === "1" && /^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/commit\/[a-f0-9]{40}$/i.test(target)) {
        started.current = true
        focusEvidence.current = JSON.stringify([params.get("path"), params.get("line"), params.get("rule")])
        void scan(target)
      }
    }
  }, [])

  useEffect(() => {
    if (!report || !focusEvidence.current) return
    const node = Array.from(document.querySelectorAll<HTMLElement>("[data-evidence]"))
      .find(el => el.dataset.evidence === focusEvidence.current)
    node?.focus()
    node?.scrollIntoView({ block: "center" })
    focusEvidence.current = ""
  }, [report])

  async function scan(input: string) {
    if (scanning) return

    setError(null)
    setReport(null)
    setScanning(true)

    try {
      const { host, name, sha, files } = await fetchRepository(input)
      const result = analyze(files)
      const [{ analyzeLaunch }, { analyzeDependencies }, { analyzeWeb }] = await Promise.all([
        import("@repopeek/scanner/launch"),
        import("@repopeek/scanner/dependencies"),
        import("@repopeek/scanner/web"),
      ])
      const manifest = files["package.json"]
      const reports = await Promise.all([
        analyzeLaunch(manifest, launchSourceReader(name, sha, host)),
        analyzeDependencies(manifest, launchSourceReader(name, sha, host), readNpmPackage),
        readWebSources({ host, name, sha }).then(analyzeWeb<ScanMessage>),
      ])
      for (const report of reports) {
        result.findings.push(...report.findings)
        result.checks.push(...report.checks)
      }
      setReport({ host, name, sha, result })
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
          <form onSubmit={event => { event.preventDefault(); void scan(repository) }} aria-busy={scanning}>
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
