import { indicatorFindings } from "./indicators";
import { name, qualified, secretKey, sensitive } from "./source-signals";
import { sourceFlows } from "./source-flow";
import { parse } from "@babel/parser";
import type { ScanMessage, ScanReport } from "./index";
import { call, children, identifier, literal, node, type Node } from "./syntax";
import type { WebSources } from "./web";

const supported = /\.(?:[cm]?[jt]s|[jt]sx|m?js\.download)$/i;
const coverage = "JS / JSX / TS / TSX / CJS / MJS / CTS / MTS";
const reads = new Set(["readFile", "readFileSync", "readdir", "readdirSync", "createReadStream", "copyFile", "copyFileSync"]);
const network = new Set(["fetch", "axios", "axios.get", "axios.post", "axios.put", "axios.request",
  "http.get", "https.get", "http.request", "https.request", "WebSocket"]);
const execution = new Set(["eval", "Function", "exec", "execSync", "execFile", "execFileSync", "spawn", "spawnSync", "runInNewContext", "runInThisContext"]);

type Signal = "file" | "env" | "escapes" | "names" | "decode" | "network" | "execution";
type Signals = Partial<Record<Signal, number>>;

function inspect(root: Node): Signals {
  const signals: Signals = {};
  const secretKeys = new Set<string>();
  const hexNames = new Set<string>();
  const pending = [root];
  while (pending.length) {
    const n = pending.pop()!;
    for (const child of children(n)) pending.push(child);
    const line = n.loc?.start.line ?? 1;
    function mark(key: Signal) {
      signals[key] = Math.min(signals[key] ?? Infinity, line);
    }
    const id = identifier(n);
    if (id && /^_0x[\da-f]{4,}$/i.test(id)) {
      hexNames.add(id);
      if (hexNames.size >= 4) mark("names");
    }
    if (n.type === "StringLiteral") {
      const raw = (n.extra as { raw?: string })?.raw;
      if (raw && /(?:\\(?:x[\da-f]{2}|u[\da-f]{4})){12}/i.test(raw)) mark("escapes");
    }
    if (n.type === "MemberExpression" || n.type === "OptionalMemberExpression") {
      if (qualified(n.object) === "process.env" && secretKey.test(name(n))) {
        secretKeys.add(name(n));
        if (secretKeys.size >= 2 || /PRIVATE_KEY|MNEMONIC|SEED_PHRASE/i.test(name(n))) mark("env");
      }
    }
    if (n.type === "SpreadElement" && qualified(n.argument) === "process.env") mark("env");
    if (!call(n) && n.type !== "NewExpression") continue;
    const callee = qualified(n.callee);
    const method = name(n.callee);
    const args = Array.isArray(n.arguments) ? n.arguments : [];
    if (reads.has(method) && sensitive(args[0])) mark("file");
    if (["Object.entries", "Object.values", "JSON.stringify"].includes(callee) &&
        qualified(args[0]) === "process.env") mark("env");
    if (network.has(callee)) mark("network");
    // RegExp.exec is common in decoders. Only accept recognizable process receivers for .exec.
    if (execution.has(method) && (method !== "exec" || identifier(n.callee) === "exec" ||
        callee === "child_process.exec" || callee === "childProcess.exec")) mark("execution");
    if (callee === "atob" || callee === "String.fromCharCode" && args.length >= 12 ||
        callee === "Buffer.from" && ["base64", "hex"].includes(String(literal(args[1])))) mark("decode");
  }
  return signals;
}

function findings(path: string, s: Signals): ScanReport["findings"] {
  const result: ScanReport["findings"] = [];
  const base = { phase: "Source" as const, path };
  const obscure = s.escapes ?? s.names ?? (s.execution ? s.decode : undefined);
  const sensitiveLine = s.file ?? s.env;
  // Report co-occurrence once per file. It does not establish a data flow.
  if (s.network && sensitiveLine) {
    result.push({ ...base, line: sensitiveLine, title: { key: "sourceCombinedTitle" },
      detail: { key: "sourceNetwork", values: { access: sensitiveLine, network: s.network } } });
  } else if (s.file) {
    result.push({ ...base, line: s.file, title: { key: "sourceSensitiveTitle" }, detail: { key: "sourceSensitive" } });
  } else if (s.env && (obscure || s.execution)) {
    result.push({ ...base, line: s.env, title: { key: "sourceEnvironmentTitle" }, detail: { key: "sourceEnvironment" } });
  }
  if (obscure && s.execution) {
    result.push({ ...base, line: obscure, title: { key: "sourceCombinedTitle" },
      detail: { key: "sourceExecution", values: { encoding: obscure, execution: s.execution } } });
  } else if (obscure) {
    result.push({ ...base, line: obscure, title: { key: "sourceObfuscatedTitle" },
      detail: { key: s.escapes ? "sourceEscapes" : "sourceNames" } });
  }
  return result;
}

export async function analyzeSource<Reason extends ScanMessage>(
  sources: WebSources<Reason>,
  reuseClean?: (path: string) => boolean,
): Promise<ScanReport<Reason>> {
  const result: ScanReport<Reason> = { findings: [], checks: [] };
  if (sources.status === "unavailable") {
    result.checks.push({ path: coverage, status: "unavailable", reason: sources.reason });
    return result;
  }
  const paths = sources.paths.filter(path => supported.test(path)).sort();
  const flows = sourceFlows(new Set(paths));
  if (sources.truncated) {
    result.checks.push({ path: coverage, status: "unavailable", reason: { key: "webTreeTruncated" } });
  } else if (!paths.length) {
    result.checks.push({ path: coverage, status: "missing" });
  }
  for (let i = 0; i < paths.length; i += 6) {
    const batch = paths.slice(i, i + 6);
    const files = await Promise.all(batch.map(path => sources.read(path)));
    for (const [index, path] of batch.entries()) {
      const file = files[index];
      if (file.status !== "read") {
        result.checks.push({ path, ...file });
        continue;
      }
      // A change in an imported file may affect even an unchanged consumer.
      // Only skip independent rules. Collect flow facts for every readable file.
      const reused = reuseClean?.(path);
      if (!reused) result.findings.push(...indicatorFindings(path, file.text));
      try {
        const ast = parse(file.text, {
          sourceType: "unambiguous", allowReturnOutsideFunction: true, attachComment: false,
          plugins: /\.[cm]?ts$/i.test(path)
            ? [["typescript", { dts: /\.d\.[cm]?ts$/i.test(path) }]]
            : /\.tsx$/i.test(path) ? ["typescript", "jsx"] : ["jsx"],
        });
        const root = ast.program as unknown as Node;
        if (!reused) result.findings.push(...findings(path, inspect(root)));
        flows.collect(path, root);
        result.checks.push({ path, status: "checked" });
      } catch {
        result.checks.push({ path, status: "unavailable", reason: { key: "sourceParse" } });
      }
    }
  }
  flows.finish(result);
  return result;
}
