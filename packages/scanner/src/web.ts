import { orderedReads } from "./ordered-reads";
import { type Node, node, children, identifier, literal, member, call } from "./syntax";
import { parse } from "@babel/parser";
import { parse as parseHtml } from "parse5";
import type { FileResult, ScanMessage, ScanReport } from "./index";

const htmlPath = /\.html?$/i;
const scriptPath = /\.(?:m?js(?:\.download)?|jsx)$/i;
const entryPoints = /^(?:public\/)?index\.html?$/i;
const readmePath = /(?:^|\/)readme(?:\.(?:md|markdown|rst|txt|mdx))?$/i;
const coveragePath = "*.html / *.htm / *.js / *.mjs / *.jsx / README";

export type WebSources<Reason extends ScanMessage> =
  | { status: "unavailable"; reason: Reason }
  | { status: "read"; paths: string[]; truncated: boolean; batchSize?: 4 | 6 | 10; read(path: string): Promise<FileResult<Reason>> };

function callable(syntax: Node | undefined): syntax is Node & { type: "ArrowFunctionExpression" | "FunctionExpression" | "FunctionDeclaration" } {
  return syntax?.type === "ArrowFunctionExpression" || syntax?.type === "FunctionExpression" ||
    syntax?.type === "FunctionDeclaration";
}

function overwriteLine(handler: Node) {
  if (!Array.isArray(handler.params)) return;
  const event = identifier(handler.params[0]);
  const body = node(handler.body);
  if (!event || !body) return;

  let write: number | undefined;
  let cancelsCopy = false;
  const pending = [body];
  while (pending.length) {
    const syntax = pending.pop()!;
    if (callable(syntax) || syntax.type.endsWith("Method") || syntax.type.startsWith("Class")) continue;
    if (call(syntax)) {
      const prevent = member(syntax.callee, "preventDefault");
      if (prevent && identifier(prevent.object) === event) cancelsCopy = true;

      const set = member(syntax.callee, "setData");
      const clipboard = member(set?.object, "clipboardData");
      if (clipboard && identifier(clipboard.object) === event && Array.isArray(syntax.arguments) &&
          syntax.arguments.length >= 2 && literal(syntax.arguments[0]) === "text/plain" && syntax.loc) {
        write = Math.min(write ?? Infinity, syntax.loc.start.line);
      }
    }
    if (write !== undefined && cancelsCopy) return write;
    for (const child of children(syntax)) pending.push(child);
  }
}

type Scope = { parent?: Scope; bindings: Map<string, Node | undefined> };

function bind(scope: Scope, pattern: unknown, handler?: Node) {
  const syntax = node(pattern);
  const name = identifier(syntax);
  if (name) {
    scope.bindings.set(name, handler);
  } else if (syntax) {
    switch (syntax.type) {
      case "AssignmentPattern": bind(scope, syntax.left); break;
      case "RestElement": bind(scope, syntax.argument); break;
      case "ArrayPattern":
        if (Array.isArray(syntax.elements)) for (const entry of syntax.elements) bind(scope, entry);
        break;
      case "ObjectPattern":
        if (Array.isArray(syntax.properties)) {
          for (const prop of syntax.properties) bind(scope, node(prop)?.value ?? node(prop)?.argument);
        }
        break;
    }
  }
}

function resolve(scope: Scope | undefined, name: string) {
  for (; scope; scope = scope.parent) {
    if (scope.bindings.has(name)) return scope.bindings.get(name);
  }
}

function inspectScript(text: string): number | "invalid" | undefined {
  let root: Node;
  try {
    root = parse(text, { sourceType: "unambiguous", attachComment: false, plugins: ["jsx"] }).program as unknown as Node;
  } catch {
    return "invalid";
  }

  const registrations: { handler: Node; scope: Scope }[] = [];
  const pending: { syntax: Node; scope: Scope; functionScope: Scope }[] = [];
  const global: Scope = { bindings: new Map() };
  pending.push({ syntax: root, scope: global, functionScope: global });

  while (pending.length) {
    let { syntax, scope, functionScope } = pending.pop()!;
    if (syntax.type === "FunctionDeclaration") bind(scope, syntax.id, syntax);
    if (syntax.type === "ClassDeclaration") bind(scope, syntax.id);
    if (Array.isArray(syntax.params)) {
      functionScope = scope = { parent: scope, bindings: new Map() };
      bind(scope, syntax.id);
      for (const param of syntax.params) bind(scope, param);
    } else if (["BlockStatement", "CatchClause", "ForStatement", "ForOfStatement", "ForInStatement", "SwitchStatement"].includes(syntax.type)) {
      scope = { parent: scope, bindings: new Map() };
      if (syntax.type === "CatchClause") bind(scope, syntax.param);
    }
    if (syntax.type === "VariableDeclaration" && Array.isArray(syntax.declarations)) {
      for (const decl of syntax.declarations) {
        const init = node(node(decl)?.init);
        bind(syntax.kind === "var" ? functionScope : scope, node(decl)?.id,
          syntax.kind === "const" && callable(init) ? init : undefined);
      }
    }
    if (syntax.type === "ImportDeclaration" && Array.isArray(syntax.specifiers)) {
      for (const specifier of syntax.specifiers) bind(scope, node(specifier)?.local);
    }
    if (call(syntax) && Array.isArray(syntax.arguments) && literal(syntax.arguments[0]) === "copy") {
      const listener = member(syntax.callee, "addEventListener");
      const target = identifier(listener?.object);
      const handler = node(syntax.arguments[1]);
      if ((target === "document" || target === "window") && handler) registrations.push({ handler, scope });
    }
    for (const child of children(syntax)) pending.push({ syntax: child, scope, functionScope });
  }

  let firstLine: number | undefined;
  const inspected = new Set<Node>();
  for (const registration of registrations) {
    const name = identifier(registration.handler);
    const handler = name ? resolve(registration.scope, name) : registration.handler;
    if (!callable(handler) || inspected.has(handler)) continue;
    inspected.add(handler);
    const line = overwriteLine(handler);
    if (line !== undefined) firstLine = Math.min(firstLine ?? Infinity, line);
  }
  return firstLine;
}

function localScriptPath(page: string, src: string) {
  const path = src.trim().split(/[?#]/, 1)[0];
  if (!path || path.startsWith("//") || /[:\\\u0000-\u001f\u007f]/.test(path)) return;
  const segments = path.startsWith("/") ? [] : page.split("/").slice(0, -1);
  for (const encoded of path.replace(/^\//, "").split("/")) {
    let part: string;
    try { part = decodeURIComponent(encoded); }
    catch { return; }
    if (part === ".") continue;
    if (part === "..") {
      if (segments.pop() === undefined) return;
    } else {
      if (!part || /[/:\\?#\u0000-\u001f\u007f\ud800-\udfff]/u.test(part)) return;
      segments.push(part);
    }
  }
  const file = segments.join("/");
  if (scriptPath.test(file)) return file;
}

function pageScripts(html: string) {
  const root = parseHtml(html, { sourceCodeLocationInfo: true });
  const pending = [...root.childNodes].reverse();
  const scripts: ({ src: string } | { text: string; lineOffset: number })[] = [];
  let hasBase = false;

  while (pending.length) {
    const element = pending.pop()!;
    if ("childNodes" in element) {
      for (let i = element.childNodes.length - 1; i >= 0; i--) pending.push(element.childNodes[i]);
    }
    if (!("tagName" in element) || element.namespaceURI !== "http://www.w3.org/1999/xhtml") continue;
    if (element.tagName === "base" && element.attrs.some(attr => attr.name === "href")) hasBase = true;
    if (element.tagName !== "script") continue;
    const type = element.attrs.find(attr => attr.name === "type")?.value.trim().toLowerCase();
    if (type && !["module", "text/javascript", "application/javascript", "text/ecmascript", "application/ecmascript"].includes(type)) continue;
    const src = element.attrs.find(attr => attr.name === "src");
    if (src) {
      scripts.push({ src: src.value });
    } else {
      const text = element.childNodes.map(child => child.nodeName === "#text" && "value" in child ? child.value : "").join("");
      const lineOffset = (element.sourceCodeLocation?.startTag?.endLine ?? 1) - 1;
      scripts.push({ text, lineOffset });
    }
  }
  return { scripts, hasBase };
}

// Match literal, single-line examples only. Treat all links and commands as text.
// Split at pipe boundaries to avoid repeatedly scanning long lines for a matching sink.
function inspectReadme(path: string, text: string, findings: ScanReport["findings"]) {
  const download = /(?:^|[\s`$(>])(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)(?:\.exe)?\s+/i;
  const interpreter = /^\s*(?:sudo\s+)?(?:\/bin\/)?(?:ba|z)?sh\b|^\s*(?:python3?|node|iex|invoke-expression|powershell|pwsh)\b/i;
  const encoded = /(?:^|[\s`$(>])(?:powershell|pwsh)(?:\.exe)?\s+(?:-[\w-]+\s+){0,8}-(?:e|enc|encodedcommand)\s+[A-Za-z0-9+/]{8,}={0,2}/i;
  let pipeReported = false;
  let encodedReported = false;
  for (const [index, line] of text.split(/\r\n?|\n/).entries()) {
    if (!pipeReported && line.includes("|")) {
      const commands = line.split(/([;&|])/);
      for (let i = 1; i < commands.length; i += 2) {
        if (commands[i] === "|" && interpreter.test(commands[i + 1]) && download.test(commands[i - 1])) {
          findings.push({ phase: "Web", path, line: index + 1, title: { key: "readmePipeTitle" }, detail: { key: "readmePipe" } });
          pipeReported = true;
          break;
        }
      }
    }
    if (!encodedReported && encoded.test(line)) {
      findings.push({ phase: "Web", path, line: index + 1, title: { key: "readmeEncodedTitle" }, detail: { key: "readmeEncoded" } });
      encodedReported = true;
    }
    if (pipeReported && encodedReported) break;
  }
}

export type WebProgress = { processed: number; findings: number };

export async function analyzeWeb<Reason extends ScanMessage>(
  sources: WebSources<Reason>,
  onProgress?: (progress: WebProgress) => void,
): Promise<ScanReport<Reason>> {
  const result: ScanReport<Reason> = { findings: [], checks: [] };
  if (sources.status === "unavailable") {
    result.checks.push({ path: coveragePath, status: "unavailable", reason: sources.reason });
    return result;
  }
  const filesPerBatch = sources.batchSize ?? 6;
  const pages = sources.paths.filter(path => htmlPath.test(path)).sort();
  const readmes = sources.paths.filter(path => readmePath.test(path)).sort();
  const scriptFiles = sources.paths.filter(path => scriptPath.test(path)).sort();
  if (sources.truncated) {
    result.checks.push({ path: coveragePath, status: "unavailable", reason: { key: "webTreeTruncated" } });
  } else if (!pages.length && !scriptFiles.length && !readmes.length) {
    result.checks.push({ path: coveragePath, status: "missing" });
  }
  const seenScripts = new Set<string>();
  const read = sources.read;
  let processed = 0;

  function reportProgress(count: number) {
    processed += count;
    onProgress?.({ processed, findings: result.findings.length });
  }

  function inspect(path: string, text: string, lineOffset = 0, page?: string) {
    const line = inspectScript(text);
    if (line === "invalid") return false;
    if (line !== undefined) result.findings.push({
      phase: "Web",
      title: { key: "clipboardTitle" },
      path,
      line: line + lineOffset,
      chain: page ? [page, path] : undefined,
      detail: { key: "clipboardOverwrite" },
    });
    return true;
  }

  function recordRead(path: string, file: Exclude<FileResult<Reason>, { status: "read" }>) {
    result.checks.push(file.status === "missing" ? { path, status: "missing" } : { path, ...file });
  }

  function checkPage(page: string, file: FileResult<Reason>) {
    if (file.status !== "read") {
      recordRead(page, file);
      return [];
    }

    const { scripts: tags, hasBase } = pageScripts(file.text);
    result.checks.push({ path: page, status: "checked" });
    const scripts: { path: string; page?: string }[] = [];
    let unsupported = false;
    let invalidInline = false;
    for (const tag of tags) {
      if ("src" in tag) {
        const path = hasBase ? undefined : localScriptPath(page, tag.src);
        if (!path) unsupported = true;
        else if (!seenScripts.has(path)) {
          seenScripts.add(path);
          scripts.push({ path, page });
        }
      } else if (tag.text.trim() && !inspect(page, tag.text, tag.lineOffset)) {
        invalidInline = true;
      }
    }
    if (unsupported) result.checks.push({ path: page, status: "unavailable", reason: { key: "webScriptUnsupported" } });
    if (invalidInline) result.checks.push({ path: page, status: "unavailable", reason: { key: "webScriptParse" } });
    return scripts;
  }

  async function checkScripts(scripts: { path: string; page?: string }[]) {
    let completed = 0;
    await orderedReads(scripts, filesPerBatch, ({ path }) => read(path), ({ path, page }, file) => {
      if (file.status !== "read") recordRead(path, file);
      else if (inspect(path, file.text, 0, page)) result.checks.push({ path, status: "checked" });
      else result.checks.push({ path, status: "unavailable", reason: { key: "webScriptParse" } });
      if (++completed % filesPerBatch === 0) reportProgress(filesPerBatch);
    });
    if (completed % filesPerBatch) reportProgress(completed % filesPerBatch);
  }

  async function checkPages(paths: string[]) {
    for (let index = 0; index < paths.length; index += filesPerBatch) {
      const batch = paths.slice(index, index + filesPerBatch);
      const files = await Promise.all(batch.map(path => read(path)));
      const scripts = batch.flatMap((path, offset) => checkPage(path, files[offset]));
      reportProgress(batch.length);
      await checkScripts(scripts);
    }
  }

  for (let index = 0; index < readmes.length; index += filesPerBatch) {
    const batch = readmes.slice(index, index + filesPerBatch);
    const files = await Promise.all(batch.map(path => read(path)));
    for (const [offset, path] of batch.entries()) {
      const file = files[offset];
      if (file.status !== "read") recordRead(path, file);
      else {
        result.checks.push({ path, status: "checked" });
        inspectReadme(path, file.text, result.findings);
      }
    }
    reportProgress(batch.length);
  }

  await checkPages(pages.filter(path => entryPoints.test(path)));
  await checkPages(pages.filter(path => !entryPoints.test(path)));
  await checkScripts(scriptFiles.filter(path => !seenScripts.has(path)).map(path => ({ path })));
  return result;
}
