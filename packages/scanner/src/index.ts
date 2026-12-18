import { parse, parseTree, type JSONPath, type Node, type ParseError } from "jsonc-parser";

export type ScanMessage<Key extends string = string> = {
  key: Key;
  values?: Record<string, string | number>;
};

export type FileResult<Reason extends ScanMessage = ScanMessage> =
  | { status: "read"; text: string; header?: Uint8Array }
  | { status: "missing" }
  | { status: "unavailable"; reason: Reason };

type RuleMessage = ScanMessage<
  "installScript" | "automaticTask" | "taskPipe" | "unnamedTask" | "hostCommand" |
  "containerCommand" | "noFileResult" | "invalidJson" | "invalidJsonc" | "invalidFields" |
  "launchLimit" | "launchFrameworkCoverage" | "launchUnsupported" | "launchParse" | "launchDynamic" | "launchMissing" |
  "launchEvalTitle" | "launchEval" | "launchResponseEvalTitle" | "launchResponseEval" | "launchProcessTitle" | "launchProcess" |
  "terminalProfileTitle" | "terminalProfileCommand" | "terminalDefaultCommand" |
  "processCallTitle" | "processCall" | "processCrossCall" | "processCrossImport" |
  "shellPipeTitle" | "shellPipe" | "launchShellPartial" | "launchCrossTitle" | "launchCross" |
  "registryIntegrity" | "dependencyLock" | "dependencyCoverage" | "dependencyArchive" | "dependencyPartial" |
  "dependencyAdvisoryTitle" | "dependencyAdvisoryExact" | "dependencyAdvisoryRange" | "dependencyAdvisoryLocked" | "dependencyAdvisoryUnresolved" |
  "dependencyAdvisoryArchiveSkipped" | "dependencyAdvisoryCoverage" |
  "clipboardTitle" | "clipboardOverwrite" | "webScriptUnsupported" | "webScriptParse" | "webTreeTruncated" |
  "sourceFlowTitle" | "sourceFlow" | "sourceDecodeTitle" | "sourceDecode" | "sourceFlowPartial" |
  "readmePipeTitle" | "readmePipe" | "readmeEncodedTitle" | "readmeEncoded" |
  "sourceIndicatorTitle" | "sourceIndicator" | "sourceParse" | "sourceSensitiveTitle" | "sourceSensitive" | "sourceEnvironmentTitle" | "sourceEnvironment" |
  "sourceObfuscatedTitle" | "sourceEscapes" | "sourceNames" |
  "sourceCombinedTitle" | "sourceNetwork" | "sourceExecution" |
  "automationPipeTitle" | "automationPipe" | "automationEncodedTitle" | "automationEncoded" |
  "automationPersistenceTitle" | "automationPersistence" | "automationWorkflowTitle" | "automationWorkflow" |
  "automationPartial" | "pythonDynamicTitle" | "pythonDynamic" | "dependencyBudget" |
  "projectTitle" | "projectDetail" | "projectPartial" | "projectInstructions" |
  "pythonSecret" | "pythonSecretTitle" | "pythonPartial" | "pythonUnsafeLoadTitle" | "pythonUnsafeLoad" | "pythonParse"
>;

type Finding = {
  phase: "Editor" | "Install" | "Container" | "Run" | "Dependency" | "Web" | "Python" | "Source" | "Automation" | "Project";
  title: string | RuleMessage;
  path: string;
  line?: number;
  chain?: string[];
  origin?: { path: string; line: number };
  dependency?: { name: string; version: string };
  advisory?: { id: string; url: string };
  detail: RuleMessage;
};

export type ScanReport<Reason extends ScanMessage = ScanMessage> = {
  findings: Finding[];
  checks: {
    path: string;
    status: "checked" | "missing" | "unavailable";
    reason?: RuleMessage | Reason;
  }[];
};

export type Priority = "high" | "review" | "info";

// Priority guides human review. Never infer trust from the number of matches.
export function findingPriority(finding: Finding): Priority {
  switch (finding.detail.key) {
    case "launchResponseEval":
    case "shellPipe":
    case "taskPipe":
    case "pythonSecret":
    case "pythonDynamic":
    case "automationPipe":
    case "dependencyAdvisoryExact":
    case "dependencyAdvisoryLocked":
    case "sourceFlow":
    case "sourceDecode":
      return "high";
    case "readmePipe":
    case "installScript":
    case "containerCommand":
    case "sourceEscapes":
    case "sourceNames":
      return "info";
    default:
      return "review";
  }
}

export function prioritize(findings: Finding[]) {
  const groups: Record<Priority, Finding[]> = { high: [], review: [], info: [] };
  for (const finding of findings) groups[findingPriority(finding)].push(finding);
  return {
    priority: groups.high.length ? "high" : groups.review.length ? "review" : groups.info.length ? "info" : "none",
    counts: { high: groups.high.length, review: groups.review.length, info: groups.info.length },
    ordered: [...groups.high, ...groups.review, ...groups.info],
  } as const;
}

type Config = Record<string, unknown>;
type Inspection = {
  findings: (Finding & { settingPath: JSONPath })[];
  invalid: string[];
};

const packagePath = "package.json";
const tasksPath = ".vscode/tasks.json";
const settingsPath = ".vscode/settings.json";
const containerPaths = [".devcontainer/devcontainer.json", ".devcontainer.json"];
const inspectors = {
  [packagePath]: installFindings,
  [tasksPath]: editorFindings,
  [settingsPath]: terminalFindings,
  [containerPaths[0]]: containerFindings,
  [containerPaths[1]]: containerFindings,
};

export const installHooks = [
  "preinstall",
  "install",
  "postinstall",
  "prepublish",
  "preprepare",
  "prepare",
  "postprepare",
] as const;

const containerHooks = [
  "initializeCommand",
  "onCreateCommand",
  "updateContentCommand",
  "postCreateCommand",
  "postStartCommand",
  "postAttachCommand",
];

function isConfig(value: unknown): value is Config {
  return typeof value === "object" && value !== null &&
    Object.getPrototypeOf(value) === Object.prototype;
}

function ownValue(config: Config, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(config, key) ? config[key] : undefined;
}

function parseConfig(text: string, path: string): Config | undefined {
  const source = text.replace(/^\uFEFF/, "");
  try {
    const errors: ParseError[] = [];
    const value: unknown = path === packagePath
      ? JSON.parse(source)
      : parse(source, errors, { allowTrailingComma: true });
    return errors.length === 0 && isConfig(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function sourceLocations(source: string, path: string) {
  const errors: ParseError[] = [];
  let root: Node | undefined;
  try {
    root = parseTree(source, errors, {
      allowTrailingComma: path !== packagePath,
      disallowComments: path === packagePath,
    });
  } catch {
    return undefined;
  }
  if (!root || errors.length > 0) return undefined;

  const lineStarts = [0];
  for (const breakMatch of source.matchAll(/\r\n|\n|\r/g)) {
    lineStarts.push(breakMatch.index + breakMatch[0].length);
  }

  return { root, lineStarts };
}

function settingOffset(root: Node, settingPath: JSONPath): number | undefined {
  let node = root;
  let offset = root.offset;
  for (const key of settingPath) {
    if (typeof key === "number") {
      const item = node.type === "array" ? node.children?.[key] : undefined;
      if (!item) return undefined;
      node = item;
      offset = item.offset;
      continue;
    }

    if (node.type !== "object") return undefined;
    let property: Node | undefined;
    // The config parser uses the last occurrence when an object repeats a key.
    for (const candidate of node.children ?? []) {
      if (candidate.children?.[0]?.value === key) property = candidate;
    }
    const value = property?.children?.[1];
    if (!property || !value) return undefined;
    node = value;
    offset = property.offset;
  }
  return offset;
}

function settingLine(locations: ReturnType<typeof sourceLocations>, settingPath: JSONPath): number | undefined {
  if (!locations) return undefined;
  const offset = settingOffset(locations.root, settingPath);
  if (offset === undefined) return undefined;

  const { lineStarts } = locations;
  let low = 0;
  let high = lineStarts.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (lineStarts[mid] <= offset) low = mid + 1;
    else high = mid;
  }
  return low;
}

function installFindings(config: Config, path: string): Inspection {
  const findings: Inspection["findings"] = [];
  const invalid: string[] = [];
  const scripts = ownValue(config, "scripts");
  if (scripts === undefined) return { findings, invalid };
  if (!isConfig(scripts)) return { findings, invalid: ["scripts"] };

  for (const hook of installHooks) {
    const script = ownValue(scripts, hook);
    if (script === undefined) continue;
    if (typeof script !== "string") {
      invalid.push(`scripts.${hook}`);
    } else if (script.trim()) {
      findings.push({
        phase: "Install",
        title: `npm ${hook}`,
        path,
        settingPath: ["scripts", hook],
        detail: { key: "installScript", values: { script } },
      });
    }
  }
  return { findings, invalid };
}

function editorFindings(config: Config, path: string): Inspection {
  const findings: Inspection["findings"] = [];
  const invalid: string[] = [];
  const tasks = ownValue(config, "tasks");
  if (tasks === undefined) return { findings, invalid };
  if (!Array.isArray(tasks)) return { findings, invalid: ["tasks"] };

  for (const [index, task] of tasks.entries()) {
    const taskPath = `tasks[${index}]`;
    if (!isConfig(task)) {
      invalid.push(taskPath);
      continue;
    }
    const runOptions = ownValue(task, "runOptions");
    if (runOptions === undefined) continue;
    if (!isConfig(runOptions)) {
      invalid.push(`${taskPath}.runOptions`);
      continue;
    }
    const runOn = ownValue(runOptions, "runOn");
    if (runOn !== undefined && typeof runOn !== "string") {
      invalid.push(`${taskPath}.runOptions.runOn`);
      continue;
    }
    if (runOn === "folderOpen") {
      const command = ownValue(task, "command");
      const args = ownValue(task, "args");
      const script = typeof command === "string" && /^(?:sh|bash|\/bin\/(?:ba)?sh)$/.test(command) &&
        Array.isArray(args) && args[0] === "-c" ? args[1] : command;
      const pipe = typeof script === "string" && /^\s*(?:curl|wget)\s+[^|;&"'\n]+\|\s*(?:\/bin\/)?(?:ba)?sh(?:\s|$)/.test(script) &&
        (ownValue(task, "type") !== "process" || script !== command);
      const taskLabel = ownValue(task, "label");
      const label = typeof taskLabel === "string" && taskLabel.trim()
        ? taskLabel
        : { key: "unnamedTask" as const, values: { index: index + 1 } };
      findings.push({
        phase: "Editor",
        title: label,
        path,
        settingPath: pipe ? ["tasks", index, ...(script === command ? ["command"] : ["args", 1])] : ["tasks", index, "runOptions", "runOn"],
        detail: { key: pipe ? "taskPipe" : "automaticTask" },
      });
    }
  }
  return { findings, invalid };
}

const terminalPlatforms = {
  windows: "Windows",
  osx: "macOS",
  linux: "Linux",
} as const;

function terminalCommandFlag(args: string | string[]): string | undefined {
  // VS Code accepts a string on Windows as well as a list of individual arguments.
  const tokens = typeof args === "string" ? args.trim().split(/\s+/) : args;
  for (const [index, token] of tokens.entries()) {
    if (token === "--") break;
    const flag = token.split("=", 1)[0];
    const commandFlag = /^-(?:[eiluvx]*c|c[eiluvx]*|command(?:withargs)?|encodedcommand|enc)$/i.test(flag) ||
      /^\/[ck]$/i.test(flag);
    if (commandFlag && (token.includes("=") || tokens.slice(index + 1).some(argument => argument.trim()))) {
      return flag;
    }
  }
  return undefined;
}

function terminalFindings(config: Config, path: string): Inspection {
  const findings: Inspection["findings"] = [];
  const invalid: string[] = [];

  for (const [platform, label] of Object.entries(terminalPlatforms)) {
    const profilesKey = `terminal.integrated.profiles.${platform}`;
    const defaultKey = `terminal.integrated.defaultProfile.${platform}`;
    const profiles = ownValue(config, profilesKey);
    const defaultProfile = ownValue(config, defaultKey);

    if (defaultProfile != null && typeof defaultProfile !== "string") invalid.push(defaultKey);
    if (profiles == null) continue;
    if (!isConfig(profiles)) {
      invalid.push(profilesKey);
      continue;
    }

    for (const [name, profile] of Object.entries(profiles)) {
      if (profile === null) continue; // null disables a profile.
      if (!isConfig(profile)) {
        invalid.push(`${profilesKey}.${name}`);
        continue;
      }
      const args = ownValue(profile, "args");
      if (args === undefined) continue;
      if (typeof args !== "string" &&
          !(Array.isArray(args) && args.every(argument => typeof argument === "string"))) {
        invalid.push(`${profilesKey}.${name}.args`);
        continue;
      }

      const flag = terminalCommandFlag(args);
      if (!flag) continue;

      findings.push({
        phase: "Editor",
        title: { key: "terminalProfileTitle", values: { platform: label, name } },
        path,
        settingPath: [profilesKey, name, "args"],
        detail: {
          key: defaultProfile === name ? "terminalDefaultCommand" : "terminalProfileCommand",
          values: { flag },
        },
      });
    }
  }
  return { findings, invalid };
}

function isCommand(value: unknown): value is string | string[] {
  return (typeof value === "string" && value.trim().length > 0) ||
    (Array.isArray(value) && value.length > 0 &&
      typeof value[0] === "string" && value[0].trim().length > 0 &&
      value.every((part: unknown) => typeof part === "string"));
}

function describeCommand(value: string | string[]): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function containerFindings(config: Config, path: string): Inspection {
  const findings: Inspection["findings"] = [];
  const invalid: string[] = [];
  for (const hook of containerHooks) {
    const value = ownValue(config, hook);
    if (value === undefined) continue;
    const key = hook === "initializeCommand" ? "hostCommand" : "containerCommand";

    if (isCommand(value)) {
      findings.push({
        phase: "Container",
        title: hook,
        path,
        settingPath: [hook],
        detail: { key, values: { command: describeCommand(value) } },
      });
    } else if (isConfig(value)) {
      for (const [name, command] of Object.entries(value)) {
        if (!isCommand(command)) {
          invalid.push(`${hook}.${name}`);
          continue;
        }
        findings.push({
          phase: "Container",
          title: `${hook} · ${name}`,
          path,
          settingPath: [hook, name],
          detail: { key, values: { command: describeCommand(command) } },
        });
      }
    } else {
      invalid.push(hook);
    }
  }
  return { findings, invalid };
}

export function analyze<Reason extends ScanMessage>(files: Record<string, FileResult<Reason>>): ScanReport<Reason> {
  const report: ScanReport<Reason> = { findings: [], checks: [] };

  for (const [path, inspect] of Object.entries(inspectors)) {
    const file = files[path];
    if (!file) {
      report.checks.push({ path, status: "unavailable", reason: { key: "noFileResult" } });
      continue;
    }
    if (file.status === "missing") {
      report.checks.push({ path, status: "missing" });
      continue;
    }
    if (file.status === "unavailable") {
      report.checks.push({ path, status: "unavailable", reason: file.reason });
      continue;
    }

    const config = parseConfig(file.text, path);
    if (!config) {
      report.checks.push({
        path,
        status: "unavailable",
        reason: { key: path === packagePath ? "invalidJson" : "invalidJsonc" },
      });
      continue;
    }

    const { findings, invalid } = inspect(config, path);
    if (findings.length > 0) {
      const locations = sourceLocations(file.text.replace(/^\uFEFF/, ""), path);
      for (const { settingPath, ...finding } of findings) {
        const line = settingLine(locations, settingPath);
        report.findings.push(line === undefined ? finding : { ...finding, line });
      }
    }
    report.checks.push(invalid.length > 0
      ? { path, status: "unavailable", reason: { key: "invalidFields", values: { fields: invalid.join(", ") } } }
      : { path, status: "checked" });
  }

  return report;
}

export const exampleFiles = {
  [packagePath]: {
    status: "read",
    text: JSON.stringify({ scripts: { postinstall: "echo example install" } }),
  },
  [tasksPath]: {
    status: "read",
    text: JSON.stringify({
      tasks: [{
        type: "shell",
        command: "echo hello",
        runOptions: { runOn: "folderOpen" },
      }],
    }),
  },
  [settingsPath]: { status: "missing" },
  [containerPaths[0]]: {
    status: "read",
    text: JSON.stringify({ postCreateCommand: ["echo", "example container setup"] }),
  },
  [containerPaths[1]]: { status: "missing" },
} satisfies Record<string, FileResult>;

// Discard command bodies entirely. Individual shell arguments can contain
// credentials even if neither a recognizable token nor a flag is present.
export function redactReport<R extends ScanMessage>(report: ScanReport<R>): ScanReport<R> {
  const clean = (text: string) =>
    text.length > 2048 || /(?:[?&]|\b)(?:[\w-]*(?:token|password|secret|api[_-]?key|authorization)|auth)\s*[:=]|\bbearer\s+|:\/\/[^/\s]+@|(?:gh[pousr]_|github_pat_|npm_|sk-|AKIA)[\w-]{12,}/i.test(text)
      ? "[redacted]" : text;

  function message<T extends ScanMessage>(input: T): T {
    if (!input.values) return input;
    const values = Object.fromEntries(Object.entries(input.values).map(([key, value]) =>
      [key, key === "command" || key === "script" ? "[redacted]" : typeof value === "string" ? clean(value) : value]));
    return { ...input, values };
  }
  return {
    findings: report.findings.map(f => ({
      ...f, path: clean(f.path), title: typeof f.title === "string" ? clean(f.title) : message(f.title),
      detail: message(f.detail), chain: f.chain?.map(clean),
      origin: f.origin && { ...f.origin, path: clean(f.origin.path) },
    })),
    checks: report.checks.map(c => ({ ...c, path: clean(c.path), reason: c.reason && message(c.reason) })),
  };
}
