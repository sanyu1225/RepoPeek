import { parse, type ParserPlugin } from "@babel/parser";
import { parse as parseHtml, type DefaultTreeAdapterTypes } from "parse5";
import { installHooks, type FileResult, type ScanMessage, type ScanReport } from "./index";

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
const craEntryExtensions = ["web.mjs", "mjs", "web.js", "js", "web.ts", "ts", "web.tsx", "tsx", "json", "web.jsx", "jsx"];

type ScriptPhase = "Install" | "Run";
type Evidence = { path: string; line: number; chain: string[] };
type Trace = {
  phase: ScriptPhase;
  chain: string[];
  signals: { network?: Evidence; evaluation?: Evidence; subprocess?: Evidence; processCalls?: (Evidence & { api: ProcessApi })[] };
};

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

type ProcessApi = "spawn" | "exec";
type ModuleKind = "http" | "child_process" | "axios";
type Binding = ModuleKind | ProcessApi | "httpMethod" | "axiosMethod" | "axiosNamespace" | "local";
type Scope = { parent?: Scope; bindings: Map<string, { kind: Binding; immutable: boolean }>; functionScope?: boolean };
const axiosMethods = new Set(["request", "get", "delete", "head", "options", "post", "put", "patch", "postForm", "putForm", "patchForm"]);

function lookup(scope: Scope | undefined, name: unknown, onlyImmutable = false): Binding | undefined {
  if (typeof name !== "string") return;
  while (scope) {
    const binding = scope.bindings.get(name);
    if (binding) return onlyImmutable && !binding.immutable ? undefined : binding.kind;
    scope = scope.parent;
  }
}

function bind(scope: Scope, pattern: unknown, kind: Binding = "local", immutable = false) {
  if (!isNode(pattern)) return;
  if (pattern.type === "Identifier" && typeof pattern.name === "string") scope.bindings.set(pattern.name, { kind, immutable });
  if (pattern.type === "AssignmentPattern") bind(scope, pattern.left, kind, immutable);
  if (pattern.type === "RestElement") bind(scope, pattern.argument);
  if (pattern.type === "ArrayPattern" && Array.isArray(pattern.elements))
    for (const element of pattern.elements) bind(scope, element);
  if (pattern.type === "ObjectPattern" && Array.isArray(pattern.properties))
    for (const prop of pattern.properties) if (isNode(prop)) bind(scope, prop.value ?? prop.argument);
}

function knownModule(value: unknown): ModuleKind | undefined {
  if (typeof value !== "string") return;
  if (/^(?:node:)?https?$/.test(value)) return "http";
  if (/^(?:node:)?child_process$/.test(value)) return "child_process";
  if (value === "axios") return "axios";
}

function requiredModule(node: unknown, scope: Scope) {
  if (isNode(node) && node.type === "CallExpression" && identifier(node.callee, "require") &&
      !lookup(scope, "require") && Array.isArray(node.arguments)) return knownModule(stringLiteral(node.arguments[0]));
}

function propertyName(node: unknown, computed: unknown) {
  return !computed && isNode(node) && typeof node.name === "string" ? node.name : stringLiteral(node);
}

function memberBinding(module: Binding | undefined, node: unknown, computed: unknown): Binding | undefined {
  const name = propertyName(node, computed);
  if (module === "http" && (name === "get" || name === "request")) return "httpMethod";
  if ((module === "axios" || module === "axiosNamespace") && name && axiosMethods.has(name)) return "axiosMethod";
  if (module === "child_process" && (name === "spawn" || name === "exec")) return name;
}

function resolveMember(node: unknown, scope: Scope, onlyImmutable = false) {
  if (!isNode(node) || node.type !== "MemberExpression") return;
  const module = isNode(node.object) && node.object.type === "Identifier" ?
    lookup(scope, node.object.name, onlyImmutable) : requiredModule(node.object, scope);
  return memberBinding(module, node.property, node.computed);
}

function resolveCallee(callee: unknown, scope: Scope, onlyImmutable = false) {
  if (isNode(callee) && callee.type === "Identifier") return lookup(scope, callee.name, onlyImmutable);
  return requiredModule(callee, scope) ?? resolveMember(callee, scope, onlyImmutable);
}

function markMutation(scope: Scope, target: unknown) {
  let node = target;
  while (isNode(node) && node.type === "MemberExpression") node = node.object;
  if (!isNode(node) || node.type !== "Identifier" || typeof node.name !== "string") return;
  let current = scope;
  for (;;) {
    const binding = current.bindings.get(node.name);
    if (binding) {
      binding.immutable = false;
      return;
    }
    if (!current.parent) break;
    current = current.parent;
  }
  if (["fetch", "eval", "Function"].includes(node.name)) bind(current, node);
}

type ResponseValue = {
  kind: "fetchPending" | "axiosPending" | "fetchResponse" | "axiosResponse" | "textPending" | "jsonPending" |
    "httpResponse" | "httpChunk" | "json" | "body";
  line: number;
};

const maxResponseDepth = 8;

function received(value: ResponseValue | undefined): ResponseValue | undefined {
  switch (value?.kind) {
    case "fetchPending": return { kind: "fetchResponse", line: value.line };
    case "axiosPending": return { kind: "axiosResponse", line: value.line };
    case "textPending": return { kind: "body", line: value.line };
    case "jsonPending": return { kind: "json", line: value.line };
  }
}

function responseProperty(value: ResponseValue, property: string): ResponseValue | undefined {
  if ((value.kind === "axiosResponse" && property === "data") || value.kind === "json") {
    return { kind: "body", line: value.line };
  }
}

// Track immutable values within a statement list. Unknown operations clear the trace instead of guessing.
function findResponseEvaluation(blocks: SyntaxNode[], scopes: WeakMap<SyntaxNode, Scope>) {
  type Values = Map<string, ResponseValue>;
  let finding: { line: number; networkLine: number } | undefined;

  function valueOf(expr: unknown, values: Values, depth = 0): ResponseValue | undefined {
    if (!isNode(expr) || depth === maxResponseDepth) return;
    const inner = (value: unknown) => valueOf(value, values, depth + 1);
    if (expr.type === "Identifier" && typeof expr.name === "string") return values.get(expr.name);
    if (expr.type === "AwaitExpression") return received(inner(expr.argument));
    if (expr.type === "MemberExpression") {
      const property = propertyName(expr.property, expr.computed);
      const value = inner(expr.object);
      if (value && property !== undefined) return responseProperty(value, property);
    }
    if (expr.type !== "CallExpression") return;
    const scope = scopes.get(expr);
    const line = expr.loc?.start.line;
    if (!scope || line === undefined) return;
    const binding = resolveCallee(expr.callee, scope, true);
    if (binding === "axios" || binding === "axiosMethod") return { kind: "axiosPending", line };
    if (identifier(expr.callee, "fetch") && !lookup(scope, "fetch")) return { kind: "fetchPending", line };
    if (!isNode(expr.callee) || expr.callee.type !== "MemberExpression" || !Array.isArray(expr.arguments) || expr.arguments.length) return;
    const method = propertyName(expr.callee.property, expr.callee.computed);
    const value = inner(expr.callee.object);
    if (value?.kind === "fetchResponse") {
      if (method === "text") return { kind: "textPending", line: value.line };
      if (method === "json") return { kind: "jsonPending", line: value.line };
    }
    if (value?.kind === "httpChunk" && method === "toString") return { kind: "body", line: value.line };
  }

  function inspectCallback(callback: unknown, parameter: ResponseValue, depth: number) {
    if (depth >= maxResponseDepth || !isNode(callback) ||
        !["FunctionExpression", "ArrowFunctionExpression"].includes(callback.type) ||
        !Array.isArray(callback.params) || callback.params.length !== 1 || !isNode(callback.params[0]) ||
        callback.params[0].type !== "Identifier" || typeof callback.params[0].name !== "string" || !isNode(callback.body)) return;
    const values = new Map([[callback.params[0].name, parameter]]);
    if (callback.body.type === "BlockStatement") inspectBlock(callback.body, values, depth);
    else inspectExpression(callback.body, values, depth);
  }

  function inspectExpression(expr: unknown, values: Values, depth: number) {
    if (depth >= maxResponseDepth) return;
    // Recognize a dynamic constructor even when it is called immediately.
    let node = expr;
    while (isNode(node) && node.type === "AwaitExpression") node = node.argument;
    while (isNode(node) && node.type === "CallExpression" && isNode(node.callee) &&
           ["CallExpression", "NewExpression"].includes(node.callee.type)) node = node.callee;
    if (!isNode(node) || !["CallExpression", "NewExpression"].includes(node.type) || !Array.isArray(node.arguments)) return;
    const scope = scopes.get(node);
    const line = node.loc?.start.line;
    if (!scope || line === undefined) return;
    const { callee } = node;
    const args = node.arguments;
    const usesEval = node.type === "CallExpression" && identifier(callee, "eval") && !lookup(scope, "eval") && args.length === 1;
    const usesFunction = identifier(callee, "Function") && !lookup(scope, "Function") &&
      args.length > 0 && args.slice(0, -1).every(arg => stringLiteral(arg) !== undefined);
    if (usesEval || usesFunction) {
      const argument = valueOf(args[args.length - 1], values);
      if (argument?.kind === "body" && (!finding || line < finding.line)) finding = { line, networkLine: argument.line };
      return;
    }
    if (node.type !== "CallExpression") return;
    if (resolveCallee(callee, scope, true) === "httpMethod") {
      inspectCallback(args[args.length - 1], { kind: "httpResponse", line }, depth + 1);
      return;
    }
    if (!isNode(callee) || callee.type !== "MemberExpression") return;
    inspectExpression(callee.object, values, depth + 1);
    const method = propertyName(callee.property, callee.computed);
    const source = valueOf(callee.object, values);
    if (method === "then") {
      const value = received(source);
      if (value) inspectCallback(args[0], value, depth + 1);
    } else if ((method === "on" || method === "once") && source?.kind === "httpResponse" && stringLiteral(args[0]) === "data") {
      inspectCallback(args[1], { kind: "httpChunk", line: source.line }, depth + 1);
    }
  }

  function bindValue(pattern: unknown, value: ResponseValue, values: Values) {
    if (!isNode(pattern)) return;
    if (pattern.type === "Identifier" && typeof pattern.name === "string") values.set(pattern.name, value);
    if (pattern.type !== "ObjectPattern" || !Array.isArray(pattern.properties)) return;
    for (const item of pattern.properties) {
      if (!isNode(item) || item.type !== "Property" || !isNode(item.value) ||
          item.value.type !== "Identifier" || typeof item.value.name !== "string" ||
          propertyName(item.key, item.computed) === undefined) {
        values.clear();
        return;
      }
      const property = propertyName(item.key, item.computed);
      const result = property === undefined ? undefined : responseProperty(value, property);
      if (result) values.set(item.value.name, result);
    }
  }

  function inspectBlock(block: SyntaxNode, values: Values, depth: number) {
    if (!Array.isArray(block.body)) return;
    for (const statement of block.body) {
      if (!isNode(statement)) continue;
      if (statement.type === "VariableDeclaration" && statement.kind === "const" && Array.isArray(statement.declarations)) {
        for (const declaration of statement.declarations) {
          if (!isNode(declaration) || !isNode(declaration.init)) continue;
          const { id, init } = declaration;
          inspectExpression(init, values, depth);
          const value = valueOf(init, values);
          if (value) bindValue(id, value, values);
          else if (init.type !== "Literal" && init.type !== "Identifier") values.clear();
        }
        continue;
      }
      if (statement.type === "ExpressionStatement") inspectExpression(statement.expression, values, depth);
      if (statement.type === "ReturnStatement") {
        inspectExpression(statement.argument, values, depth);
        return;
      }
      if (["ThrowStatement", "BreakStatement", "ContinueStatement"].includes(statement.type)) return;
      if (!["EmptyStatement", "FunctionDeclaration"].includes(statement.type)) values.clear();
    }
  }

  for (const block of blocks) inspectBlock(block, new Map(), 0);
  return finding;
}

export function inspectSource(text: string, path: string) {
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
  let network: number | undefined;
  let evaluation: number | undefined;
  let subprocess: number | undefined;
  const processCalls = new Map<ProcessApi, number>();
  const scopeRoot: Scope = { bindings: new Map(), functionScope: true };
  const calls: { node: SyntaxNode; scope: Scope }[] = [];
  const declarations: { node: SyntaxNode; scope: Scope; target: Scope; immutable: boolean }[] = [];
  const mutations: { scope: Scope; target: unknown }[] = [];
  const scopes = new WeakMap<SyntaxNode, Scope>();
  const blocks: SyntaxNode[] = [];
  const nodes = [{ node: root, scope: scopeRoot }];
  while (nodes.length) {
    const current = nodes.pop()!;
    const node = current.node;
    let scope = current.scope;
    const fn = ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type);
    if (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") bind(scope, node.id);
    if (fn || ["BlockStatement", "CatchClause", "ForStatement", "ForOfStatement", "ForInStatement", "SwitchStatement"].includes(node.type)) {
      scope = { parent: scope, bindings: new Map(), functionScope: fn };
      if (fn) {
        bind(scope, node.id);
        if (Array.isArray(node.params)) for (const param of node.params) bind(scope, param);
      } else if (node.type === "CatchClause") bind(scope, node.param);
    }
    scopes.set(node, scope);
    if (node.type === "Program" || node.type === "BlockStatement") blocks.push(node);
    if (node.type === "AssignmentExpression") mutations.push({ scope, target: node.left });
    if (node.type === "UpdateExpression" || node.type === "UnaryExpression" && node.operator === "delete") {
      mutations.push({ scope, target: node.argument });
    }
    if (node.type === "VariableDeclaration" && Array.isArray(node.declarations)) {
      let target = scope;
      while (node.kind === "var" && !target.functionScope && target.parent) target = target.parent;
      for (const decl of node.declarations) if (isNode(decl)) {
        bind(target, decl.id);
        declarations.push({ node: decl, scope, target, immutable: node.kind === "const" });
      }
    }
    if (node.type === "ImportDeclaration" && Array.isArray(node.specifiers)) {
      for (const spec of node.specifiers) if (isNode(spec)) {
        const module = node.importKind !== "type" && spec.importKind !== "type" ? knownModule(stringLiteral(node.source)) : undefined;
        const namespace = spec.type !== "ImportSpecifier" || identifier(spec.imported, "default");
        const binding = module === "axios" && spec.type === "ImportNamespaceSpecifier" ? "axiosNamespace" :
          namespace ? module : memberBinding(module, spec.imported, false);
        bind(scope, spec.local, binding, true);
      }
    }
    const call = node.type === "CallExpression";
    const commonJS = call && identifier(node.callee, "require");
    const args = Array.isArray(node.arguments) ? node.arguments : [];
    const usesModule = commonJS || ["ImportDeclaration", "ImportExpression", "ExportAllDeclaration", "ExportNamedDeclaration"].includes(node.type);
    if (usesModule) {
      const specifier = stringLiteral(commonJS ? args[0] : node.source);
      if (specifier?.startsWith(".") && node.importKind !== "type" && node.exportKind !== "type") {
        imports.push({ specifier, commonJS });
      }
      if (!commonJS && node.importKind !== "type" && node.exportKind !== "type" && knownModule(specifier) === "child_process") {
        subprocess = Math.min(subprocess ?? Infinity, node.loc?.start.line ?? Infinity);
      }
      if (specifier === undefined && (commonJS || node.type === "ImportExpression")) dynamic = true;
    }
    if (call) calls.push({ node, scope });
    if (call && identifier(node.callee, "fetch")) network = Math.min(network ?? Infinity, node.loc?.start.line ?? Infinity);
    if ((call && identifier(node.callee, "eval")) ||
        ((call || node.type === "NewExpression") && identifier(node.callee, "Function"))) {
      evaluation = Math.min(evaluation ?? Infinity, node.loc?.start.line ?? Infinity);
    }
    for (const value of Object.values(node)) {
      if (isNode(value)) nodes.push({ node: value, scope });
      if (Array.isArray(value)) {
        for (const child of value) if (isNode(child)) nodes.push({ node: child, scope });
      }
    }
  }
  for (const { node, scope, target, immutable } of declarations) {
    const module = requiredModule(node.init, scope);
    if (!module) continue;
    if (isNode(node.id) && node.id.type === "ObjectPattern" && Array.isArray(node.id.properties)) {
      for (const prop of node.id.properties) {
        if (isNode(prop)) bind(target, prop.value, memberBinding(module, prop.key, prop.computed), immutable);
      }
    } else bind(target, node.id, module, immutable);
  }
  for (const { scope, target } of mutations) markMutation(scope, target);
  for (const { node, scope, target, immutable } of declarations) {
    const binding = resolveMember(node.init, scope);
    if (binding) bind(target, node.id, binding, immutable && resolveMember(node.init, scope, true) === binding);
  }
  for (const { node, scope } of calls) {
    const callee = node.callee;
    const line = node.loc?.start.line ?? Infinity;
    if (requiredModule(node, scope) === "child_process") subprocess = Math.min(subprocess ?? Infinity, line);
    const binding = resolveCallee(callee, scope);
    if (binding === "httpMethod" || binding === "axiosMethod" || binding === "axios" || binding === "axiosNamespace") {
      network = Math.min(network ?? Infinity, line);
    }
    if (binding === "spawn" || binding === "exec") processCalls.set(binding, Math.min(processCalls.get(binding) ?? Infinity, line));
  }
  const responseEvaluation = network === undefined || evaluation === undefined ? undefined : findResponseEvaluation(blocks, scopes);
  return { imports, dynamic, network, evaluation, subprocess, processCalls, responseEvaluation };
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

export function shellCommands(script: string) {
  const commands: string[] = [];
  let quote = "";
  let start = 0;
  let partial = false;
  for (let index = 0; index < script.length; index++) {
    const char = script[index];
    if (char === "\\" && quote !== "'") { index++; continue; }
    if (char === "'" || char === '"') {
      if (!quote) quote = char;
      else if (quote === char) quote = "";
      continue;
    }
    if (quote) continue;
    if ("$`(){}<>#".includes(char) || (char === "&" && script[index + 1] !== "&" && script.slice(index + 1).trim())) {
      return { commands: [], partial: true };
    }
    if (char === ";" || char === "\n" || char === "|" || char === "&") {
      partial = true;
      commands.push(script.slice(start, index).trim());
      if ((char === "|" || char === "&") && script[index + 1] === char) index++;
      start = index + 1;
    }
  }
  if (quote) return { commands: [], partial: true };
  commands.push(script.slice(start).trim());
  return { commands: commands.filter(Boolean).slice(0, 12), partial };
}

export async function analyzeLaunch<Reason extends ScanMessage>(
  manifest: FileResult<Reason> | undefined,
  read: (path: string) => Promise<FileResult<Reason>>,
  scope: "repository" | "installed-package" = "repository",
): Promise<ScanReport<Reason>> {
  const report: ScanReport<Reason> = { findings: [], checks: [] };
  if (manifest?.status !== "read") return report;

  let scripts: Record<string, unknown>;
  let craConfigOverride: unknown;
  try {
    const config = JSON.parse(manifest.text.replace(/^\uFEFF/, ""));
    if (!config || typeof config !== "object" || Array.isArray(config)) return report;
    if (config.scripts !== undefined && (!config.scripts || typeof config.scripts !== "object" || Array.isArray(config.scripts))) return report;
    scripts = config.scripts ?? {};
    craConfigOverride = config["config-overrides-path"];
  } catch {
    return report;
  }

  const installation = new Set<string>(installHooks);
  const entries = new Map(Object.entries(scripts));
  const reads = new Map<string, FileResult<Reason>>();
  const phaseReads = { Install: new Set<string>(), Run: new Set<string>() };
  const problems = new Map<string, ScanReport<Reason>["checks"][number]>();
  const sources = new Map<string, ReturnType<typeof inspectSource>>();
  const recorded = { Install: new Set<string>(), Run: new Set<string>() };
  const traversed = new Set<string>();
  const inspected = new Set<string>();

  function incomplete(path: string, reason: NonNullable<ScanReport<Reason>["checks"][number]["reason"]>) {
    problems.set(path, { path, status: "unavailable", reason });
  }

  async function readCached(path: string, phase: ScriptPhase) {
    const paths = phaseReads[phase];
    if (!paths.has(path) && paths.size >= maxSources) {
      incomplete(path, { key: "launchLimit" });
      return undefined;
    }
    paths.add(path);
    const cached = reads.get(path);
    if (cached) return cached;
    const file = await read(path);
    reads.set(path, file);
    return file;
  }

  async function visit(path: string, { phase, chain, signals }: Trace, depth: number, commonJS: boolean, optional = false, bundled = false, entryExtensions?: string[]): Promise<void> {
    if (depth > maxDepth) {
      incomplete(path, { key: "launchLimit" });
      return;
    }
    if (chain.includes(path)) return;

    const candidates = entryExtensions ? entryExtensions.map(extension => `${path}.${extension}`) :
      sourceSuffix.test(path) ? [path] :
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
      const file = await readCached(candidate, phase);
      if (!file) return;
      if (file.status === "missing") continue;
      if (file.status === "unavailable") {
        incomplete(candidate, file.reason);
        return;
      }
      if (!sourceSuffix.test(candidate)) {
        incomplete(candidate, { key: "launchUnsupported" });
        return;
      }
      const evidenceChain = [...chain, candidate];
      if (!sources.has(candidate)) sources.set(candidate, inspectSource(file.text, candidate));
      const source = sources.get(candidate);
      if (!source) {
        incomplete(candidate, { key: "launchParse" });
        return;
      }
      inspected.add(candidate);
      if (source.network !== undefined) signals.network ??= { path: candidate, line: source.network, chain: evidenceChain };
      if (source.evaluation !== undefined) signals.evaluation ??= { path: candidate, line: source.evaluation, chain: evidenceChain };
      if (source.subprocess !== undefined) signals.subprocess ??= { path: candidate, line: source.subprocess, chain: evidenceChain };
      for (const [api, line] of source.processCalls) {
        const evidence = signals.processCalls ??= [];
        if (!evidence.some(item => item.path === candidate && item.api === api))
          evidence.push({ path: candidate, line, chain: evidenceChain, api });
      }
      if (!recorded[phase].has(candidate)) {
        recorded[phase].add(candidate);
        if (source.responseEvaluation) report.findings.push({
          phase, path: candidate, line: source.responseEvaluation.line, chain: evidenceChain,
          title: { key: "launchResponseEvalTitle" },
          detail: { key: "launchResponseEval", values: { network: `${candidate}:${source.responseEvaluation.networkLine}` } },
        });
        else if (source.network !== undefined && source.evaluation !== undefined) report.findings.push({
          phase, path: candidate, line: source.evaluation, chain: evidenceChain,
          title: { key: "launchEvalTitle" }, detail: { key: "launchEval" },
        });
        if (source.network !== undefined) for (const [api, line] of source.processCalls) {
          report.findings.push({ phase, path: candidate, line, chain: evidenceChain,
            title: { key: "processCallTitle", values: { api } }, detail: { key: "processCall" } });
        }
        if (source.network !== undefined && !source.processCalls.size && source.subprocess !== undefined) report.findings.push({
          phase, path: candidate, line: source.subprocess, chain: evidenceChain,
          title: { key: "launchProcessTitle" }, detail: { key: "launchProcess" },
        });
      }
      const visitKey = `${phase}:${chain[0]}:${chain[1] ?? ""}:${bundled}:${candidate}`;
      if (!traversed.has(visitKey)) {
        traversed.add(visitKey);
        if (source.dynamic) incomplete(candidate, { key: "launchDynamic" });
        if (source.imports.length > maxImports) incomplete(candidate, { key: "launchLimit" });
        for (const dependency of source.imports.slice(0, maxImports)) {
          const target = localPath(dependency.specifier, candidate);
          if (target) await visit(target, { phase, chain: evidenceChain, signals }, depth + 1, dependency.commonJS, false, bundled);
          else incomplete(dependency.specifier, { key: "launchUnsupported" });
        }
      }
      return;
    }
    if (!optional) incomplete(path, { key: "launchMissing" });
  }

  async function scanCra(trace: Trace, root: string, rewired: boolean, start: boolean, override: string | undefined) {
    const label = trace.chain[trace.chain.length - 1];
    incomplete(label, { key: "launchFrameworkCoverage" });
    if (rewired) {
      const customConfig = override ?? (root ? undefined : craConfigOverride);
      if (customConfig === undefined) {
        await visit(root + "config-overrides", trace, 0, true, true);
      } else {
        const config = typeof customConfig === "string" && localPath(customConfig, root + "_");
        if (config) await visit(config, trace, 0, true);
        else incomplete(label, { key: "launchUnsupported" });
      }
    }
    if (start) await visit(root + "src/setupProxy.js", trace, 0, true, true);
    await visit(root + "src/index", trace, 0, false, false, true, craEntryExtensions);
  }

  async function scanFramework(framework: "vite" | "next", trace: Trace, root = "", explicitConfig?: string) {
    const { phase, chain, signals } = trace;
    const label = chain[chain.length - 1];
    incomplete(label, { key: "launchFrameworkCoverage" });
    const configs = framework === "vite"
      ? ["vite.config.js", "vite.config.ts", "vite.config.mjs", "vite.config.mts", "vite.config.cjs", "vite.config.cts"]
      : ["next.config.js", "next.config.mjs", "next.config.ts"];
    if (explicitConfig) await visit(explicitConfig, trace, 0, false, false, true);
    else for (const path of configs) await visit(root + path, trace, 0, false, true, true);

    if (framework === "vite") {
      const entry = root + "index.html";
      const file = await readCached(entry, phase);
      if (file?.status === "read") {
        inspected.add(entry);
        for (const src of htmlEntryPoints(file.text)) {
          const target = !src.startsWith("//") && localPath(src.replace(/^\//, ""), entry);
          if (target) await visit(target, { phase, chain: [...chain, entry], signals }, 0, false, false, true);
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
          await visit(`${root}${prefix}${entry}.${extension}`, trace, 0, false, true, true);
        }
      }
    }
  }

  async function visitShell(path: string, trace: Trace, directory: string) {
    if (trace.chain.includes(path) || trace.chain.length > maxDepth) {
      incomplete(path, { key: "launchLimit" });
      return;
    }
    const visitKey = JSON.stringify(["shell", trace.phase, trace.chain.slice(0, 2), directory, path]);
    if (traversed.has(visitKey)) return;
    traversed.add(visitKey);
    const file = await readCached(path, trace.phase);
    if (!file) return;
    if (file.status === "missing") {
      incomplete(path, { key: "launchMissing" });
      return;
    }
    if (file.status === "unavailable") {
      incomplete(path, file.reason);
      return;
    }
    inspected.add(path);
    const chain = [...trace.chain, path];
    const lines = file.text.split(/\r?\n/);
    for (const [index, raw] of lines.entries()) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      // Only inspect complete literal commands. Do not interpret shell data or substitutions.
      const tokenPattern = /[ \t]+|"[^"$`\\]*"|'[^']*'|[^\s"'$`\\;&|<>(){}#]+|\|/gy;
      const tokens: string[] = [];
      let end = 0;
      for (const match of line.matchAll(tokenPattern)) {
        end = match.index + match[0].length;
        if (match[0].trim()) tokens.push(match[0]);
      }
      if (end !== line.length || !tokens.length) {
        incomplete(path, { key: "launchShellPartial" });
        break;
      }
      const words = tokens.map(token => /^["']/.test(token) ? token.slice(1, -1) : token);
      const command = words[0];
      const pipe = tokens.indexOf("|");
      if ((command === "curl" || command === "wget") && pipe > 0 &&
          pipe === tokens.lastIndexOf("|") && /^(?:sh|bash|\/bin\/(?:ba)?sh)$/.test(words[pipe + 1] ?? "")) {
        report.findings.push({ phase: trace.phase, path, line: index + 1, chain,
          title: { key: "shellPipeTitle" }, detail: { key: "shellPipe" } });
        continue;
      }
      if (pipe === -1 && ["sh", "bash", "/bin/sh", "/bin/bash", "node"].includes(command) &&
          words[1] && !words[1].startsWith("-")) {
        const target = localPath(words[1], directory + "_");
        if (target) {
          const nested = { ...trace, chain };
          if (command === "node") await visit(target, nested, 0, true);
          else await visitShell(target, nested, directory);
          continue;
        }
      }
      if (pipe === -1 && ["echo", "printf", "true", ":"].includes(command)) continue;
      if (/^set -[eux]+$/.test(line)) continue;
      incomplete(path, { key: "launchShellPartial" });
      break;
    }
  }

  async function run(name: string, { phase, chain, signals }: Trace, directory = "") {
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
    await runCommands(script, { phase, chain: [...chain, label], signals }, directory, true);
  }

  async function runCommands(script: string, trace: Trace, directory: string, allowConcurrent: boolean) {
    const label = trace.chain[trace.chain.length - 1];
    const { commands, partial } = shellCommands(script);
    if (partial) incomplete(label, { key: "launchShellPartial" });
    let cwd = directory;
    for (const command of commands) {
      const cd = /^cd\s+([\w./-]+)$/.exec(command);
      const resolve = (path: string) => localPath(path, cwd + "_");
      if (cd) {
        const target = resolve(cd[1]);
        if (!target) { incomplete(label, { key: "launchShellPartial" }); break; }
        cwd = target + "/";
        continue;
      }
      const alias = /^npm\s+run(?:-script)?\s+([\w:.-]+)$/.exec(command);
      if (alias && !cwd) {
        await run(alias[1], trace, cwd);
        continue;
      }
      // Concurrent operands start in the same directory and have independent shell state.
      if (allowConcurrent && /^concurrently(?:\s+(?:"[^"\\]*"|'[^'\\]*'))+$/.test(command)) {
        for (const match of command.matchAll(/"([^"]*)"|'([^']*)'/g)) {
          await runCommands(match[1] ?? match[2], trace, cwd, false);
        }
        continue;
      }
      const shell = /^(?:\/bin\/)?(?:ba)?sh\s+(?:"([^"]+)"|'([^']+)'|([\w./-]+))(?:\s+[\w./-]+)*$/.exec(command);
      if (shell) {
        const entry = shell[1] ?? shell[2] ?? shell[3];
        const target = !entry.startsWith("-") && resolve(entry);
        if (target) await visitShell(target, trace, cwd);
        else incomplete(label, { key: "launchUnsupported" });
        continue;
      }
      const cra = /^(?:[A-Za-z_]\w*=[\w.,/-]+\s+)*(?:env-cmd\s+(?:(?:-e|--environments|-f|--file)\s+[.\w,/-]+\s+)?(?:--\s+)?)?(react-scripts|react-app-rewired)\s+(start|build)(?:\s+--config-overrides\s+([.\w/-]+))?$/.exec(command);
      if (cra && (cra[1] === "react-app-rewired" || !cra[3])) {
        await scanCra(trace, cwd, cra[1] === "react-app-rewired", cra[2] === "start", cra[3]);
        continue;
      }
      const vite = /^vite(?:\s+(?:dev|serve))?(?:\s+([\w./-]+))?(?:\s+(?:--config|-c)(?:=|\s+)([\w./-]+))?$/.exec(command);
      const next = /^next\s+dev(?:\s+([\w./-]+))?$/.exec(command);
      if (vite || next) {
        const rootName = vite?.[1] ?? next?.[1];
        const rootPath = rootName && rootName !== "." ? resolve(rootName) : undefined;
        const config = vite?.[2] ? resolve(vite[2]) : undefined;
        if (rootName?.startsWith("-") || rootName && rootName !== "." && !rootPath || vite?.[2] && !config) {
          incomplete(label, { key: "launchUnsupported" });
          continue;
        }
        await scanFramework(vite ? "vite" : "next", trace, rootPath ? rootPath + "/" : cwd, config);
        continue;
      }
      const entry = /^(?:nohup\s+)?node\s+(?:"([^"]+)"|'([^']+)'|([\w./-]+))(?:\s+[\w./-]+)*$/.exec(command);
      const specifier = entry && (entry[1] ?? entry[2] ?? entry[3]);
      const target = specifier && !specifier.startsWith("-") && resolve(specifier);
      if (target) await visit(target, trace, 0, true);
      else if (!partial) incomplete(label, { key: "launchUnsupported" });
    }
    if (commands.length === 0 && !partial) incomplete(label, { key: "launchUnsupported" });
  }

  async function traceScript(name: string, phase: ScriptPhase, chain: string[]) {
    const signals: Trace["signals"] = {};
    await run(name, { phase, chain, signals });
    const network = signals.network;
    if (!network) return;
    for (const execution of [signals.evaluation, ...(signals.processCalls?.length ? signals.processCalls : [signals.subprocess])]) {
      if (!execution || network.path === execution.path) continue;
      const api = "api" in execution ? String(execution.api) : undefined;
      const key = `${phase}:${network.path}:${execution.path}:${execution.line}:${api ?? ""}`;
      if (crossFile.has(key)) continue;
      crossFile.add(key);
      report.findings.push({
        phase, path: execution.path, line: execution.line, chain: execution.chain,
        title: api ? { key: "processCallTitle", values: { api } } : { key: execution === signals.subprocess ? "launchProcessTitle" : "launchCrossTitle" },
        detail: { key: api ? "processCrossCall" : execution === signals.subprocess ? "processCrossImport" : "launchCross", values: { network: `${network.path}:${network.line}` } },
      });
    }
  }

  const crossFile = new Set<string>();
  for (const hook of scope === "installed-package" ? ["preinstall", "install", "postinstall"] : installHooks) {
    if (entries.has(hook)) await traceScript(hook, "Install", ["npm install"]);
  }
  if (scope === "repository") {
    // Check common launch entries first so large script lists don't exhaust the budget ahead of them.
    const names = [...new Set(["start", "dev", "test", "build", ...entries.keys()])]
      .filter(name => entries.has(name) && !installation.has(name));
    for (const name of names.slice(0, maxScripts)) await traceScript(name, "Run", []);
    if (!entries.has("start")) await visit("server.js", { phase: "Run", chain: ["npm start"], signals: {} }, 0, false, true);
    if (names.length > maxScripts) incomplete("package.json", { key: "launchLimit" });
  }
  for (const path of inspected) if (!problems.has(path)) report.checks.push({ path, status: "checked" });
  report.checks.push(...problems.values());
  return report;
}
