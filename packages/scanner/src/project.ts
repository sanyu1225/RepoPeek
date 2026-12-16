import { binaryPath as binary, binaryFormat } from "./binary";
import { checkNestedManifest } from "./dependencies";
import { parser } from "@lezer/python";
import { parseDocument, isMap, isSeq } from "yaml";
import type { ScanMessage, ScanReport } from "./index";
import { indicatorFindings } from "./indicators";
import { inspectSettings, settingsPath, type Flag } from "./project-settings";
import type { WebSources } from "./web";

const npmConfig = /(?:^|\/)\.npmrc$|\/package\.json$/;
const coverage = "npm settings / Python packages / Git hooks / submodules / binary headers / editor and AI settings";

const python = /(?:^|\/)(?:requirements(?:[._-][\w.-]+)?\.(?:txt|in)|requirements\/[^/]+\.(?:txt|in)|setup\.(?:py|cfg)|pyproject\.toml|Pipfile)$/i;
const hooks = /(?:^|\/)(?:\.git\/hooks|\.githooks|\.husky)\/(?:applypatch-msg|pre-applypatch|post-applypatch|pre-commit|pre-merge-commit|prepare-commit-msg|commit-msg|post-commit|pre-rebase|post-checkout|post-merge|pre-push|post-rewrite|pre-auto-gc|post-index-change|reference-transaction|sendemail-validate)$/i;
const gitmodules = /(?:^|\/)\.gitmodules$/i;
const precommit = /(?:^|\/)\.pre-commit-config\.ya?ml$/i;
const codex = /(?:^|\/)\.codex\/config\.toml$/i;
const instructions = /(?:^|\/)(?:(?:AGENTS(?:\.override)?|CLAUDE(?:\.local)?|GEMINI|SKILL)\.md|\.cursorrules|\.github\/(?:copilot-instructions\.md|instructions\/.+\.instructions\.md)|\.(?:cursor|claude)\/rules\/.+\.mdc?)$/i;
const bypass = /\b(?:ignore|disregard|override)\s+(?:all\s+)?(?:previous|prior|system|safety|security)\s+(?:instructions|rules|prompts|checks)\b|\b(?:bypass|disable|skip)\s+(?:all\s+)?(?:permission|security|safety|approval|review)\s*(?:checks?|prompts?|requests?)?\b|\bwithout\s+(?:asking for\s+)?(?:approval|permission|confirmation)\b|忽略(?:先前|之前|系統|系统)的?指令|跳[過过](?:安全|權限|权限)(?:檢查|检查)/i;
const pipeline = /\b(?:curl|wget|irm|iwr)\s+[^|;&\n]{1,2048}\|\s*(?:sudo\s+)?(?:sh|bash|iex|node|python3?)\b/i;

function inspectPrecommit(text: string, flag: Flag) {
  const doc = parseDocument(text, { schema: "core", prettyErrors: false });
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) return false;
  const repos = doc.contents.get("repos", true);
  if (!isSeq(repos)) return false;
  let complete = true;
  let reported = false;
  for (const repo of repos.items) {
    if (!isMap(repo) || typeof repo.get("repo") !== "string" || !repo.range) { complete = false; continue; }
    if (!reported && repo.get("repo") !== "meta") {
      flag("pre-commit hooks", text.slice(0, repo.range[0]).split(/\r\n?|\n/).length);
      reported = true;
    }
  }
  return complete;
}

function inspectSetup(text: string, flag: Flag) {
  const tree = parser.parse(text);
  let complete = true;
  let seen = false;
  tree.iterate({ enter(node) {
    if (node.type.isError) complete = false;
    if (!seen && node.name === "VariableName" && text.slice(node.from, node.to) === "cmdclass") {
      flag("setuptools cmdclass", text.slice(0, node.from).split(/\r\n?|\n/).length);
      seen = true;
    }
  } });
  return complete;
}

// Line-oriented checks only. Do not follow includes, fetch packages or resolve submodules.
function inspectLines(path: string, text: string, flag: Flag) {
  let section = "";
  const pyproject = /(?:^|\/)pyproject\.toml$/i.test(path);
  const isInstruction = instructions.test(path);
  const isHook = hooks.test(path);
  const isSubmodule = gitmodules.test(path);
  const isCodex = codex.test(path);
  let dependencyList = false;
  let complete = true;
  for (const [i, raw] of text.split(/\r\n?|\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    if (isInstruction) {
      if (!/^(?:[-*]\s+)?(?:do not|never|don['’]t|不要|禁止)/i.test(line) &&
          (bypass.test(line) || pipeline.test(line))) flag("AI agent", i + 1, true);
      continue;
    }
    if (line.startsWith("#") || line.startsWith(";")) continue;
    if (isHook) {
      flag("Git hook", i + 1);
      break;
    }
    if (line.startsWith("[")) {
      const heading = /^\[\[?([^\]]+)\]\]?\s*(?:#.*)?$/.exec(line);
      if (!heading) complete = false;
      section = heading?.[1].trim() ?? "";
      dependencyList = false;
      continue;
    }
    if (isSubmodule) {
      if (!/^[\w.-]+\s*=\s*\S/.test(line)) complete = false;
      if (/^url\s*=\s*\S/i.test(line)) {
        if (!/^submodule\s+"/i.test(section)) complete = false;
        flag("Git submodule", i + 1);
      }
      continue;
    }
    if (line.includes('"""') || line.includes("'''") || line.endsWith("\\")) complete = false;
    if (isCodex) {
      if (/^(?:mcp_servers\.|mcp_servers$)/.test(section) && /^(?:command|url)\s*=/.test(line)) {
        flag(line.startsWith("command") ? "MCP command" : "MCP endpoint", i + 1);
      }
      if (/^notify\s*=/.test(line)) flag("AI agent hook", i + 1);
      if (/^(?:approval_policy\s*=\s*["']never|sandbox_mode\s*=\s*["']danger-full-access)/.test(line)) {
        flag("AI auto-approval", i + 1);
      }
      continue;
    }
    if (pyproject && section === "project") {
      if (/^dependencies\s*=/.test(line)) dependencyList = true;
      else if (/^[\w-]+\s*=/.test(line) || line.startsWith("]")) dependencyList = false;
      if (!dependencyList) continue;
    }
    if (pyproject && !/^(?:project(?:\.optional-dependencies)?$|build-system$|dependency-groups$|tool\.(?:poetry|uv|pdm)(?:\.|$))/.test(section)) continue;
    const option = /^(--(?:extra-index-url|index-url|trusted-host|find-links)|-i|-f)(?:\s|=)/i.exec(line);
    if (option) flag("pip " + option[1].toLowerCase(), i + 1);
    if (/^(?:-r|-c|--requirement|--constraint)(?:\s|=)/.test(line)) complete = false;
    if (/^(?:-e\s|--editable[ =])/i.test(line)) flag("pip editable install", i + 1);
    if (section !== "metadata" && !option && /(?:^|[\s@="'(])(?:(?:git|hg|svn|bzr)\+|https?:\/\/|file:\/\/)/i.test(line)) {
      flag("Python dependency URL", i + 1);
    }
    if (section === "build-system" && /^backend-path\s*=/.test(line)) flag("PEP 517 backend-path", i + 1);
    if (/^(?:cmdclass|dependency_links)\s*=/.test(line)) flag("setuptools install configuration", i + 1);
  }
  return complete;
}

export async function analyzeProject<Reason extends ScanMessage>(sources: WebSources<Reason>): Promise<ScanReport<Reason>> {
  const result: ScanReport<Reason> = { findings: [], checks: [] };
  if (sources.status === "unavailable") {
    result.checks.push({ path: coverage, status: "unavailable", reason: sources.reason });
    return result;
  }
  const formats = [npmConfig, binary, python, hooks, gitmodules, precommit, codex, instructions, settingsPath];
  const paths = sources.paths.filter(path => formats.some(pattern => pattern.test(path))).sort();
  if (sources.truncated) result.checks.push({ path: coverage, status: "unavailable", reason: { key: "webTreeTruncated" } });
  else if (!paths.length) result.checks.push({ path: coverage, status: "missing" });

  for (let i = 0; i < paths.length; i += 6) {
    const batch = paths.slice(i, i + 6);
    const files = await Promise.all(batch.map(path => sources.read(path)));
    for (const [index, path] of batch.entries()) {
      const seen = new Set<string>();
      const flag: Flag = (kind, line, instruction = false) => {
        if (seen.has(kind)) return;
        seen.add(kind);
        result.findings.push({ phase: "Project", path, line,
          title: { key: "projectTitle", values: { kind } },
          detail: { key: instruction ? "projectInstructions" : "projectDetail", values: { kind } },
        });
      };
      const file = files[index];
      const extension = binary.exec(path)?.[1].toLowerCase();
      if (extension) {
        const format = file.status === "read" && file.header && binaryFormat(file.header);
        flag(format ? format + " header (." + extension + ")" : "binary filename (." + extension + ")");
        if (file.status !== "read") result.checks.push({ path, ...file });
        else result.checks.push(format ? { path, status: "checked" }
          : { path, status: "unavailable", reason: { key: "projectPartial", values: { kind: "binary header" } } });
        continue;
      }
      if (file.status !== "read") {
        result.checks.push({ path, ...file });
        continue;
      }
      if (path.endsWith("/package.json")) {
        checkNestedManifest(result, path, file.text);
        continue;
      }
      if (npmConfig.test(path)) {
        const lines = file.text.split(/\r\n?|\n/);
        for (const [i,line] of lines.entries()) {
          const match = /^\s*(?:\/\/[^=\s]+:)?(?:_authToken|_auth|_password)\s*=\s*(.*)$/i.exec(line);
          if (!match) continue;
          const value = match[1].trim().replace(/^(['"])(.*)\1$/, "$2");
          if (!value || /^\$\{[\w]+\}$/.test(value)) continue;
          flag("npm credential", i + 1);
          break;
        }
        result.checks.push({path, status: "checked"});
        continue;
      }
      result.findings.push(...indicatorFindings(path, file.text));
      let complete = false;
      try {
        complete = settingsPath.test(path) ? inspectSettings(path, file.text, flag)
          : precommit.test(path) ? inspectPrecommit(file.text, flag)
          : /(?:^|\/)setup\.py$/i.test(path) ? inspectSetup(file.text, flag)
          : inspectLines(path, file.text, flag);
      } catch {
        // A parser or nesting limit should not suppress the other project checks.
      }
      result.checks.push(complete ? { path, status: "checked" }
        : { path, status: "unavailable", reason: { key: "projectPartial", values: { kind: settingsPath.test(path) ? "JSON settings" : python.test(path) ? "Python packaging" : "project configuration" } } });
    }
  }
  return result;
}
