import type { ScanReport } from "./index";
import { name, secretKey, sensitive, staticText } from "./source-signals";
import { call, identifier, literal, node, type Node } from "./syntax";

type Kind = "data" | "decode";
type Site = { path: string; line: number };
type Reference = { kind: "import"; path: string; key: string };
type Fields = { kind: "fields"; items: Map<string, Value>; invalid?: boolean };
type Invoke = { kind: "invoke"; callee: Reference; args: (Value | undefined)[]; path: string };
type Value = { kind: Kind | "env"; origin: Site } | Reference | Fields | Invoke
  | { kind: "parameter"; index: number }
  | { kind: "member"; target: Value; key: string }
  | { kind: "helper"; result?: Value; effects: Sink[] }
  | { kind: "serialized" | "promise" | "await"; value: Value };
type Sink = Site & { kind: Kind; value: Value; acceptsFields: boolean };
const extensions = ["js", "ts", "mjs", "mts", "cjs", "cts", "jsx", "tsx"];

// Resolve only against the pinned inventory. Never fetch an import or guess between matches.
function target(paths: Set<string>, path: string, spec: string) {
  if (!/^\.\.?\//.test(spec) || spec.length > 1024 || /[?#\\]/.test(spec)) return;
  const parts = path.split("/").slice(0, -1);
  for (const part of spec.split("/")) {
    if (!part || part === ".") continue;
    if (part !== "..") parts.push(part);
    else if (!parts.pop()) return;
  }
  const base = parts.join("/");
  if (paths.has(base)) return base;
  const candidates = extensions.flatMap(ext => [base + "." + ext, base + "/index." + ext]);
  if (/\.js$/.test(base)) candidates.push(base.slice(0, -3) + ".ts", base.slice(0, -3) + ".tsx");
  const found = candidates.filter(candidate => paths.has(candidate));
  return found.length === 1 ? found[0] : undefined;
}

function list(value: unknown): Node[] {
  return Array.isArray(value) ? value.filter(item => node(item)) : [];
}

function fieldKey(key: unknown, computed: unknown) {
  const n = node(key);
  if (n?.type === "NumericLiteral") return String(n.value);
  return (!computed && identifier(n)) || staticText(n);
}

function member(value: Value | undefined, key: string): Value | undefined {
  if (value?.kind === "fields") return value.invalid ? undefined : value.items.get(key);
  if (value?.kind === "env" && secretKey.test(key)) return { kind: "data", origin: value.origin };
  if (value && ["import", "invoke", "parameter", "member", "await"].includes(value.kind)) {
    return { kind: "member", target: value, key };
  }
}

// Keep compact symbolic values instead of retaining repository syntax trees.
export function sourceFlows(paths: Set<string>) {
  const modules = new Map<string, Map<string, Value>>();
  const sinks: Sink[] = [];
  const invocations: Invoke[] = [];
  const partial = new Set<string>();
  let retained = 0;

  function collect(path: string, root: Node) {
    const exports = new Map<string, Value>();
    const locals = new Map<string, Value>();
    const shadowed = new Set<string>();
    const api = new Map<string, string>();
    const aliases = new Map<string, string>();
    const entries = list(root.body);
    const site = (n: Node) => ({ path, line: n.loc?.start.line ?? 1 });

    function link(source: string, key: string): Value | undefined {
      if (!/^\.\.?\//.test(source)) return;
      const dest = target(paths, path, source);
      if (dest) return { kind: "import", path: dest, key };
      if (!/\.[a-z0-9]+$/i.test(source) || /\.[cm]?[jt]sx?$/i.test(source)) partial.add(path);
    }

    function bind(pattern: unknown, names = shadowed) {
      const todo = [node(pattern)];
      while (todo.length) {
        const n = todo.pop();
        if (!n) continue;
        const id = identifier(n);
        if (id) names.add(id);
        if (n.type === "ArrayPattern") for (const item of list(n.elements)) todo.push(item);
        if (n.type === "ObjectPattern") for (const p of list(n.properties)) todo.push(node(p.value ?? p.argument));
        if (n.type === "AssignmentPattern") todo.push(node(n.left));
        if (n.type === "RestElement") todo.push(node(n.argument));
      }
    }

    for (const entry of entries) {
      const decl = node(entry.declaration) ?? entry;
      bind(decl.id);
      for (const item of list(decl.declarations)) bind(item.id);
      const source = literal(entry.source);
      if (entry.type !== "ImportDeclaration" || entry.importKind === "type" || typeof source !== "string") continue;
      for (const spec of list(entry.specifiers)) {
        const local = identifier(spec.local);
        if (!local || spec.importKind === "type") continue;
        shadowed.add(local);
        const key = identifier(spec.imported) ?? "default";
        if (/^(?:node:)?fs(?:\/promises)?$/.test(source)) {
          const base = source.endsWith("/promises") ? "promises" : "fs";
          api.set(local, key === "default" ? base : base + "." + key);
        } else if (source === "axios" && key === "default") api.set(local, "axios");
        else if (spec.type !== "ImportNamespaceSpecifier") {
          const value = link(source, key);
          if (value) locals.set(local, value);
        }
      }
    }

    // A local binding masks imported APIs and module constants, even before its declaration.
    type Scope = { bound: Set<string>; values: Map<string, Value>; parent?: Scope };
    const functions = new Map<string, Node>();
    const active = new Set<Node>();
    let steps = 0;
    const budget = 100_000;
    function owner(scope: Scope | undefined, id: string) {
      while (scope && !scope.bound.has(id)) scope = scope.parent;
      return scope;
    }
    function isFunction(n?: Node) {
      return n && ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(n.type);
    }
    for (const entry of entries) {
      const decl = node(entry.declaration) ?? entry;
      const id = identifier(decl.id);
      if (id && isFunction(decl)) functions.set(id, decl);
      if (decl.kind === "const") for (const item of list(decl.declarations)) {
        const key = identifier(item.id);
        const fn = node(item.init);
        if (key && fn && isFunction(fn)) functions.set(key, fn);
      }
    }
    function builtin(value: unknown, scope?: Scope): string {
      const n = node(value);
      const id = identifier(n);
      if (id && owner(scope, id)) return "";
      if (id) return api.get(id) ?? (shadowed.has(id) ? "" : id);
      const obj = identifier(n?.object);
      if (!obj || owner(scope, obj)) return "";
      const base = api.get(obj) ?? (shadowed.has(obj) ? "" : obj);
      return (base === "window" || base === "globalThis" ? "" : base + ".") + name(n);
    }

    function bindValue(pattern: unknown, value: Value | undefined, values: Map<string, Value>, depth = 0) {
      if (!value) return;
      if (++steps > budget || depth > 16) { partial.add(path); return; }
      const n = node(pattern);
      const id = identifier(n);
      if (id) { values.set(id, value); return; }
      if (n?.type === "ObjectPattern") {
        for (const field of list(n.properties)) {
          const key = fieldKey(field.key, field.computed);
          if (key === undefined) { partial.add(path); continue; }
          bindValue(field.value, member(value, key), values, depth + 1);
        }
      } else if (n?.type === "ArrayPattern" && Array.isArray(n.elements)) {
        for (const [i, element] of n.elements.entries()) {
          if (element) bindValue(element, member(value, String(i)), values, depth + 1);
        }
      } else partial.add(path);
    }

    function unwrap(value?: Value): Value | undefined {
      if (value?.kind === "promise") return value.value;
      if (value && ["invoke", "member", "import", "parameter"].includes(value.kind)) return { kind: "await", value };
      return value;
    }

    function trace(value: unknown, depth = 0, scope?: Scope): Value | undefined {
      if (++steps > budget || depth > 16) { partial.add(path); return; }
      const n = node(value);
      if (!n) return;
      const next = (part: unknown) => trace(part, depth + 1, scope);
      const id = identifier(n);
      if (id) return (owner(scope, id)?.values ?? locals).get(id);
      if (n.type === "LogicalExpression") {
        const left = next(n.left);
        const test = node(n.left);
        if (test?.type === "BooleanLiteral" &&
            (n.operator === "&&" && !test.value || n.operator === "||" && test.value)) return left;
        const right = next(n.right);
        return right ?? left;
      }
      if (n.type === "ConditionalExpression") {
        next(n.test);
        const test = node(n.test);
        if (test?.type === "BooleanLiteral") return next(test.value ? n.consequent : n.alternate);
        const yes = next(n.consequent);
        const no = next(n.alternate);
        if (yes && no) partial.add(path);
        return yes ?? no;
      }
      if (n.type === "AssignmentExpression" || n.type === "UpdateExpression" || n.operator === "delete") {
        partial.add(path);
        const target = node(n.left ?? n.argument);
        const container = next(target?.object);
        if (container?.kind === "fields") container.invalid = true;
        return next(n.right);
      }
      if (n.type === "AwaitExpression") return unwrap(next(n.argument));
      if (n.type === "TSAsExpression" || n.type === "TSNonNullExpression") return next(n.expression);
      if (builtin(n, scope) === "process.env") return { kind: "env", origin: site(n) };
      if (n.type === "MemberExpression" || n.type === "OptionalMemberExpression") {
        const base = next(n.object);
        const key = fieldKey(n.property, n.computed);
        if (key === undefined) { if (base) partial.add(path); return; }
        return member(base, key);
      }
      if (n.type === "TemplateLiteral" || n.type === "BinaryExpression" && n.operator === "+") {
        const pieces = n.type === "TemplateLiteral" ? list(n.expressions) : [n.left, n.right];
        let found: Value | undefined;
        for (const piece of pieces) {
          const part = next(piece);
          if (!part) continue;
          if (part.kind === "fields" || part.kind === "promise") { partial.add(path); continue; }
          if (found) partial.add(path);
          found ??= part;
        }
        return found;
      }
      if (n.type === "ObjectExpression" || n.type === "ArrayExpression") {
        const items = new Map<string, Value>();
        if (n.type === "ArrayExpression" && Array.isArray(n.elements)) {
          for (const [index, child] of n.elements.entries()) {
            if (node(child)?.type === "SpreadElement") { partial.add(path); break; }
            const value = next(child);
            if (value) items.set(String(index), value);
          }
        } else {
          for (const field of list(n.properties)) {
            const key = fieldKey(field.key, field.computed);
            // Unknown overrides invalidate preceding properties, not later explicit ones.
            if (field.type !== "ObjectProperty" || key === undefined) {
              partial.add(path);
              items.clear();
              continue;
            }
            const value = next(field.value);
            if (value) items.set(key, value);
            else items.delete(key);
          }
        }
        if (items.size) return { kind: "fields", items };
        return;
      }
      if (!call(n) && n.type !== "NewExpression") return;
      const fn = builtin(n.callee, scope);
      const args = list(n.arguments);
      if (/^fs\.(?:readFileSync|readdirSync|createReadStream)$/.test(fn) && sensitive(args[0])) {
        return { kind: "data", origin: site(n) };
      }
      if (fn === "atob" || fn === "String.fromCharCode" ||
          fn === "Buffer.from" && /^(base64|hex)$/.test(staticText(args[1]) ?? "")) {
        return { kind: "decode", origin: site(n) };
      }
      if (fn === "JSON.stringify") {
        if (args.length !== 1) { partial.add(path); return; }
        const value = next(args[0]);
        if (value) return { kind: "serialized", value };
        return;
      }
      if (fn === "JSON.parse") {
        const value = next(args[0]);
        if (args.length === 1 && value?.kind === "serialized") return value.value;
        if (value) partial.add(path);
        return;
      }
      if (fn === "Promise.resolve") {
        const value = next(args[0]);
        if (value) return { kind: "promise", value };
        return;
      }
      const receiver = node(n.callee)?.object;
      if ((fn === "promises.readFile" || (builtin(receiver, scope) === "fs.promises" &&
          name(n.callee) === "readFile")) && sensitive(args[0])) {
        return { kind: "promise", value: { kind: "data", origin: site(n) } };
      }
      if (fn === "fs.readFile" && sensitive(args[0])) {
        const cb = args.at(-1);
        const key = identifier(cb);
        const callback = key && !owner(scope, key) ? functions.get(key) : cb;
        if (callback && isFunction(callback)) inspectFunction(callback, [undefined, { kind: "data", origin: site(n) }], key ? undefined : scope);
        else partial.add(path);
        return;
      }
      if (name(n.callee) === "then") {
        const promise = next(receiver);
        const cb = args[0];
        const key = identifier(cb);
        const callback = key && !owner(scope, key) ? functions.get(key) : cb;
        if (promise?.kind !== "promise" || !callback || !isFunction(callback)) {
          partial.add(path);
          if (cb && isFunction(cb)) inspectFunction(cb, [], scope);
          return;
        }
        const returned = inspectFunction(callback, [promise.value], key ? undefined : scope);
        if (returned) return { kind: "promise", value: returned };
        return;
      }
      if (name(n.callee) === "toString" && !args.length) return next(node(n.callee)?.object);
      const kind = fn === "fetch" || /^axios\.(?:post|put|patch)$/.test(fn) ? "data"
        : fn === "eval" || fn === "Function" ? "decode" : undefined;
      const callee = identifier(n.callee);
      const helper = callee && !owner(scope, callee) ? functions.get(callee) : undefined;
      if (helper) {
        if (args.some(arg => arg.type === "SpreadElement")) { partial.add(path); return; }
        const returned = inspectFunction(helper, args.map(next));
        if (helper.async && returned && returned.kind !== "promise") return { kind: "promise", value: returned };
        return returned;
      }
      if (!kind) {
        if (fn === "Object.assign" || ["push", "pop", "shift", "unshift", "splice", "reverse", "sort", "fill"].includes(name(n.callee))) {
          const target = next(fn === "Object.assign" ? args[0] : receiver);
          if (target?.kind === "fields") target.invalid = true;
          partial.add(path);
          return;
        }
        for (const arg of args) {
          if (isFunction(arg)) inspectFunction(arg, [], scope);
        }
        const immediate = node(n.callee);
        if (immediate && isFunction(immediate)) return inspectFunction(immediate, args.map(next), scope);
        const ref = callee && !owner(scope, callee) ? locals.get(callee) : undefined;
        if (ref?.kind === "import") {
          if (args.some(arg => arg.type === "SpreadElement") || ++retained > 50000) { partial.add(path); return; }
          const value: Invoke = { kind: "invoke", callee: ref, args: args.map(next), path };
          invocations.push(value);
          return value;
        }
        return;
      }
      const argument = fn === "Function" ? args.at(-1) : kind === "decode" ? args[0] : args[1];
      const payload = next(argument);
      const input = fn === "fetch" ? member(payload, "body") : payload;
      if (!input && argument && (call(argument) || argument.type === "SpreadElement")) partial.add(path);
      if (fn === "fetch" && argument?.type === "ObjectExpression") {
        for (const field of list(argument.properties)) {
          if (fieldKey(field.key, field.computed) !== "body") continue;
          const content = node(field.value);
          if (!input && content && call(content) && builtin(content.callee, scope) !== "JSON.stringify") partial.add(path);
        }
      }
      if (input) {
        if (retained++ < 50000) sinks.push({ ...site(n), kind, value: input, acceptsFields: fn.startsWith("axios.") });
        else partial.add(path);
      }
    }

    for (const entry of entries) {
      const decl = node(entry.declaration) ?? entry;
      if (decl.type === "VariableDeclaration") {
        for (const item of list(decl.declarations)) {
          const value = trace(item.init);
          if (!value) continue;
          if (decl.kind !== "const") { partial.add(path); continue; }
          bindValue(item.id, value, locals);
          if (entry.type === "ExportNamedDeclaration") bindValue(item.id, value, exports);
        }
      } else if (entry.type === "ExportDefaultDeclaration") {
        const value = trace(decl);
        if (value) exports.set("default", value);
      } else if (entry.type === "ExportNamedDeclaration" && entry.exportKind !== "type") {
        for (const spec of list(entry.specifiers)) {
          const from = identifier(spec.local);
          const to = identifier(spec.exported);
          if (!from || !to || spec.exportKind === "type") continue;
          const source = literal(entry.source);
          if (typeof source !== "string") aliases.set(to, from);
          else {
            const value = link(source, from);
            if (value) exports.set(to, value);
          }
        }
      } else if (entry.type !== "ImportDeclaration" && !isFunction(entry) && !entry.type.startsWith("TS")) {
        walk(entry, { bound: new Set(), values: new Map() }, [], 0);
      }
    }

    // A true result means every visited branch terminates. Loops are sampled once.
    function walk(stmt: Node | undefined, scope: Scope, returns: Value[], depth: number): boolean {
      if (!stmt) return false;
      if (depth > 32 || ++steps > budget) { partial.add(path); return false; }
      const visit = (child: unknown, local = scope) => walk(node(child), local, returns, depth + 1);
      const read = (expr: unknown) => trace(expr, 0, scope);
      switch (stmt.type) {
        case "BlockStatement": {
          const local: Scope = { parent: scope, bound: new Set(), values: new Map() };
          const statements = list(stmt.body);
          for (const item of statements) {
            bind(item.id, local.bound);
            for (const decl of list(item.declarations)) bind(decl.id, local.bound);
          }
          for (const item of statements) {
            if (visit(item, local)) return true;
            if (steps > budget) break;
          }
          return false;
        }
        case "VariableDeclaration":
          for (const item of list(stmt.declarations)) {
            const value = read(item.init);
            if (value && stmt.kind === "const") bindValue(item.id, value, scope.values);
            else if (value || isFunction(node(item.init)) || stmt.kind === "var") partial.add(path);
          }
          break;
        case "ExpressionStatement": read(stmt.expression); break;
        case "ReturnStatement": {
          const value = read(stmt.argument);
          if (value) returns.push(value);
          return true;
        }
        case "ThrowStatement": read(stmt.argument); return true;
        case "IfStatement": {
          read(stmt.test);
          const test = node(stmt.test);
          if (test?.type === "BooleanLiteral") return visit(test.value ? stmt.consequent : stmt.alternate);
          const yes = visit(stmt.consequent);
          const no = visit(stmt.alternate);
          return yes && no;
        }
        case "ForStatement": case "ForOfStatement": case "ForInStatement":
        case "WhileStatement": case "DoWhileStatement": {
          partial.add(path);
          const loop: Scope = { parent: scope, bound: new Set(), values: new Map() };
          const init = node(stmt.init ?? stmt.left);
          if (init?.type === "VariableDeclaration") {
            for (const item of list(init.declarations)) bind(item.id, loop.bound);
            visit(init, loop);
          } else read(init);
          const test = node(stmt.test);
          trace(test, 0, loop);
          if (stmt.type === "DoWhileStatement" || test?.type !== "BooleanLiteral" || test.value) visit(stmt.body, loop);
          break;
        }
        case "TryStatement": {
          // Exceptions and finally can change reachability. Preserve evidence from each arm.
          partial.add(path);
          visit(stmt.block);
          const handler = node(stmt.handler);
          if (handler) {
            const caught: Scope = { parent: scope, bound: new Set(), values: new Map() };
            bind(handler.param, caught.bound);
            visit(handler.body, caught);
          }
          visit(stmt.finalizer);
          break;
        }
        case "EmptyStatement": break;
        default: partial.add(path);
      }
      return false;
    }

    // Each call gets a fresh lexical frame. Caller-local names never shadow module bindings.
    function inspectFunction(fn: Node, args: (Value | undefined)[] = [], parent?: Scope): Value | undefined {
      if (active.has(fn) || active.size >= 8 || steps > budget) { partial.add(path); return; }
      const body = node(fn.body);
      if (!body) return;
      active.add(fn);
      try {
        const scope: Scope = { parent, bound: new Set(), values: new Map() };
        if (fn.type === "FunctionExpression") bind(fn.id, scope.bound);
        for (const [i, param] of list(fn.params).entries()) {
          bind(param, scope.bound);
          bindValue(param, args[i], scope.values);
        }
        if (body.type !== "BlockStatement") return trace(body, 0, scope);
        const returns: Value[] = [];
        walk(body, scope, returns, 0);
        if (returns.length > 1) partial.add(path);
        return returns[0];
      } finally { active.delete(fn); }
    }
    for (const fn of functions.values()) inspectFunction(fn);
    for (const entry of entries) {
      const fn = node(entry.declaration);
      if (fn && isFunction(fn) && !identifier(fn.id)) inspectFunction(fn);
    }
    // Summarize exported functions with symbolic parameters. Discard syntax after this file.
    function summarize(fn: Node): Value {
      const start = sinks.length;
      const invocationStart = invocations.length;
      const result = inspectFunction(fn, list(fn.params).map((_, index) => ({ kind: "parameter", index })));
      if (invocations.length > invocationStart) {
        invocations.length = invocationStart;
        partial.add(path);
      }
      return { kind: "helper", result: fn.async && result ? { kind: "promise", value: result } : result,
        effects: sinks.splice(start) };
    }
    for (const entry of entries) {
      const decl = node(entry.declaration);
      if (entry.type === "ExportDefaultDeclaration" && decl && isFunction(decl)) {
        exports.set("default", summarize(decl));
      }
      if (entry.type === "ExportNamedDeclaration" && decl) {
        for (const item of [decl, ...list(decl.declarations)]) {
          const id = identifier(item.id);
          if (id && functions.has(id)) aliases.set(id, id);
        }
      }
    }
    for (const [key, local] of aliases) {
      const fn = functions.get(local);
      if (fn) { exports.set(key, summarize(fn)); continue; }
      const value = locals.get(local);
      if (value) exports.set(key, value);
    }
    retained += exports.size;
    if (retained > 50000) partial.add(path);
    else if (exports.size) modules.set(path, exports);
  }

  function finish(report: ScanReport) {
    const emitted = new Set<string>();
    type Frame = (Value | undefined)[];
    let steps = 0;
    function resolve(value: Value | undefined, chain: string[], args: Frame, depth: number): Value | undefined {
      if (!value) return;
      if (++steps > 250_000 || depth > 32) { partial.add(chain[0]); return; }
      const next = (item?: Value) => resolve(item, chain, args, depth + 1);
      switch (value.kind) {
        case "parameter": return args[value.index];
        case "member": return member(next(value.target), value.key);
        case "import": {
          if (chain.length > 12) { partial.add(chain[0]); return; }
          chain.push(value.path);
          const target = modules.get(value.path)?.get(value.key);
          if (!target) partial.add(chain[0]);
          return next(target);
        }
        case "invoke": {
          const helper = next(value.callee);
          if (helper?.kind !== "helper") { partial.add(chain[0]); return; }
          const frame = value.args.map(next);
          return resolve(helper.result, chain, frame, depth + 1);
        }
        case "fields": {
          if (value.invalid) { partial.add(chain[0]); return; }
          const items = new Map<string, Value>();
          for (const [key, item] of value.items) {
            const resolved = next(item);
            if (resolved) items.set(key, resolved);
            if (steps > 250_000) break;
          }
          return { kind: "fields", items };
        }
        case "promise": {
          const result = next(value.value);
          if (result) return { kind: "promise", value: result };
          return;
        }
        case "await": {
          const result = next(value.value);
          return result?.kind === "promise" ? result.value : result;
        }
        case "serialized": {
          const payload = next(value.value);
          if (payload) return { kind: "serialized", value: payload };
          return;
        }
        default: return value;
      }
    }

    function originOf(value: Value | undefined, kind: Kind, walkFields: boolean, path: string, depth = 0): Site | undefined {
      if (!value) return;
      if (++steps > 250_000 || depth > 32) { partial.add(path); return; }
      if (value.kind === kind || kind === "data" && value.kind === "env") return value.origin;
      if (value.kind === "serialized" && kind === "data") return originOf(value.value, kind, true, path, depth + 1);
      if (walkFields && value.kind === "fields") {
        for (const field of value.items.values()) {
          const site = originOf(field, kind, true, path, depth + 1);
          if (steps > 250_000) break;
          if (site) return site;
        }
      }
    }
    function emit(sink: Sink, args: Frame, chain = [sink.path]) {
      const value = resolve(sink.value, chain, args, 0);
      if (value?.kind === "fields" && !sink.acceptsFields) partial.add(sink.path);
      const origin = originOf(value, sink.kind, sink.acceptsFields, sink.path);
      if (!origin) return;
      if (origin.path !== chain.at(-1)) chain.push(origin.path);
      const key = JSON.stringify([sink.path, sink.line, sink.kind, origin.path, origin.line]);
      if (emitted.has(key)) return;
      emitted.add(key);
      const values = { origin: origin.path + ":" + origin.line };
      report.findings.push({
        phase: "Source", path: sink.path, line: sink.line, origin,
        chain: chain.length > 1 ? chain.reverse() : undefined,
        title: { key: sink.kind === "data" ? "sourceFlowTitle" : "sourceDecodeTitle" },
        detail: { key: sink.kind === "data" ? "sourceFlow" : "sourceDecode", values },
      });
    }
    for (const sink of sinks) emit(sink, []);
    for (const invocation of invocations) {
      const chain = [invocation.path];
      const helper = resolve(invocation.callee, chain, [], 0);
      if (helper?.kind !== "helper") { partial.add(invocation.path); continue; }
      const effectsChain = [...chain].reverse();
      const frame = invocation.args.map(value => resolve(value, chain, [], 0));
      for (const sink of helper.effects) {
        emit(sink, frame, [...effectsChain]);
        if (steps > 250_000) break;
      }
    }
    for (const check of report.checks) {
      if (check.status === "checked" && partial.has(check.path)) {
        check.status = "unavailable";
        check.reason = { key: "sourceFlowPartial" };
      }
    }
  }
  return { collect, finish };
}
