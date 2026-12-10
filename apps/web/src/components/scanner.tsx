"use client"

import { useTranslations } from "next-intl"
import { useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { readNpmPackage } from "@/lib/npm"
import { createRepositoryReader, evidenceUrl, type Host, readRepository, readWebSources, resolveRepository } from "@/lib/github"
import { analyze, exampleFiles, type ScanReport } from "@repopeek/scanner"
import type { WebProgress } from "@repopeek/scanner/web"
import { ScanError, type ScanMessage } from "@/lib/scan-message"

const coverageOrder = ["config", "launch", "dependencies", "web", "python"] as const
type CheckGroup = typeof coverageOrder[number]
type Checks = ScanReport<ScanMessage>["checks"]

type Report = {
  host?: Host
  name: string
  sha?: string
  findings: ScanReport["findings"]
  checkGroups: Partial<Record<CheckGroup, Checks>>
}

const sampleResult = analyze<ScanMessage>(exampleFiles)
const sampleReport = { findings: sampleResult.findings, checkGroups: { config: sampleResult.checks } }

function ScannerReport({ host = "github.com", name, sha, findings, checkGroups, preview = false }: Report & { preview?: boolean }) {
  const t = useTranslations("Scanner")
  const message = useTranslations("ScanMessage")
  const repoUrl = sha ? evidenceUrl(host, name, sha) : undefined
  const coverage = coverageOrder.flatMap(group => {
    const checks = checkGroups[group]
    if (!checks) return []
    const counts = { checked: 0, missing: 0, unavailable: 0 }
    for (const check of checks) counts[check.status]++
    const issue = checks.find(check => check.status === "unavailable" && check.reason)?.reason
    const missingManifest = checks.length === 1 && checks[0].path === "package.json" && checks[0].status === "missing"
    return [{ group, checks, counts, issue, missingManifest }]
  })
  const incomplete = coverage.some(({ counts }) => counts.unavailable > 0)
  const visibleFindings = preview ? findings.slice(0, 2) : findings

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
          {coverage.map(({ group, checks, counts, issue, missingManifest }) => (
            <p key={group} data-coverage-group={group}>
              <strong>{t(`coverageGroups.${group}`)}</strong>{" · "}
              {missingManifest ? t("coverageManifestMissing") : checks.length ? t("coverageCounts", counts) :
                t(group === "launch" ? "noLaunchChecks" : "noDependencyChecks")}
              {issue && <>{" "}{message(issue.key, issue.values)}</>}
            </p>
          ))}
        </div>
      )}

      {visibleFindings.length ? (
        <ul className="findings">
          {visibleFindings.map(({ phase, title, path, detail, line, chain, dependency, advisory }, index) => {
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
                  {advisory && <p><a href={advisory.url}>{advisory.id}</a></p>}
                </div>
              </li>
            )
          })}
        </ul>
      ) : null}

      {!preview && <details className="file-coverage" open={incomplete ? true : undefined}>
        <summary>{t("coverage")}</summary>
        {coverage.filter(({ checks }) => checks.length > 0).map(({ group, checks }) => (
          <div key={group}>
            <h3 className="mt-3 font-semibold">{t(`coverageGroups.${group}`)}</h3>
            <ul>
              {checks.map(({ path, status, reason }) => (
                <li key={JSON.stringify([path, status, reason])}>
                  <code>{path}</code>
                  <span>{t(status)}{reason ? ` · ${message(reason.key, reason.values)}` : ""}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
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
  const [cancelled, setCancelled] = useState(false)
  const [webProgress, setWebProgress] = useState<WebProgress | null>(null)

  const activeScan = useRef<AbortController | null>(null)
  const focusEvidence = useRef("")
  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1))
    const target = params.get("repo")
    if (target?.startsWith("https://github.com/") && target.length <= 512) {
      setRepository(current => current || target)
      if (params.get("scan") === "1" && /^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/commit\/[a-f0-9]{40}$/i.test(target)) {
        focusEvidence.current = JSON.stringify([params.get("path"), params.get("line"), params.get("rule")])
        void scan(target)
      }
    }
    return () => {
      activeScan.current?.abort()
      activeScan.current = null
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
    if (activeScan.current) return
    const controller = new AbortController()
    const { signal } = controller
    activeScan.current = controller

    setError(null)
    setReport(null)
    setWebProgress(null)
    setCancelled(false)
    setScanning(true)

    try {
      const revision = await resolveRepository(input, signal)
      const read = createRepositoryReader(revision, signal)
      const { host, name, sha, files } = await readRepository(revision, read)
      const config = analyze(files)
      const [{ analyzeLaunch }, { analyzeDependencies }, { analyzeWeb }, { analyzePython }] = await Promise.all([
        import("@repopeek/scanner/launch"),
        import("@repopeek/scanner/dependencies"),
        import("@repopeek/scanner/web"),
        import("@repopeek/scanner/python"),
      ])
      signal.throwIfAborted()
      const manifest = files["package.json"]
      const sources = readWebSources(revision, { signal, read })
      const [launch, dependencies, web, python] = await Promise.all([
        analyzeLaunch(manifest, read),
        analyzeDependencies(manifest, read, dependency => readNpmPackage(dependency, signal)),
        sources.then(inventory => analyzeWeb<ScanMessage>(inventory, progress => {
          if (!signal.aborted) setWebProgress(progress)
        })),
        sources.then(analyzePython<ScanMessage>),
      ])
      signal.throwIfAborted()
      const manifestIssue = config.checks.find(check => check.path === "package.json" && check.status !== "checked")
      const manifestChecks = manifestIssue ? [manifestIssue] : []
      setReport({
        host, name, sha,
        findings: [...config.findings, ...launch.findings, ...dependencies.findings, ...web.findings, ...python.findings],
        checkGroups: {
          config: config.checks,
          launch: launch.checks.length ? launch.checks : manifestChecks,
          dependencies: dependencies.checks.length ? dependencies.checks : manifestChecks,
          web: web.checks,
          python: python.checks,
        },
      })
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof ScanError ? cause.localized : { key: "scanFailed" })
    } finally {
      if (activeScan.current === controller) {
        activeScan.current = null
        setScanning(false)
      }
    }
  }

  function cancelScan() {
    activeScan.current?.abort()
    activeScan.current = null
    focusEvidence.current = ""
    setCancelled(true)
    setScanning(false)
  }

  function showExample() {
    setError(null)
    setCancelled(false)
    setReport({
      name: t("exampleName"),
      ...sampleReport,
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
              {scanning
                ? <Button type="button" variant="outline" onClick={cancelScan}>{t("cancelScan")}</Button>
                : <Button type="submit">{t("submit")}</Button>}
            </div>
            <div className="scan-form-foot">
              <p id="scan-hint">{t.rich("hint", { code: (value) => <code>{value}</code> })}</p>
              <Button type="button" variant="ghost" disabled={scanning} onClick={showExample}>{t("example")}</Button>
            </div>
          </form>
          {error && <p id="scan-error" role="alert" className="scan-error">{message(error.key, error.values)}</p>}
          <p className={(scanning && webProgress) || cancelled ? "scan-progress" : "screen-reader"} role="status" aria-live="polite">
            {scanning ? webProgress ? t("webProgress", webProgress) : t("fetching")
              : report ? t("ready", { count: report.findings.length })
              : cancelled ? t("scanCancelled") : ""}
          </p>
          {report && <ScannerReport {...report} />}
        </div>
      </div>
      {!report && !scanning && !error && (
        <ScannerReport name={t("exampleName")} {...sampleReport} preview />
      )}
    </div>
  )
}
