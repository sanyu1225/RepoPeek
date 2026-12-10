import { parser } from "@lezer/python";
import type { FileResult, ScanMessage, ScanReport } from "./index";

type PythonSources<Reason extends ScanMessage> =
  | { status: "unavailable"; reason: Reason }
  | { status: "read"; paths: string[]; truncated: boolean; read(path: string): Promise<FileResult<Reason>> };

type Node = ReturnType<typeof parser.parse>["topNode"];
type Library = "pickle" | "joblib";
type Method = "load" | "loads";
type Binding = { library: Library; method?: Method };
type Scope = {
  kind: "module" | "function" | "class";
  parent?: Scope;
  bindings: Map<string, { offset: number; binding?: Binding }[]>;
  wildcardOffsets: number[];
};

const pathLabel = "setup.py / __main__.py / Streamlit and application entries";
const startupPath = /^(?:setup|app|main|server|manage|wsgi|asgi|home|streamlit_app)\.py$|(?:^|\/)__main__\.py$|^pages\/.+\.py$/i;
const filesPerBatch = 6;

function children(node: Node) {
  const result: Node[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name !== "Comment") result.push(child);
  }
  return result;
}

function bind(scope: Scope, name: string, offset: number, binding?: Binding) {
  const event = { offset, binding };
  const previous = scope.bindings.get(name);
  if (previous) previous.push(event);
  else scope.bindings.set(name, [event]);
}

function lookup(scope: Scope | undefined, name: string, offset: number): Binding | undefined {
  for (let current = scope; current; current = current.parent) {
    const history = current.bindings.get(name);
    let latest: { offset: number; binding?: Binding } | undefined;
    for (const event of history ?? []) {
      if (event.offset <= offset && (!latest || event.offset >= latest.offset)) latest = event;
    }
    if (current.wildcardOffsets.some(at => at <= offset && (!latest || at >= latest.offset))) return undefined;
    if (latest || (history && current.kind === "function")) return latest?.binding;
  }
}

function library(name: string): Library | undefined {
  if (name === "pickle" || name === "joblib") return name;
}

function loadMethod(module: Library, name: string): Method | undefined {
  if (name === "load" || (module === "pickle" && name === "loads")) return name;
}

function inspectPython(source: string) {
  const tree = parser.parse(source);
  let invalid = false;
  tree.iterate({ enter: node => { if (node.type.isError) invalid = true; } });
  if (invalid) return undefined;

  const text = (node: Node) => source.slice(node.from, node.to);
  const calls: { callee: Node; scope: Scope; offset: number }[] = [];
  const findings: { api: string; offset: number }[] = [];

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
        const method = module && loadMethod(module, name);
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
      let operator = parts.length - 1;
      while (operator >= 0 && !["AssignOp", "UpdateOp"].includes(parts[operator].name)) operator--;
      const targets = operator < 0 ? parts.slice(0, 1) : parts.slice(0, operator);
      for (const target of targets) {
        if (target.name === "MemberExpression" && target.lastChild?.name === "PropertyName" &&
            ["load", "loads"].includes(text(target.lastChild)) && target.firstChild) {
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
    if (node.name === "CallExpression" && parts[0]) calls.push({ callee: parts[0], scope, offset: node.from });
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

  for (const { callee, scope, offset } of calls) {
    const target = unwrap(callee);
    if (target.name === "VariableName") {
      const binding = lookup(scope, text(target), offset);
      if (binding?.method) findings.push({ api: `${binding.library}.${binding.method}`, offset });
    } else if (target.name === "MemberExpression" && target.firstChild && target.lastChild?.name === "PropertyName") {
      const receiver = unwrap(target.firstChild);
      if (receiver.name !== "VariableName") continue;
      const binding = lookup(scope, text(receiver), offset);
      const method = binding && !binding.method && loadMethod(binding.library, text(target.lastChild));
      if (binding && method) findings.push({ api: `${binding.library}.${method}`, offset });
    }
  }
  return findings;
}

export async function analyzePython<Reason extends ScanMessage>(sources: PythonSources<Reason>): Promise<ScanReport<Reason>> {
  const report: ScanReport<Reason> = { findings: [], checks: [] };
  if (sources.status === "unavailable") {
    report.checks.push({ path: pathLabel, status: "unavailable", reason: sources.reason });
    return report;
  }
  const paths = sources.paths.filter(path => startupPath.test(path)).sort();
  if (sources.truncated) report.checks.push({ path: pathLabel, status: "unavailable", reason: { key: "webTreeTruncated" } });
  else if (!paths.length) report.checks.push({ path: pathLabel, status: "missing" });

  for (let index = 0; index < paths.length; index += filesPerBatch) {
    const batch = paths.slice(index, index + filesPerBatch);
    const files = await Promise.all(batch.map(path => sources.read(path)));
    for (const [offset, path] of batch.entries()) {
      const file = files[offset];
      if (file.status !== "read") {
        report.checks.push({ path, ...file });
        continue;
      }
      const matches = inspectPython(file.text);
      if (!matches) {
        report.checks.push({ path, status: "unavailable", reason: { key: "pythonParse" } });
        continue;
      }
      report.checks.push({ path, status: "checked" });
      let line = 1;
      const breaks = file.text.matchAll(/\r\n|\n|\r/g);
      let nextBreak = breaks.next();
      for (const { api, offset } of matches) {
        while (!nextBreak.done && nextBreak.value.index < offset) {
          line++;
          nextBreak = breaks.next();
        }
        report.findings.push({ phase: "Python", path, line,
          title: { key: "pythonUnsafeLoadTitle", values: { api } }, detail: { key: "pythonUnsafeLoad", values: { api } } });
      }
    }
  }
  return report;
}
