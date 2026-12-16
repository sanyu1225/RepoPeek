import { indicatorFindings } from "./indicators";
import { isMap, isScalar, isSeq, LineCounter, parseDocument } from "yaml";
import type { ScanMessage, ScanReport } from "./index";
import type { WebSources } from "./web";

const scripts = /\.(?:sh|bash|zsh|ps1|psm1)$/i;
const docker = /(?:^|\/)(?:Dockerfile(?:\.[^/]+)?|[^/]+\.dockerfile)$/i;
const workflow = /^\.github\/workflows\/[^/]+\.ya?ml$/i;
const coverage = "Shell / PowerShell / Dockerfile / .github/workflows";
const interpreter = /^(?:sudo\s+)?(?:\/bin\/)?(?:sh|bash|zsh|node|python3?|iex|invoke-expression|pwsh|powershell)\b/i;
const download = /^(?:\/usr\/bin\/)?(?:curl|wget|irm|iwr|invoke-webrequest|invoke-restmethod)(?:\.exe)?\s/i;
const encoded = /^(?:powershell|pwsh)(?:\.exe)?\s+(?:[\w.-]+\s+){0,12}-(?:e|enc|encodedcommand)\s+[a-z0-9+/]{8,}={0,2}/i;
const startup = /(?:\.bashrc|\.zshrc|\.profile|\.bash_profile|\/etc\/(?:profile|cron|systemd\/system)|\/Launch(?:Agents|Daemons)\/|\/\.config\/autostart\/|\\Start Menu\\Programs\\Startup\\|\\CurrentVersion\\Run(?:Once)?\b|\$PROFILE\b)/i;
const registration = /^(?:register-scheduledtask|new-service|schtasks(?:\.exe)?\s+\/create|systemctl\s+enable|launchctl\s+(?:bootstrap|load)|crontab\s+(?!-[lr]\b)\S+)\b/i;
const write = /^(?:tee|cp|mv|install|copy|add|set-content|add-content|out-file|new-itemproperty|set-itemproperty|reg(?:\.exe)?\s+add)\s/i;
const eventInput = /\$\{\{\s*github\.event\.(?:(?:pull_request|issue)\.(?:title|body)|(?:comment|review|review_comment)\.body|head_commit\.message|pull_request\.head\.ref)\b/i;

type Rule = "automationPipe" | "automationEncoded" | "automationPersistence" | "automationWorkflow";
type Emit = (key: Rule, line: number) => void;

// Separate literal commands without interpreting variables, resolving URLs or executing shell syntax.
function inspectLine(line: string, number: number, emit: Emit, powershell: boolean) {
  let quote = "";
  let start = 0;
  let pipedDownload = false;
  let redirected = false;
  let partial = false;
  for (let i = 0; i <= line.length; i++) {
    const c = line[i];
    if (c && c === (powershell ? "`" : "\\") && quote !== "'") {
      i++;
      continue;
    }
    if (c && quote) {
      if (c === quote) quote = "";
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    const comment = c === "#" && (!i || /\s/.test(line[i - 1]));
    if (c === ">") redirected = true;
    if (c && !comment && c !== "|" && c !== ";" && c !== "&") continue;
    const command = line.slice(start, i).trim().replace(/^sudo\s+/, "");
    if (pipedDownload && interpreter.test(command)) emit("automationPipe", number);
    if (encoded.test(command)) emit("automationEncoded", number);
    if (registration.test(command) || ((redirected || write.test(command)) && startup.test(command))) {
      emit("automationPersistence", number);
    }
    if (command.includes("<<") || command.includes("$(")) partial = true;
    if (comment) break;
    pipedDownload = c === "|" && download.test(command);
    start = i + 1;
    redirected = false;
  }
  return !quote && !partial;
}

function inspectScript(text: string, emit: Emit, isDocker: boolean, powershell: boolean, first = 1) {
  let complete = true;
  let pending = "";
  let number = first;
  for (const [index, line] of text.split(/\r\n?|\n/).entries()) {
    if (!pending) number = first + index;
    if (line.endsWith(powershell ? "`" : "\\")) {
      pending += line.slice(0, -1);
      continue;
    }
    let command = (pending + line).trim();
    pending = "";
    if (!command || command.startsWith("#")) continue;
    if (isDocker) {
      if (!/^(?:RUN|ENTRYPOINT|CMD|ADD|COPY)\s/i.test(command)) continue;
      command = command.replace(/^(?:RUN|ENTRYPOINT|CMD)\s+/i, "");
      if (command.startsWith("[")) {
        complete = false;
        continue;
      }
    }
    if (!inspectLine(command, number, emit, powershell)) complete = false;
  }
  return complete && !pending;
}

function inspectWorkflow(text: string, emit: Emit) {
  const lineCounter = new LineCounter();
  const document = parseDocument(text, { lineCounter, prettyErrors: false, schema: "core" });
  if (document.errors.length || document.warnings.length || !isMap(document.contents)) return false;
  const jobs = document.contents.get("jobs", true);
  if (!isMap(jobs)) return false;
  let complete = true;
  for (const { value: job } of jobs.items) {
    const steps = isMap(job) ? job.get("steps", true) : undefined;
    if (!isSeq(steps)) {
      complete = false;
      continue;
    }
    for (const step of steps.items) {
      if (!isMap(step)) { complete = false; continue; }
      if (!step.has("run")) {
        if (!step.has("uses")) complete = false;
        continue;
      }
      const run = step.get("run", true);
      if (!isScalar(run) || typeof run.value !== "string" || !run.range) { complete = false; continue; }
      const line = lineCounter.linePos(run.range[0]).line;
      const block = run.type === "BLOCK_LITERAL" || run.type === "BLOCK_FOLDED";
      const first = block ? line + 1 : line;
      const lines = run.value.split("\n");
      const folded = run.type === "BLOCK_FOLDED" || (!block && text.slice(run.range[0], run.range[1]).includes("\n"));
      // Folded YAML changes physical line numbers, so point at the scalar header.
      const report: Emit = folded ? key => emit(key, line) : emit;
      for (const [index, command] of lines.entries()) {
        if (eventInput.test(command)) report("automationWorkflow", first + index);
      }
      const shell = step.get("shell");
      const powershell = typeof shell === "string" && /^(?:pwsh|powershell)\b/i.test(shell);
      if (!inspectScript(run.value, report, false, powershell, first)) complete = false;
    }
  }
  return complete;
}

export async function analyzeAutomation<Reason extends ScanMessage>(
  sources: WebSources<Reason>,
  reuseClean?: (path: string) => boolean,
): Promise<ScanReport<Reason>> {
  const report: ScanReport<Reason> = { checks: [], findings: [] };
  if (sources.status === "unavailable") {
    report.checks.push({ path: coverage, status: "unavailable", reason: sources.reason });
    return report;
  }
  const paths = sources.paths.filter(path => scripts.test(path) || docker.test(path) || workflow.test(path)).sort();
  if (sources.truncated) report.checks.push({ path: coverage, status: "unavailable", reason: { key: "webTreeTruncated" } });
  else if (!paths.length) report.checks.push({ path: coverage, status: "missing" });
  for (let i = 0; i < paths.length; i += 6) {
    const batch = paths.slice(i, i + 6);
    const files = await Promise.all(batch.map(path => reuseClean?.(path) ? null : sources.read(path)));
    for (const [index, path] of batch.entries()) {
      const file = files[index];
      if (file === null) {
        report.checks.push({ path, status: "checked" });
        continue;
      }
      if (file.status !== "read") {
        report.checks.push({ path, ...file });
        continue;
      }
      report.findings.push(...indicatorFindings(path, file.text));
      const seen = new Set<Rule>();
      const emit: Emit = (key, line) => {
        if (seen.has(key)) return;
        seen.add(key);
        report.findings.push({ phase: "Automation", path, line, title: { key: `${key}Title` }, detail: { key } });
      };
      let complete = false;
      try {
        complete = workflow.test(path) ? inspectWorkflow(file.text, emit)
          : inspectScript(file.text, emit, docker.test(path), /\.psm?1$/i.test(path));
      } catch {
        // Parsing limits and invalid YAML are local to this file.
      }
      report.checks.push(complete ? { path, status: "checked" }
        : { path, status: "unavailable", reason: { key: "automationPartial" } });
    }
  }
  return report;
}
