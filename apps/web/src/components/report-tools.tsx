"use client";

import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { prioritize } from "@repopeek/scanner";
import { evidenceUrl, validPath } from "@/lib/github";
import {
  compareScans, parseHistory, remember, scanHash, snapshot, storageKey, type Snapshot, type ToolReport,
} from "@/lib/report-tools";
import en from "@/i18n/tools/en.json";
import zhTW from "@/i18n/tools/zh-TW.json";
import zhCN from "@/i18n/tools/zh-CN.json";
import "./report-tools.css";

function download(report: ToolReport) {
  const { name, host, sha, findings, checkGroups } = report;
  const { priority, counts } = prioritize(findings);
  const data = { schema: 1, reused: report.reused, exported: new Date().toISOString(), name, host, sha, priority, counts, findings, checkGroups };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "repopeek-" + (sha?.slice(0, 12) ?? "local") + ".json";
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

type Props = { report: ToolReport; t: typeof en };

function Saved({ report, t }: Props) {
  const [items, setItems] = useState<Snapshot[]>([]);
  const [status, setStatus] = useState("");
  const [selection, setSelection] = useState("");
  const [open, setOpen] = useState(false);
  const current = open ? snapshot(report) : undefined;
  const past = items.filter(item =>
    item.host === report.host && item.name === report.name && item.sha !== report.sha);
  const baseline = past.find(item => item.sha === selection);
  const diff = baseline && current && compareScans(baseline, current);

  function update(action: "read" | "save" | "clear") {
    try {
      if (action === "clear") {
        localStorage.removeItem(storageKey);
        setItems([]);
        setSelection("");
        setStatus(t.gone);
        return;
      }
      const entries = parseHistory(localStorage.getItem(storageKey));
      if (action === "save" && current) {
        const next = remember(entries, current);
        localStorage.setItem(storageKey, JSON.stringify(next));
        setItems(next);
        setStatus(t.saved);
      } else {
        setItems(entries);
        setStatus("");
      }
    } catch {
      setStatus(t.error);
    }
  }

  return (
    <details onToggle={event => {
      setOpen(event.currentTarget.open);
      if (event.currentTarget.open) update("read");
    }}>
      <summary>{t.history}</summary>
      <p>{t.note}</p>
      <div className="tool-row">
        {current && <button type="button" data-save-scan="" onClick={() => update("save")}>{t.save}</button>}
        {(items.length > 0 || status === t.error) &&
          <button type="button" onClick={() => update("clear")}>{t.clear}</button>}
      </div>
      <p role="status">{status || (!items.length && t.empty)}</p>
      {past.length > 0 && current && <>
        <label>{t.compare}
          <select value={selection} onChange={event => setSelection(event.target.value)}>
            <option value="">{t.choose}</option>
            {past.map(item => <option key={item.sha} value={item.sha}>{item.sha.slice(0, 12)} · {item.saved.slice(0, 10)}</option>)}
          </select>
        </label>
        {diff && baseline && <>
          <p>{t.caveat}</p>
          <p>{t.incomplete} · {baseline.unavailable} → {current.unavailable}</p>
          {(["added", "absent"] as const).map(group => <div key={group}>
            <strong>{t[group]} · {diff[group].length}</strong>
            <ul>{diff[group].map((ref, index) =>
              <li key={index}><code>{ref.pkg} {ref.path} · {ref.rule}</code></li>)}</ul>
          </div>)}
        </>}
      </>}
      <ul>{items.map(item => {
        const hash = scanHash(item);
        return <li key={item.host + item.name + item.sha}>
          {item.host}/{item.name} <code>{item.sha.slice(0, 8)}</code> · {item.saved.slice(0, 10)} · {t.matches} {item.refs.length}
          {hash && <> · <a href={hash} target="_blank" rel="noopener noreferrer">{t.reopen}</a></>}
        </li>;
      })}</ul>
    </details>
  );
}

function Paths({ report, t }: Props) {
  const [index, setIndex] = useState(0);
  const [open, setOpen] = useState(false);
  const message = useTranslations("ScanMessage");
  const { ordered } = prioritize(report.findings);
  const item = ordered[index];
  if (!item) return null;
  const { path, line, chain, origin, dependency } = item;
  const steps = [...(chain ?? [])];
  if (steps.at(-1) === path) steps.pop();
  if (origin && steps[0] === origin.path) steps.shift();
  const title = typeof item.title === "string" ? item.title : message(item.title.key, item.title.values);
  function link(file: string, at?: number) {
    const label = <code>{file}{at && ":" + at}</code>;
    return report.sha && report.host && !dependency && validPath(file)
      ? <a href={evidenceUrl(report.host, report.name, report.sha, file, at)}>{label}</a> : label;
  }

  return (
    <details data-paths="" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>{t.paths}</summary>
      <label>{t.path}
        <select value={index} onChange={event => setIndex(Number(event.target.value))}>
          {open && ordered.map((entry, i) => <option key={i} value={i}>
            {i + 1} · {entry.path}{entry.line && ":" + entry.line} · {entry.detail.key}
          </option>)}
        </select>
      </label>
      <strong>{title}</strong>
      <ol className="path-steps">
        {dependency && <li>{dependency.name}@{dependency.version}</li>}
        {origin && <li>{link(origin.path, origin.line)}</li>}
        {steps.map((step, i) => <li key={i}><code>{step}</code></li>)}
        <li>{link(path, line)}</li>
      </ol>
      <button type="button" onClick={event => {
        const node = event.currentTarget.closest(".scan-report")?.querySelectorAll<HTMLElement>(".findings > li")[index];
        node?.focus();
        node?.scrollIntoView({ block: "center" });
      }}>{t.open}</button>
    </details>
  );
}

export function ReportTools({ report }: Pick<Props, "report">) {
  const locale = useLocale();
  const t = locale === "zh-TW" ? zhTW : locale === "zh-CN" ? zhCN : en;
  const hash = scanHash(report);
  const [copy, setCopy] = useState("");
  async function share() {
    const url = location.origin + location.pathname + hash;
    try {
      await navigator.clipboard.writeText(url);
      setCopy(t.copied);
    } catch {
      setCopy(url);
    }
  }
  return (
    <>
      {report.sha && <code className="print-revision">{report.host} · {report.sha}</code>}
      <div data-report-tools="">
        <div className="tool-row">
          {hash && <button type="button" title={t.help} onClick={share}>{t.copy}</button>}
          <button type="button" onClick={() => download(report)}>{t.json}</button>
          <button type="button" onClick={() => window.print()}>{t.print}</button>
        </div>
        {copy && <p role="status">{copy === t.copied ? copy : <label>{t.help}
          <input readOnly value={copy} onFocus={event => event.target.select()} /></label>}</p>}
        <Paths report={report} t={t} />
        {report.sha && <Saved report={report} t={t} />}
      </div>
    </>
  );
}
