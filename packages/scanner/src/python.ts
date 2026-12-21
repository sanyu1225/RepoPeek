import { indicatorFindings } from "./indicators";
import { parser } from "@lezer/python";
import type { FileResult, ScanMessage, ScanReport } from "./index";

type PythonSources<Reason extends ScanMessage> =
  | { status: "unavailable"; reason: Reason }
  | { status: "read"; paths: string[]; truncated: boolean; read(path: string): Promise<FileResult<Reason>> };

type Node = ReturnType<typeof parser.parse>["topNode"];
type Library = "os" | "pickle" | "joblib" | "base64" | "requests" | "httpx";
type Method = "getenv" | "load" | "loads" | "b64decode" | "urlsafe_b64decode" | "get" | "post";
type Binding = { library: Library; method?: Method };
type Event = { offset: number; binding?: Binding; value?: Node };
type Scope = {
  kind: "module" | "function" | "class";
  parent?: Scope;
  bindings: Map<string, Event[]>;
  wildcardOffsets: number[];
};

const pathLabel = "*.py / *.pyw";
const pythonPath = /\.pyw?$/i;
const filesPerBatch = 6;

function children(node: Node) {
  const result: Node[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name !== "Comment") result.push(child);
  }
  return result;
}

function bind(scope: Scope, name: string, offset: number, binding?: Binding, value?: Node) {
  const event = { offset, binding, value };
  const previous = scope.bindings.get(name);
  if (previous) previous.push(event);
  else scope.bindings.set(name, [event]);
}

function lookupEvent(scope: Scope | undefined, name: string, offset: number) {
  for (let current = scope; current; current = current.parent) {
    const history = current.bindings.get(name);
    let latest: Event | undefined;
    for (const event of history ?? []) {
      if (event.offset <= offset && (!latest || event.offset >= latest.offset)) latest = event;
    }
    if (current.wildcardOffsets.some(at => at <= offset && (!latest || at >= latest.offset))) return undefined;
    if (latest || (history && current.kind === "function")) return latest && { scope: current, event: latest };
  }
}

function lookup(scope: Scope, name: string, offset: number) {
  return lookupEvent(scope, name, offset)?.event.binding;
}

function library(name: string): Library | undefined {
  if (name === "os" || name === "pickle" || name === "joblib" || name === "base64" ||
      name === "requests" || name === "httpx") return name;
}

function supportedMethod(module: Library, name: string): Method | undefined {
  if (module === "os") return name === "getenv" ? name : undefined;
  if (module === "base64") return name === "b64decode" || name === "urlsafe_b64decode" ? name : undefined;
  if (module === "requests" || module === "httpx") return name === "get" || name === "post" ? name : undefined;
  if (name === "load" || (module === "pickle" && name === "loads")) return name;
}

function inspectPython(source: string) {
  const tree = parser.parse(source);
  let invalid = false;
  tree.iterate({ enter: node => { if (node.type.isError) invalid = true; } });
  if (invalid) return undefined;

  const text = (node: Node) => source.slice(node.from, node.to);
  const calls: { callee: Node; args?: Node; scope: Scope; offset: number }[] = [];
  const findings: { api: string; offset: number; origin?: number }[] = [];

  function readImports(parts: Node[], scope: Scope, offset: number) {
    const from = parts[0]?.name === "from";
    const split = parts.findIndex(part => part.name === "import");
    const imported = from && split === 2 && parts[1].name === "VariableName" ? library(text(parts[1])) : undefined;
    let group: Node[] = [];
    for (const part of [...parts.slice(split + 1), undefined]) {
      if (part && part.name !== ",") {
        if (part.name !== "(" && part.name !== ")") group.push(part);
        continue;
      }
      const first = group[0];
      if (first?.name === "*") scope.wildcardOffsets.push(offset);
      if (first?.name === "VariableName") {
        const as = group.findIndex(token => token.name === "as");
        const name = text(first);
        const local = as === -1 ? name : text(group[as + 1]);
        const module = from ? imported : library(name);
        const single = as === -1 ? group.length === 1 : as === 1;
        const method = module && supportedMethod(module, name);
        const binding = from ? imported && method && { library: imported, method } : single && module && { library: module };
        bind(scope, local, offset, binding || undefined);
      }
      group = [];
    }
  }

  function bindTarget(node: Node, scope: Scope, offset: number) {
    if (node.name === "VariableName") bind(scope, text(node), offset);
    if (["TupleExpression", "ParenthesizedExpression", "ArrayExpression"].includes(node.name)) {
      for (const child of children(node)) bindTarget(child, scope, offset);
    }
  }

  function bindParameters(node: Node, scope: Scope) {
    let needsName = true;
    for (const part of children(node)) {
      if (part.name === ",") needsName = true;
      if (needsName && part.name === "VariableName") {
        bind(scope, text(part), node.from);
        needsName = false;
      }
    }
  }

  function bindComprehension(parts: Node[], scope: Scope) {
    let targets = false;
    for (const part of parts) {
      if (part.name === "for") targets = true;
      else if (part.name === "in") targets = false;
      else if (targets) bindTarget(part, scope, 0);
    }
  }

  function scopeBindings(node: Node, parts: Node[], scope: Scope) {
    if (node.name === "ImportStatement") readImports(parts, scope, node.to);
    if (node.name === "AssignStatement" || node.name === "UpdateStatement" || node.name === "NamedExpression") {
      if (node.name === "AssignStatement" && parts.length === 3 &&
          parts[0].name === "VariableName" && parts[1].name === "AssignOp") {
        bind(scope, text(parts[0]), node.to, undefined, parts[2]);
        return;
      }
      let operator = parts.length - 1;
      while (operator >= 0 && !["AssignOp", "UpdateOp"].includes(parts[operator].name)) operator--;
      const targets = operator < 0 ? parts.slice(0, 1) : parts.slice(0, operator);
      for (const target of targets) {
        if (target.name === "MemberExpression" && target.lastChild?.name === "PropertyName" &&
            ["getenv", "load", "loads", "b64decode", "urlsafe_b64decode", "get", "post"].includes(text(target.lastChild)) && target.firstChild) {
          bindTarget(target.firstChild, scope, node.to);
        } else bindTarget(target, scope, node.to);
      }
    }
    if (node.name === "DeleteStatement" || node.name === "ScopeStatement") {
      for (const part of parts.slice(1)) bindTarget(part, scope, node.to);
    }
    if (node.name === "ForStatement") {
      const end = parts.findIndex(part => part.name === "in");
      for (const part of parts.slice(0, end)) bindTarget(part, scope, parts[end]?.to ?? node.from);
    }
    if (node.name === "WithStatement" || node.name === "TryStatement") {
      for (const [index, part] of parts.entries()) {
        if (part.name === "as" && parts[index + 1]) bindTarget(parts[index + 1], scope, parts[index + 1].to);
      }
    }
  }

  type Work = { node: Node; scope: Scope };
  const pending: Work[] = [{ node: tree.topNode, scope: { kind: "module", bindings: new Map(), wildcardOffsets: [] } }];
  while (pending.length) {
    const { node, scope } = pending.pop()!;
    const parts = children(node);
    if (node.name === "CallExpression" && parts[0]) calls.push({ callee: parts[0], args: parts[1], scope, offset: node.from });
    scopeBindings(node, parts, scope);
    const definition = node.name === "FunctionDefinition" || node.name === "ClassDefinition";
    const lambda = node.name === "LambdaExpression";
    const comprehension = node.name.endsWith("ComprehensionExpression");
    let inner = scope;
    if (definition || lambda || comprehension) {
      const name = definition && parts.find(part => part.name === "VariableName");
      if (name) bind(scope, text(name), node.from);
      const kind = node.name === "ClassDefinition" ? "class" : "function";
      const parent = kind === "function" && scope.kind === "class" ? scope.parent : scope;
      inner = { kind, parent, bindings: new Map(), wildcardOffsets: [] };
      const params = parts.find(part => part.name === "ParamList");
      if (params) bindParameters(params, inner);
      if (comprehension) bindComprehension(parts, inner);
    }
    const body = lambda ? parts.at(-1) : parts.find(part => part.name === "Body");
    for (let index = parts.length - 1; index >= 0; index--) {
      const part = parts[index];
      pending.push({ node: part, scope: comprehension || part === body ? inner : scope });
    }
  }

  function unwrap(node: Node) {
    let current = node;
    while (current.name === "ParenthesizedExpression") {
      const child = children(current).find(part => part.name !== "(" && part.name !== ")");
      if (!child) break;
      current = child;
    }
    return current;
  }

  function resolveMethod(callee: Node, scope: Scope, offset: number) {
    const target = unwrap(callee);
    if (target.name === "VariableName") {
      const binding = lookup(scope, text(target), offset);
      if (binding?.method) return binding;
    } else if (target.name === "MemberExpression" && target.firstChild && target.lastChild?.name === "PropertyName") {
      const receiver = unwrap(target.firstChild);
      if (receiver.name !== "VariableName") return;
      const binding = lookup(scope, text(receiver), offset);
      const method = binding && !binding.method && supportedMethod(binding.library, text(target.lastChild));
      if (binding && method) return { library: binding.library, method };
    }
  }

  function shadowed(scope: Scope, name: string, offset: number) {
    for (let current: Scope | undefined = scope; current; current = current.parent) {
      const history = current.bindings.get(name);
      if (current.wildcardOffsets.some(at => at <= offset) ||
          history?.some(event => current?.kind === "function" || event.offset <= offset)) return true;
    }
    return false;
  }

  let partial = false;
  let steps = 0;
  type Flow = "response" | "dynamic" | "secret";
  function trace(input: Node, scope: Scope, want: Flow, depth = 0): number | undefined {
    if (depth > 24 || ++steps > 50000) { partial = true; return; }
    const value = unwrap(input);
    if (value.name === "VariableName") {
      const found = lookupEvent(scope, text(value), value.from);
      const rhs = found?.event.value;
      if (!rhs || !found) return;
      const block = rhs.parent?.parent;
      if (block?.name === "Body" && !["ClassDefinition","FunctionDefinition"].includes(block.parent?.name ?? "")) {
        partial = true;
        return;
      }
      return trace(rhs, found.scope, want, depth + 1);
    }
    if (value.name === "MemberExpression" && value.firstChild && value.lastChild) {
      if (want === "dynamic" && ["text", "content"].includes(text(value.lastChild))) {
        return trace(value.firstChild, scope, "response", depth + 1);
      }
      if (want === "secret") {
        const [receiver, ...member] = children(value);
        const [bracket, key, close] = member[0]?.name === "Subscript" ? children(member[0]) : member;
        if (bracket?.name === "[" && key && close?.name === "]" && secretName(key) && environment(receiver, scope)) return value.from;
      }
    }
    if (want === "secret" && ["DictionaryExpression", "ArrayExpression", "TupleExpression"].includes(value.name)) {
      for (const child of children(value)) {
        const origin = trace(child, scope, want, depth + 1);
        if (origin !== undefined) return origin;
      }
    }
    if (value.name !== "CallExpression" || !value.firstChild) return;
    const callee = value.firstChild;
    if (want === "dynamic" && callee.name === "MemberExpression" && callee.firstChild &&
        callee.lastChild && text(callee.lastChild) === "decode") {
      return trace(callee.firstChild, scope, want, depth + 1);
    }
    const binding = resolveMethod(callee, scope, value.from);
    if (want === "response" && (binding?.library === "requests" || binding?.library === "httpx")) return value.from;
    if (want === "dynamic" && binding?.library === "base64") return value.from;
    if (want === "secret" && value.lastChild) {
      const key = children(value.lastChild)[1];
      if (key && secretName(key) && (binding?.method === "getenv" ||
          (callee.name === "MemberExpression" && callee.firstChild && callee.lastChild &&
          text(callee.lastChild) === "get" && environment(callee.firstChild, scope)))) return value.from;
    }
  }

  function environment(node: Node, scope: Scope) {
    if (node.name !== "MemberExpression" || !node.firstChild || !node.lastChild ||
        text(node.lastChild) !== "environ") return false;
    const base = lookup(scope, text(node.firstChild), node.from);
    return base?.library === "os" && !base.method;
  }

  function secretName(node: Node) {
    return node.name === "String" && /(?:TOKEN|PASSWORD|SECRET|PRIVATE_KEY|API_KEY)["']$/i.test(text(node));
  }

  for (const { callee, args, scope, offset } of calls) {
    const binding = resolveMethod(callee, scope, offset);
    if (binding?.method === "load" || binding?.method === "loads") {
      findings.push({ api: `${binding.library}.${binding.method}`, offset });
    }
    if (binding?.method === "post" && args) {
      const parts = children(args);
      for (let i = 1; i < parts.length - 2; i++) {
        if (parts[i].name !== "VariableName" || !["data", "json", "content"].includes(text(parts[i])) ||
            parts[i + 1].name !== "AssignOp") continue;
        const origin = trace(parts[i + 2], scope, "secret");
        if (origin !== undefined) { findings.push({ api: "post", origin, offset }); break; }
      }
    }
    const target = unwrap(callee);
    if (target.name !== "VariableName" || !args) continue;
    const api = text(target);
    if (api !== "eval" && api !== "exec") continue;
    const input = children(args)[1];
    if (input && !shadowed(scope, api, offset)) {
      const origin = trace(input, scope, "dynamic");
      if (origin !== undefined) findings.push({ api, offset, origin });
    }
  }
  return { findings, partial };
}

export async function analyzePython<Reason extends ScanMessage>(
  sources: PythonSources<Reason>,
  reuseClean?: (path: string) => boolean,
): Promise<ScanReport<Reason>> {
  const report: ScanReport<Reason> = { findings: [], checks: [] };
  if (sources.status === "unavailable") {
    report.checks.push({ path: pathLabel, status: "unavailable", reason: sources.reason });
    return report;
  }
  const paths = sources.paths.filter(path => pythonPath.test(path)).sort();
  if (sources.truncated) report.checks.push({ path: pathLabel, status: "unavailable", reason: { key: "webTreeTruncated" } });
  else if (!paths.length) report.checks.push({ path: pathLabel, status: "missing" });

  for (let index = 0; index < paths.length; index += filesPerBatch) {
    const batch = paths.slice(index, index + filesPerBatch);
    const files = await Promise.all(batch.map(path => reuseClean?.(path) ? null : sources.read(path)));
    for (const [offset, path] of batch.entries()) {
      const file = files[offset];
      if (file === null) {
        report.checks.push({ path, status: "checked" });
        continue;
      }
      if (file.status !== "read") {
        report.checks.push({ path, ...file });
        continue;
      }
      report.findings.push(...indicatorFindings(path, file.text));
      let matches;
      try { matches = inspectPython(file.text); }
      catch { matches = undefined; }
      if (!matches) {
        report.checks.push({ path, status: "unavailable", reason: { key: "pythonParse" } });
        continue;
      }
      report.checks.push(matches.partial ? { path, status: "unavailable", reason: { key: "pythonPartial" } }
        : { path, status: "checked" });
      if (!matches.findings.length) continue;
      const breaks = Array.from(file.text.matchAll(/\r\n|\n|\r/g), match => match.index);
      function lineAt(position: number) {
        let low = 0, high = breaks.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (breaks[middle] < position) low = middle + 1;
          else high = middle;
        }
        return low + 1;
      }
      for (const { api, offset, origin } of matches.findings) {
        const line = lineAt(offset);
        const evidence = origin === undefined ? undefined : { path, line: lineAt(origin) };
        if (api === "post") {
          report.findings.push({ phase: "Python", path, line, origin: evidence,
            title: { key: "pythonSecretTitle" }, detail: { key: "pythonSecret" } });
          continue;
        }
        if (api === "exec" || api === "eval") {
          report.findings.push({ phase: "Python", path, line,
            origin: evidence, title: { key: "pythonDynamicTitle" }, detail: { key: "pythonDynamic" } });
          continue;
        }
        report.findings.push({ phase: "Python", path, line,
          title: { key: "pythonUnsafeLoadTitle", values: { api } }, detail: { key: "pythonUnsafeLoad", values: { api } } });
      }
    }
  }
  return report;
}
