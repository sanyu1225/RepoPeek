import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeSource } from "../src/source";

async function trace(text: string, rest: Record<string, string> = {}) {
  const files: Record<string, string> = { "demo.ts": text, ...rest };
  const report = await analyzeSource({
    status: "read", paths: Object.keys(files), truncated: false,
    async read(path) { return { status: "read", text: files[path] }; },
  });
  return {
    flows: report.findings.filter(f => f.detail.key === "sourceFlow"),
    partial: report.checks.filter(c => c.reason?.key === "sourceFlowPartial").map(c => c.path),
  };
}

test("member access and serialized objects cite the original value and each request separately", async () => {
  const result = await trace([
    'const data = { label: process.env.DEMO_TOKEN, public: "sample" };',
    'fetch("/demo", {body:data.label});',
    'fetch("/demo", {body:JSON.stringify(data)});',
    'fetch("/demo", {body:data.public});',
    'fetch("/demo", {body:JSON.stringify([data.public])});',
    'fetch("/demo", {body:JSON.parse(JSON.stringify(data)).label});',
  ].join("\n"));
  assert.deepEqual(result.flows.map(f => [f.origin?.line, f.line]), [[1, 2], [1, 3], [1, 6]]);
  assert.deepEqual(result.partial, []);
  assert.doesNotMatch(JSON.stringify(result), /DEMO_TOKEN/);
});

test("nested destructuring and static computed keys preserve index and lexical bindings", async () => {
  const result = await trace([
    'const a = [,"demo",{label:process.env.DEMO_TOKEN}];',
    'const [,safe,{label: value}] = a;',
    'fetch("/demo",{body:safe});',
    'fetch("/demo",{body:value});',
    'fetch("/demo",{body:a[2]["la" + "bel"]});',
    'function demo({value}) {fetch("/demo",{body:value})}',
    'demo({value:safe})',
  ].join("\n"));
  assert.deepEqual(result.flows.map(f => f.line), [4, 5]);
  assert.deepEqual(result.partial, []);
});

test("ES module helpers keep request and origin files distinct, including a re-export", async () => {
  const result = await trace([
    'import {transmit} from "./alias";',
    'import demo from "./read";',
    'const data = await demo();',
    'transmit({ label: data });',
    'transmit({ other: data });',
  ].join("\n"), {
    "alias.ts": 'export {send as transmit} from "./request"',
    "request.ts": 'export function send({label}) {\nfetch("/demo",{body:JSON.stringify({label})});\n}',
    "read.ts": 'export default async function read(){\nreturn process.env.DEMO_TOKEN;\n}',
  });
  assert.equal(result.flows.length, 1);
  assert.deepEqual(result.flows[0].origin, { path: "read.ts", line: 2 });
  assert.equal(result.flows[0].path, "request.ts");
  assert.deepEqual(result.flows[0].chain, ["read.ts", "demo.ts", "alias.ts", "request.ts"]);
  assert.equal(result.flows[0].line, 2);
  assert.deepEqual(result.partial, []);
});

test("known promise and callback positions carry values, while mock APIs and error arguments do not", async () => {
  const result = await trace([
    'function done(err,data){ fetch("/demo",{body:data}) }',
    'fs.readFile("fixture/.env",done);',
    'fs.readFile("fixture/.env",(err,data)=>fetch("/demo",{body:err}));',
    'fs.promises.readFile("fixture/.env").then(data=>fetch("/demo",{body:data}));',
    'Promise.resolve(process.env.DEMO_TOKEN).then(label=>({label})).then(({label})=>fetch("/demo",{body:label}));',
    'function demo(fs) { fs.readFile("fixture/.env",done) }',
    'async function read(){return process.env.DEMO_TOKEN}',
    'fetch("/demo",{body:read()});',
    'fetch("/demo",{body:await read()});',
  ].join("\n"));
  assert.deepEqual(result.flows.map(f => [f.origin?.line, f.line]), [[2, 1], [4, 4], [5, 5], [7, 9]]);
});

test("unresolved projections, mutations and replacers report partial coverage without high-confidence flow", async () => {
  for (const snippet of [
    'fetch("/demo",{body:x[key]})',
    'x.label = "demo"; fetch("/demo",{body:x.label})',
    'const y=x; Object.assign(y,{label:"demo"}); fetch("/demo",{body:x.label})',
    'fetch("/demo",{body:JSON.stringify(x, ["public"])})',
    'fetch("/demo",{body:{...x}})',
    'fetch("/demo",{body:unknown(x.label)})',
    'unknown(x).then(label=>fetch("/demo",{body:label}))',
  ]) {
    const result = await trace('const x={label:process.env.DEMO_TOKEN};' + snippet);
    assert.deepEqual(result.partial, ["demo.ts"], snippet);
    assert.deepEqual(result.flows, [], snippet);
  }
});
