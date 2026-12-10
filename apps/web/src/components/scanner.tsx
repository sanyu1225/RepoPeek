"use client"

import { useTranslations } from "next-intl"
import { useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { fetchRepository } from "@/lib/github"
import { analyze, exampleFiles } from "@repopeek/scanner"
import { ScanError, type ScanMessage } from "@/lib/scan-message"

type Report = {
  name: string
  sha?: string
  result: ReturnType<typeof analyze>
}

function ScannerReport({ name, sha, result }: Report) {
  const t = useTranslations("Scanner")
  const message = useTranslations("ScanMessage")
  const repoUrl = sha ? `https://github.com/${name}/tree/${sha}` : undefined
  const incomplete = result.checks.some(({ status }) => status === "unavailable")

  return (
    <section className="scan-report" aria-label={t("report")}>
      <div className="report-title">
        <div>
          <p className="report-type">{t(sha ? "report" : "sample")}</p>
          <h2>{name}</h2>
        </div>
        {repoUrl && <a href={repoUrl}>{t("commit")} <code>{sha?.slice(0, 7)}</code></a>}
      </div>

      {incomplete && (
        <p className="scan-notice">{t("incomplete")}</p>
      )}

      {result.findings.length ? (
        <ul className="findings">
          {result.findings.map(({ phase, title, path, detail, line }, index) => {
            const source = line ? `${path}:${line}` : path
            const encodedPath = path.split("/").map(encodeURIComponent).join("/")
            const fragment = line ? `#L${line}` : ""
            return (
              <li key={`${path}-${index}`}>
                <span className="phase">{t(phase)}</span>
                <div>
                  <h3>{typeof title === "string" ? title : message(title.key, title.values)}</h3>
                  <p>{message(detail.key, detail.values)}</p>
                  {sha ? (
                    <a href={`https://github.com/${name}/blob/${sha}/${encodedPath}${fragment}`}>
                      <code>{source}</code>
                    </a>
                  ) : <code>{source}</code>}
                </div>
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="scan-notice">{t("empty")}</p>
      )}

      <details className="file-coverage" open={incomplete ? true : undefined}>
        <summary>{t("coverage")}</summary>
        <ul>
          {result.checks.map(({ path, status, reason }) => (
            <li key={path}>
              <code>{path}</code>
              <span>{t(status)}{reason ? ` · ${message(reason.key, reason.values)}` : ""}</span>
            </li>
          ))}
        </ul>
      </details>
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

  async function scan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (scanning) return

    setError(null)
    setReport(null)
    setScanning(true)

    try {
      const { name, sha, files } = await fetchRepository(repository)
      setReport({ name, sha, result: analyze(files) })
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
      result: analyze(exampleFiles),
    })
  }

  return (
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
  )
}
