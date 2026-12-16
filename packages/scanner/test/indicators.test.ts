import assert from "node:assert/strict";
import { test } from "node:test";
import { indicatorFindings } from "../src/indicators";

test("historical indicators are literal, bounded, defanged and linked to trusted sources", () => {
  // Static strings only. No host is contacted.
  const domain = "sfrclak[.]com".replace("[.]", ".");
  const host = "162.0.239[.]85".replace("[.]", ".");
  const report = indicatorFindings("demo.ts", [
    "https://example.invalid/" + domain,
    "HTTPS://" + domain.toUpperCase() + ":8000/demo?do-not-copy",
    "http://" + domain + "/duplicate",
    "ws://" + host + "/demo",
  ].join("\r\n"));
  assert.deepEqual(report.map(f => f.line), [2, 4]);
  assert.equal(report[0].detail.values?.host, "sfrclak[.]com");
  assert.match(report[0].advisory!.url, /^https:\/\/cloud\.google\.com\//);
  assert.match(report[1].advisory!.url, /^https:\/\/www\.jamf\.com\//);
  assert.ok(!JSON.stringify(report).includes("do-not-copy"));
  for (const invalid of [domain + ".example.invalid", "sub." + domain, domain + "@example.invalid", domain + ":123@example.invalid"]) {
    assert.deepEqual(indicatorFindings("demo.ts", "https://" + invalid + "/example"), []);
  }
});
