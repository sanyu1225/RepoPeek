"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { ScanReport } from "@repopeek/scanner";
import { evidenceUrl, type Host } from "@/lib/github";
import { readHistory, type HistoryReport } from "@/lib/history";
import type { ScanMessage } from "@/lib/scan-message";
import en from "@/i18n/history/en.json";
import zhTW from "@/i18n/history/zh-TW.json";
import zhCN from "@/i18n/history/zh-CN.json";

type Props = { host: Host; name: string; sha: string; findings: ScanReport["findings"] };

export function History({ host, name, sha, findings }: Props) {
  const locale = useLocale();
  const labels: typeof en = locale === "zh-TW" ? zhTW : locale === "zh-CN" ? zhCN : en;
  const message = useTranslations("ScanMessage");
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<HistoryReport | null>();
  const supported = host === "github.com";

  useEffect(() => {
    if (!supported || !open || report !== undefined) return;
    const controller = new AbortController();
    readHistory(name, sha, controller.signal).then(
      result => { if (!controller.signal.aborted) setReport(result); },
      () => { if (!controller.signal.aborted) setReport(null); },
    );
    return () => controller.abort();
  }, [supported, open, name, sha, report]);

  if (!supported) return <p className="mt-3 text-sm text-[var(--muted)]">{labels.unsupported}</p>;

  const failure = (reason: ScanMessage | null) => reason ? message(reason.key, reason.values) : labels.unavailable;
  const age = (date: string) => {
    const days = Math.floor((Date.now() - Date.parse(date)) / 86_400_000);
    return <time dateTime={date}>{date}{days >= 0 && ` · ${days} ${labels.days}`}</time>;
  };

  const repo = report && "data" in report.repo ? report.repo.data : undefined;
  const commits = report && "data" in report.commits ? report.commits.data : undefined;
  const comparison = repo?.parent ? repo.comparison : undefined;
  const diff = comparison && "data" in comparison ? comparison.data : undefined;
  const flagged = new Set<string>();
  for (const finding of findings) {
    if (finding.dependency) continue;
    flagged.add(finding.path);
    if (finding.origin) flagged.add(finding.origin.path);
  }
  const paths = diff?.files.slice().sort((a, b) => Number(flagged.has(b.path)) - Number(flagged.has(a.path)));
  const retry = report === null || (report && ("error" in report.repo || "error" in report.owner ||
    "error" in report.commits || (comparison && "error" in comparison)));

  return (
    <details data-history="" className="my-3 border-y border-[var(--line)] py-3 text-sm [overflow-wrap:anywhere]"
      onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-semibold">{labels.title}</summary>
      <div className="mt-2 space-y-2 text-[var(--muted)]">
        <p>{labels.note}</p>
        {report === undefined && open && <p role="status">{labels.loading}</p>}
        {report === null && <p>{labels.unavailable}</p>}
        {report && <>
          <p>{labels.repo} · {"error" in report.repo ? failure(report.repo.error) : age(report.repo.data.date)}</p>
          <p>{labels.owner} · {"error" in report.owner ? failure(report.owner.error) : age(report.owner.data)}</p>
          {"error" in report.commits && <p>{labels.history} · {failure(report.commits.error)}</p>}
          {commits && <>
            <p>{labels.history} · {commits.count} · {labels.authors} · {commits.authors}
              {commits.unlinked > 0 && <> · {labels.unlinked} · {commits.unlinked}</>}</p>
            {commits.limited && <p>{labels.limited}</p>}
            {commits.count === 1 && <p>{labels.single}</p>}
          </>}
          {repo?.parent === null && <p>{labels.original}</p>}
          {repo?.parent && <p>{labels.upstream} · {diff
            ? <a href={evidenceUrl(host, repo.parent, diff.base)}>{repo.parent} @ {diff.base.slice(0, 7)}</a>
            : repo.parent}</p>}
          {comparison && "error" in comparison && <p>{labels.compare} · {failure(comparison.error)}</p>}
          {diff && <>
            <a className="block" href={`https://github.com/${name}/compare/${diff.base}...${sha}`}>
              {labels.compare} · {diff.files.length}
            </a>
            {diff.limited && <p>{labels.truncated}</p>}
            <ul className="max-h-72 space-y-1 overflow-auto">
              {paths?.map(({ path, status }) => (
                <li key={path}>
                  {labels[status]} · {status === "removed" ? <code>{path}</code> :
                    <a href={evidenceUrl(host, name, sha, path)}><code>{path}</code></a>}
                  {flagged.has(path) && <strong> · {labels.flagged}</strong>}
                </li>
              ))}
            </ul>
          </>}
        </>}
        {retry && <button type="button" className="cursor-pointer underline" onClick={() => setReport(undefined)}>
          {labels.retry}
        </button>}
      </div>
    </details>
  );
}
