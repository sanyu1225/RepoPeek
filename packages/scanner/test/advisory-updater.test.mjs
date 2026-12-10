import assert from "node:assert/strict";
import test from "node:test";
import { buildCatalog, readAdvisory, renderCatalog } from "../scripts/refresh-npm-advisories.mjs";

function record(id, name, affected) {
  return { id, modified: "2026-10-01T00:00:00Z", affected: [{ package: { name, ecosystem: "npm" }, ...affected }] };
}

test("builds a deterministic exact-version catalog with provenance and omits package-wide or withdrawn records", async () => {
  const wide = { ranges: [{ type: "SEMVER", events: [{ introduced: "0" }] }] };
  const entries = [
    { id: "MAL-2026-4", name: "package-c" },
    { id: "MAL-2026-2", name: "package-b", refinement: { versions: ["2.3.4"], url: "https://example.com/report" } },
    { id: "MAL-2026-3", name: "package-x" },
    { id: "MAL-2026-1", name: "package-a" },
  ];
  const records = {
    "MAL-2026-1": record("MAL-2026-1", "package-a", { versions: ["1.0.1", "1.0.0", "1.0.1"] }),
    "MAL-2026-2": record("MAL-2026-2", "package-b", wide),
    "MAL-2026-3": record("MAL-2026-3", "package-x", wide),
    "MAL-2026-4": { ...record("MAL-2026-4", "package-c", { versions: ["3.0.0"] }), withdrawn: "2026-11-01T00:00:00Z" },
  };
  const catalog = await buildCatalog(entries, id => records[id]);
  assert.deepEqual(catalog.entries.map(({ name, version }) => [name, version]), [
    ["package-a", "1.0.0"], ["package-a", "1.0.1"], ["package-b", "2.3.4"],
  ]);
  assert.deepEqual(catalog.omitted, [{ id: "MAL-2026-3", reason: "no exact versions" }, { id: "MAL-2026-4", reason: "withdrawn" }]);
  assert.equal(catalog.entries[2].url, "https://osv.dev/vulnerability/MAL-2026-2");
  assert.equal(catalog.entries[2].reviewUrl, "https://example.com/report");
  const reversed = await buildCatalog([...entries].reverse(), id => records[id]);
  assert.equal(renderCatalog(catalog.entries), renderCatalog(reversed.entries));
});

test("rejects mismatched records, non-exact versions and unreviewed input identifiers", async () => {
  const entries = [{ id: "MAL-2026-1", name: "package-a" }];
  await assert.rejects(buildCatalog(entries, () => record("MAL-2026-2", "package-a", { versions: ["1.0.0"] })), /Unexpected advisory ID/);
  await assert.rejects(buildCatalog(entries, () => record("MAL-2026-1", "package-b", { versions: ["1.0.0"] })), /No npm package/);
  await assert.rejects(buildCatalog(entries, () => record("MAL-2026-1", "package-a", { versions: ["^1.0.0"] })), /Invalid exact npm versions/);
  await assert.rejects(buildCatalog([{ id: "../package-a", name: "package-a" }], () => assert.fail("must not fetch")), /Invalid or duplicate/);
});

test("requests only the fixed OSV API and rejects oversized bodies", async () => {
  const id = "MAL-2026-1";
  const data = record(id, "package-a", { versions: ["1.0.0"] });
  assert.deepEqual(await readAdvisory(id, (url, init) => {
    assert.equal(url, "https://api.osv.dev/v1/vulns/MAL-2026-1");
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    return Response.json(data);
  }), data);
  await assert.rejects(readAdvisory(id, () => new Response("x".repeat(512 * 1024 + 1))), /exceeds/);
});
