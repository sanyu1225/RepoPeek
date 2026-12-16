import { test } from "node:test";
import assert from "node:assert/strict";
import { analyze, redactReport } from "../src/index";

test("remove source commands and sensitive labels before rendering, preserving independent scan evidence", () => {
  const raw = analyze({
    "package.json": {status:"read", text: JSON.stringify({ scripts: { postinstall: "echo PRIVATE_FIXTURE_1" } })},
    ".devcontainer.json": {status:"read", text: JSON.stringify({ postCreateCommand: ["echo", "PRIVATE_FIXTURE_2"] })},
  });
  raw.findings[0].chain = ["npm install", "demo?token=PRIVATE_FIXTURE_3", "a-".repeat(1025) + "PRIVATE_FIXTURE_4"];
  const result = redactReport(raw);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_FIXTURE/);
  assert.match(JSON.stringify(raw), /PRIVATE_FIXTURE_1/);
  assert.equal(result.findings[0].path, "package.json");
  assert.equal(result.findings[0].line, 1);
  assert.equal(result.findings.length, 2);
});
