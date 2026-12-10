import assert from "node:assert/strict";
import { test } from "node:test";
import { repositoryTarget, scannerUrl } from "../extension/target.mjs";

test("preserves supported GitHub references and drops query and fragments", () => {
  const sha = "a".repeat(40);
  for (const suffix of ["", "/tree/release/v1", `/commit/${sha}`]) {
    assert.deepEqual(repositoryTarget(`https://github.com/team/demo${suffix}?tab=readme#usage`), {
      name: "team/demo",
      url: `https://github.com/team/demo${suffix}`,
    });
  }
});

test("rejects non-repository pages, unrelated origins, and unsupported refs", () => {
  for (const url of [
    undefined, "http://github.com/team/demo", "https://github.com.example/team/demo",
    "https://name@github.com/team/demo", "https://github.com/topics/typescript",
    "https://github.com/team/demo/issues", "https://github.com/team/demo/blob/main/package.json",
    "https://github.com/team/demo/commit/abcdef", "https://github.com/team/demo/tree/%zz",
  ]) assert.equal(repositoryTarget(url), null);
});

test("puts the normalized repository URL in a fragment on the hosted scanner", () => {
  const target = repositoryTarget("https://github.com/team/demo/tree/release/v1");
  const url = new URL(scannerUrl(target, "zh-TW"));
  assert.equal(url.origin, "https://repopeek.dev");
  assert.equal(url.pathname, "/zh-TW/");
  assert.equal(url.search, "");
  assert.equal(new URLSearchParams(url.hash.slice(1)).get("repo"), target.url);
  assert.equal(new URL(scannerUrl(target, "en")).pathname, "/");
});

test("routes Chinese browser locales by script before region", () => {
  const target = repositoryTarget("https://github.com/team/demo");
  for (const [locale, path] of Object.entries({
    "zh-CN": "/zh-CN/", "zh-SG": "/zh-CN/", "zh-Hans-TW": "/zh-CN/",
    "zh-Hant-CN": "/zh-TW/", "zh-HK": "/zh-TW/", "fr": "/",
  })) assert.equal(new URL(scannerUrl(target, locale)).pathname, path);
});
