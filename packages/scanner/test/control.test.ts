import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeSource } from "../src/source";

async function scan(text: string) {
  const report = await analyzeSource({
    status: "read", truncated: false, paths: ["demo.ts"],
    async read() { return { status: "read", text }; },
  });
  return { flows: report.findings.filter(f => f.detail.key === "sourceFlow"), checks: report.checks };
}
const send = 'fetch("/demo", {body:process.env.DEMO_TOKEN})';

test("guard clauses and nested branches preserve reachable flows only", async () => {
  for (const code of [
    'function demo(enabled) { if (!enabled) return; ' + send + '}',
    'if (flag) { if (other) { ' + send + ' } }',
    'function submit(flag){ if (flag) return; else { ' + send + ' } }',
    'ready && ' + send,
    'for (const item of items) { ' + send + ' }',
  ]) assert.equal((await scan(code)).flows.length, 1, code);
  for (const code of ['if(false){'+send+'}', 'function demo(){return;'+send+'}',
    'function f(flag){if(flag) return;else return;'+send+'}', 'while(false){'+send+'}',
    'if (ok) {const fetch=mock;'+send+'}']) assert.deepEqual((await scan(code)).flows, [], code);
});

test("trace values through parameters, local helpers, and returns with lexical scope", async () => {
  const result = await scan([
    'const read = () => process.env.DEMO_TOKEN;',
    'function pass(value){return value}',
    'function send(value){ if (!ready) return; fetch("/demo",{body:pass(value)}) }',
    'function caller(fetch){send(read())}',
  ].join("\n"));
  assert.equal(result.flows.length, 1);
  assert.equal(result.flows[0].origin?.line, 1);
  assert.equal(result.flows[0].line, 3);
  assert.deepEqual((await scan('function send(fetch, value){fetch("/demo",{body:value})} send(mock,process.env.DEMO_TOKEN)')).flows, []);
});

test("unsupported control, mutable bindings and recursion cannot claim full coverage", async () => {
  for (const code of ['function f(){try {foo()} catch(e){}}', 'function f(x){return f(x)} f(1)',
    'let v = process.env.DEMO_TOKEN; v = "demo"; fetch("/demo",{body:v})']) {
    const result = await scan(code);
    assert.equal(result.checks.length, 1);
    assert.equal(result.checks[0].status, "unavailable");
    assert.equal(result.checks[0].reason?.key, "sourceFlowPartial");
    assert.deepEqual(result.flows, []);
  }
});

test("partial scans retain evidence in try blocks and honor catch shadowing", async () => {
  const report = await scan('try {\n' + send + '\n} catch(fetch) {\n' + send + '\n}');
  assert.deepEqual(report.flows.map(item => item.line), [2]);
  assert.equal(report.checks[0].status, "unavailable");
  const overwritten = await scan('fetch("/demo",{body:process.env.DEMO_TOKEN, ...options})');
  assert.deepEqual(overwritten.flows, []);
  assert.equal(overwritten.checks[0].status, "unavailable");
});

test("inline callback bodies see their surrounding constants but respect shadowed parameters", async () => {
  const read = 'const demo = process.env.DEMO_TOKEN;';
  const report = await scan('function mount(){' + read +
    'listen(() => fetch("/demo", {body:demo}));\nlisten(demo => fetch("/demo", {body:demo}))}');
  assert.deepEqual(report.flows.map(f => f.line), [1]);
  assert.equal(report.checks[0].status, "checked");
});
