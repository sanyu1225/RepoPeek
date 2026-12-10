import { parse, type ParserPlugin } from "@babel/parser";
import { parse as parseHtml, type DefaultTreeAdapterTypes } from "parse5";
import type { FileResult, ScanMessage, ScanReport } from "./index";

type SyntaxNode = {
  type: string;
  loc?: { start: { line: number } };
  [property: string]: unknown;
};

const sourceSuffix = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const maxSources = 18;
const maxDepth = 6;
const maxScripts = 24;
const maxImports = 24;

function isNode(value: unknown): value is SyntaxNode {
  return typeof value === "object" && value !== null &&
    "type" in value && typeof value.type === "string";
}

function identifier(value: unknown, name: string) {
  return isNode(value) && value.type === "Identifier" && value.name === name;
}

function stringLiteral(value: unknown) {
  return isNode(value) && value.type === "Literal" && typeof value.value === "string"
    ? value.value
    : undefined;
}

function inspectSource(text: string, path: string) {
  const plugins: ParserPlugin[] = ["estree"];
  if (/\.[cm]?tsx?$/.test(path)) plugins.push("typescript");
  if (/\.(?:js|jsx|tsx)$/.test(path)) plugins.push("jsx");
  let root: unknown;
  try {
    root = parse(text, {
      sourceType: "unambiguous",
      createImportExpressions: true,
      attachComment: false,
      plugins,
    }).program;
  } catch {
    return undefined;
  }
  if (!isNode(root)) return undefined;

  const imports: { specifier: string; commonJS: boolean }[] = [];
  let dynamic = false;
  let network = false;
  let evaluation: number | undefined;
  let subprocess: number | undefined;
  const nodes = [root];
  while (nodes.length) {
    const node = nodes.pop()!;
    const call = node.type === "CallExpression";
    const commonJS = call && identifier(node.callee, "require");
    const args = Array.isArray(node.arguments) ? node.arguments : [];
    const usesModule = commonJS || ["ImportDeclaration", "ImportExpression", "ExportAllDeclaration", "ExportNamedDeclaration"].includes(node.type);
    if (usesModule) {
      const specifier = stringLiteral(commonJS ? args[0] : node.source);
      if (specifier?.startsWith(".") && node.importKind !== "type" && node.exportKind !== "type") {
        imports.push({ specifier, commonJS });
      }
      if (specifier === "child_process" || specifier === "node:child_process") {
        subprocess = Math.min(subprocess ?? Infinity, node.loc?.start.line ?? Infinity);
      }
      if (specifier === undefined && (commonJS || node.type === "ImportExpression")) dynamic = true;
    }
    if (call && identifier(node.callee, "fetch")) network = true;
    if ((call && identifier(node.callee, "eval")) ||
        ((call || node.type === "NewExpression") && identifier(node.callee, "Function"))) {
      evaluation = Math.min(evaluation ?? Infinity, node.loc?.start.line ?? Infinity);
    }
    for (const value of Object.values(node)) {
      if (isNode(value)) nodes.push(value);
      if (Array.isArray(value)) {
        for (const child of value) if (isNode(child)) nodes.push(child);
      }
    }
  }
  return { imports, dynamic, evaluation: network ? evaluation : undefined, subprocess: network ? subprocess : undefined };
}

function localPath(specifier: string, importer = "") {
  // Only plain repository-relative paths are accepted. Never interpret a source string as a URL.
  if (!/^[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*$/i.test(specifier)) return undefined;
  const segments = importer.split("/").slice(0, -1);
  for (const segment of specifier.split("/")) {
    if (segment === ".") continue;
    if (segment === "..") {
      if (!segments.length) return undefined;
      segments.pop();
    } else {
      if (segment === ".git" || segment === "node_modules") return undefined;
      segments.push(segment);
    }
  }
  return segments.length ? segments.join("/") : undefined;
}

function htmlEntryPoints(text: string) {
  const scripts: string[] = [];
  const nodes: DefaultTreeAdapterTypes.Node[] = [parseHtml(text, { scriptingEnabled: true })];
  while (nodes.length && scripts.length < maxImports) {
    const node = nodes.pop()!;
    if ("tagName" in node && node.tagName === "script" &&
        node.attrs.some(attr => attr.name === "type" && attr.value.toLowerCase() === "module")) {
      const src = node.attrs.find(attr => attr.name === "src")?.value;
      if (src) scripts.push(src);
    }
    if ("childNodes" in node) {
      for (let index = node.childNodes.length - 1; index >= 0; index--) nodes.push(node.childNodes[index]);
    }
  }
  return scripts;
}

export async function analyzeLaunch<Reason extends ScanMessage>(
  manifest: FileResult<Reason> | undefined,
  read: (path: string) => Promise<FileResult<Reason>>,
): Promise<ScanReport<Reason>> {
  const report: ScanReport<Reason> = { findings: [], checks: [] };
  if (manifest?.status !== "read") return report;

  let scripts: Record<string, unknown>;
  try {
    const config = JSON.parse(manifest.text.replace(/^\uFEFF/, ""));
    if (!config || typeof config !== "object" || Array.isArray(config)) return report;
    if (config.scripts !== undefined && (!config.scripts || typeof config.scripts !== "object" || Array.isArray(config.scripts))) return report;
    scripts = config.scripts ?? {};
  } catch {
    return report;
  }

  const installation = new Set(["preinstall", "install", "postinstall", "prepublish", "preprepare", "prepare", "postprepare"]);
  const entries = new Map(Object.entries(scripts).filter(([name]) => !installation.has(name)));
  const reads = new Map<string, FileResult<Reason>>();
  const problems = new Map<string, ScanReport<Reason>["checks"][number]>();
  const inspected = new Set<string>();

  function incomplete(path: string, reason: NonNullable<ScanReport<Reason>["checks"][number]["reason"]>) {
    problems.set(path, { path, status: "unavailable", reason });
  }

  async function readCached(path: string) {
    const cached = reads.get(path);
    if (cached) return cached;
    if (reads.size >= maxSources) {
      incomplete(path, { key: "launchLimit" });
      return undefined;
    }
    const file = await read(path);
    reads.set(path, file);
    return file;
  }

  async function visit(path: string, chain: string[], depth: number, commonJS: boolean, optional = false, bundled = false): Promise<void> {
    if (depth > maxDepth) {
      incomplete(path, { key: "launchLimit" });
      return;
    }
    if (chain.includes(path)) return;

    const candidates = sourceSuffix.test(path) ? [path] :
      !/(?:\.[a-z0-9]+)$/i.test(path) && (commonJS || bundled)
        ? bundled
          ? [`${path}.js`, `${path}.ts`, `${path}.tsx`, `${path}.jsx`, `${path}/index.js`, `${path}/index.ts`]
          : [`${path}.js`, `${path}/index.js`]
        : [];
    if (!candidates.length) {
      incomplete(path, { key: "launchUnsupported" });
      return;
    }

    for (const candidate of candidates) {
      if (chain.includes(candidate)) return;
      const file = await readCached(candidate);
      if (!file) return;
      if (file.status === "missing") continue;
      if (file.status === "unavailable") {
        incomplete(candidate, file.reason);
        return;
      }
      const evidenceChain = [...chain, candidate];
      const source = inspectSource(file.text, candidate);
      if (!source) {
        incomplete(candidate, { key: "launchParse" });
        return;
      }
      if (!inspected.has(candidate)) {
        inspected.add(candidate);
        if (source.evaluation !== undefined) report.findings.push({
          phase: "Run", path: candidate, line: source.evaluation, chain: evidenceChain,
          title: { key: "launchEvalTitle" }, detail: { key: "launchEval" },
        });
        if (source.subprocess !== undefined) report.findings.push({
          phase: "Run", path: candidate, line: source.subprocess, chain: evidenceChain,
          title: { key: "launchProcessTitle" }, detail: { key: "launchProcess" },
        });
        if (source.dynamic) incomplete(candidate, { key: "launchDynamic" });
        if (source.imports.length > maxImports) incomplete(candidate, { key: "launchLimit" });
        for (const dependency of source.imports.slice(0, maxImports)) {
          const target = localPath(dependency.specifier, candidate);
          if (target) await visit(target, evidenceChain, depth + 1, dependency.commonJS, false, bundled);
          else incomplete(dependency.specifier, { key: "launchUnsupported" });
        }
      }
      return;
    }
    if (!optional) incomplete(path, { key: "launchMissing" });
  }

  async function scanFramework(framework: "vite" | "next", chain: string[]) {
    const label = chain[chain.length - 1];
    incomplete(label, { key: "launchFrameworkCoverage" });
    const configs = framework === "vite"
      ? ["vite.config.js", "vite.config.ts", "vite.config.mjs", "vite.config.mts", "vite.config.cjs", "vite.config.cts"]
      : ["next.config.js", "next.config.mjs", "next.config.ts"];
    for (const path of configs) await visit(path, chain, 0, false, true, true);

    if (framework === "vite") {
      const entry = "index.html";
      const file = await readCached(entry);
      if (file?.status === "read") {
        inspected.add(entry);
        for (const src of htmlEntryPoints(file.text)) {
          const target = !src.startsWith("//") && localPath(src.replace(/^\//, ""), entry);
          if (target) await visit(target, [...chain, entry], 0, false, false, true);
          else incomplete(entry, { key: "launchFrameworkCoverage" });
        }
      } else if (file?.status === "unavailable") {
        incomplete(entry, file.reason);
      } else if (file?.status === "missing") {
        incomplete(entry, { key: "launchMissing" });
      }
      return;
    }

    // Conventional root routes only. Custom routing and generated entry points are reported as outside coverage.
    for (const prefix of ["", "src/"]) {
      for (const entry of ["app/layout", "app/page", "pages/index"]) {
        for (const extension of ["tsx", "js"]) {
          await visit(`${prefix}${entry}.${extension}`, chain, 0, false, true, true);
        }
      }
    }
  }

  async function run(name: string, chain: string[] = []) {
    const label = `npm run ${name}`;
    if (chain.includes(label) || chain.length > maxDepth) {
      incomplete(label, { key: "launchLimit" });
      return;
    }
    const script = entries.get(name);
    if (typeof script !== "string") {
      incomplete(label, { key: "launchUnsupported" });
      return;
    }
    const alias = /^npm\s+run(?:-script)?\s+([\w:.-]+)$/.exec(script.trim());
    if (alias) {
      await run(alias[1], [...chain, label]);
      return;
    }
    const framework = /^(?:vite(?:\s+(?:dev|serve))?|next\s+dev)$/.exec(script.trim());
    if (framework) {
      await scanFramework(framework[0].startsWith("vite") ? "vite" : "next", [...chain, label]);
      return;
    }
    const entry = /^node\s+(?:"([^"]+)"|'([^']+)'|([\w./-]+))(?:\s+[\w./-]+)*$/.exec(script.trim());
    const specifier = entry && (entry[1] ?? entry[2] ?? entry[3]);
    const target = specifier && !specifier.startsWith("-") && localPath(specifier);
    if (!target) {
      incomplete(label, { key: "launchUnsupported" });
      return;
    }
    await visit(target, [...chain, label], 0, true);
  }

  // Check common launch entries first so large script lists don't exhaust the budget ahead of them.
  const names = [...new Set(["start", "dev", "test", "build", ...entries.keys()])].filter(name => entries.has(name));
  for (const name of names.slice(0, maxScripts)) await run(name);
  if (!entries.has("start")) await visit("server.js", ["npm start"], 0, false, true);
  if (names.length > maxScripts) incomplete("package.json", { key: "launchLimit" });
  for (const path of inspected) if (!problems.has(path)) report.checks.push({ path, status: "checked" });
  report.checks.push(...problems.values());
  return report;
}
