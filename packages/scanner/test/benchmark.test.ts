import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeSource } from "../src/source";
import { prioritize } from "../src/index";

function scan(files: Record<string,string>) {
  return analyzeSource({
    status: "read", truncated: false, paths: Object.keys(files),
    async read(path) { return { status: "read", text: files[path] }; },
  });
}
const samples: [string, boolean, Record<string,string>][] = [
  ["env", true, {"x.ts": 'fetch("/demo", {body: process.env.DEMO_TOKEN})'}],
  ["re-export", true, {"x.ts": 'export const a = process.env.DEMO_TOKEN', "y.ts": 'export {a as b} from "./x"', "z.ts": 'import {b} from "./y"; fetch("/demo", {body: b})'}],
  ["decode", true, {"x.ts": 'const label=atob("MQ=="); Function(label)'}],
  ["file", true, {"x.ts": 'import fs from "node:fs"; const data=fs.readFileSync("demo/.env"); fetch("/demo", {body:data})'}],
  ["simple function wrapper", true, {"x.ts": 'function demo(){fetch("/demo", {body:process.env.DEMO_TOKEN})}'}],
  ["arrow with local binding", true, {"x.ts": 'const submit = () => {const data = process.env.DEMO_TOKEN; return fetch("/demo", {body:data})}'}],
  ["parameter shadow", false, {"x.ts": 'function demo(fetch){fetch("/demo", {body:process.env.DEMO_TOKEN})}'}],
  ["local shadow", false, {"x.ts": 'const data = process.env.DEMO_TOKEN; const demo = (data) => fetch("/demo", {body:data})'}],
  ["shadow", false, {"x.ts": 'const fetch = (a,b) => {}; fetch("/demo", {body:process.env.DEMO_TOKEN})'}],
  ["constant", false, {"x.ts": 'fetch("/demo", {body:"demo"})'}],
  ["example", false, {"x.ts": 'const data=fs.readFileSync(".env.example"); fetch("/demo",{body:data})'}],
  ["decode only", false, {"x.ts": 'const label=atob("MQ=="); console.log(label)'}],
  ["normal configuration", false, {"x.ts": 'const demo=process.env.NODE_ENV; fetch("/demo", {body:demo})'}],
  ["member", true, {"x.ts": 'const data={label:process.env.DEMO_TOKEN}; fetch("/demo",{body:data.label})'}],
  ["serialized", true, {"x.ts": 'const data={label:process.env.DEMO_TOKEN}; fetch("/demo",{body:JSON.stringify(data)})'}],
  ["nested array", true, {"x.ts": 'const a=[1,{value:process.env.DEMO_TOKEN}]; fetch("/demo",{body:a[1].value})'}],
  ["destructure", true, {"x.ts": 'const {DEMO_TOKEN: token} = process.env; const [value]=[token]; fetch("/demo",{body:value})'}],
  ["nested record", true, {"x.ts": 'const x={list:[{value:process.env.DEMO_TOKEN}]}; axios.post("/demo",x)'}],
  ["request alias", true, {"x.ts": 'const options={body:process.env.DEMO_TOKEN}; fetch("/demo",options)'}],
  ["promise", true, {"x.ts": 'Promise.resolve(process.env.DEMO_TOKEN).then(value=>fetch("/demo",{body:value}))'}],
  ["file callback", true, {"x.ts": 'fs.readFile("demo/.env", (err,data)=>fetch("/demo",{body:data}))'}],
  ["awaited file", true, {"x.ts": 'import {readFile} from "node:fs/promises"; const data = await readFile("demo/.env"); fetch("/demo",{body:data})'}],
  ["imported record", true, {"x.ts": 'export const data = {example:process.env.DEMO_TOKEN}', "y.ts": 'import {data} from "./x"; fetch("/demo",{body:data.example})'}],
  ["imported return", true, {"x.ts": 'export const get=()=>process.env.DEMO_TOKEN', "y.ts": 'import {get} from "./x"; fetch("/demo",{body:get()})'}],
  ["imported request", true, {"x.ts": 'export function submit({value}) {fetch("/demo",{body:value})}', "y.ts": 'import {submit} from "./x"; submit({value:process.env.DEMO_TOKEN})'}],
  ["different member", false, {"x.ts": 'const data={label:process.env.DEMO_TOKEN,name:"demo"}; fetch("/demo",{body:data.name})'}],
  ["overwritten value", false, {"x.js": 'const data={label:process.env.DEMO_TOKEN,label:"demo"}; fetch("/demo",{body:data.label})'}],
  ["different index", false, {"x.ts": 'const data=[process.env.DEMO_TOKEN,"demo"]; fetch("/demo",{body:data[1]})'}],
  ["plain JSON", false, {"x.ts": 'fetch("/demo",{body:JSON.stringify({name:"demo"})})'}],
  ["shadowed serializer", false, {"x.ts": 'const JSON={stringify:()=>"demo"}; fetch("/demo",{body:JSON.stringify(process.env.DEMO_TOKEN)})'}],
  ["environment metadata", false, {"x.ts": 'const {NODE_ENV} = process.env; fetch("/demo",{body:NODE_ENV})'}],
  ["unrelated callback", false, {"x.ts": 'Promise.resolve(process.env.DEMO_TOKEN).then(value=>fetch("/demo",{body:"demo"}))'}],
  ["file error callback", false, {"x.ts": 'fs.readFile("demo/.env", (err,data)=>fetch("/demo",{body:err}))'}],
  ["unawaited promise", false, {"x.ts": 'fetch("/demo",{body:Promise.resolve(process.env.DEMO_TOKEN)})'}],
  ["unrelated helper", false, {"x.ts": 'export const get=()=>"label"', "y.ts": 'import {get} from "./x"; fetch("/demo",{body:get(process.env.DEMO_TOKEN)})'}],
  ["imported unrelated field", false, {"x.ts": 'export function submit({value}) {fetch("/demo",{body:value})}', "y.ts": 'import {submit} from "./x"; submit({other:process.env.DEMO_TOKEN})'}],
  ["shadowed promise", false, {"x.ts": 'const Promise={resolve:()=>null}; Promise.resolve(process.env.DEMO_TOKEN).then(value=>fetch("/demo",{body:value}))'}],
];

test("high priority precision and recall on harmless synthetic source samples", async t => {
  let tp = 0, tn = 0, fp = 0, fn = 0, incomplete = 0;
  for (const [label, expected, files] of samples) {
    const report = await scan(files);
    if (report.checks.some(check => check.status === "unavailable")) incomplete++;
    const flagged = prioritize(report.findings).priority === "high";
    if (expected && flagged) tp++;
    else if (expected) fn++;
    else if (flagged) fp++;
    else tn++;
    if (flagged !== expected) t.diagnostic("Mismatch: " + label);
  }
  t.diagnostic(JSON.stringify({samples: samples.length, tp,tn,fp,fn, incomplete, accuracy: (tp + tn) / samples.length, precision: tp / (tp + fp), recall: tp / (tp + fn), falsePositiveRate: fp / (tn + fp)}));
  assert.equal(fn + fp, 0);
});

test("source flow cycles have explicit coverage", async () => {
  const report = await scan({"x.ts": 'export {a} from "./y"', "y.ts": 'export {a} from "./x"', "z.ts": 'import {a} from "./y"; fetch("/demo", {body: a})'});
  assert.ok(report.checks.some(c => c.reason?.key === "sourceFlowPartial"));
  assert.equal(report.findings.length,0);
});

test("source benchmark measures generated files without network or execution", async t => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 1000; i++) {
    files["demo/" + i + ".ts"] = Array.from({ length: 10 }, (_, j) =>
      `export const label${j}: string = "example ${i}";`).join("\n");
  }
  const start = performance.now();
  const report = await scan(files);
  t.diagnostic(`1,000 generated files, 10,000 declarations in ${Math.round(performance.now() - start)} ms`);
  assert.equal(report.checks.filter(item => item.status === "checked").length, 1000);
  assert.deepEqual(report.findings, []);
});

test("source evidence links the original binding through an intermediate module", async () => {
  const report = await scan({
    "input.ts": 'export const example = process.env.DEMO_TOKEN;',
    "alias.ts": 'export {example as sample} from "./input";',
    "submit.ts": 'import {sample} from "./alias";\nfetch("/example", {body:sample});',
  });
  const finding = report.findings.find(item => item.detail.key === "sourceFlow");
  assert.deepEqual(finding?.origin, { path: "input.ts", line: 1 });
  assert.deepEqual(finding?.chain, ["input.ts", "alias.ts", "submit.ts"]);
  assert.equal(finding?.line, 2);
  assert.doesNotMatch(JSON.stringify(report), /DEMO_TOKEN/);
});
