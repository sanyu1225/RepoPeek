import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { scannerUrl } from "../extension/target.mjs";

const read = path => JSON.parse(readFileSync(new URL("../extension/" + path, import.meta.url), "utf8"));
const manifest = read("manifest.json");
const messages = locale => read("_locales/" + locale + "/messages.json");
const keys = Object.keys(messages("en")).sort();

test("Chrome locale catalogs cover the popup, warnings and localized manifest", () => {
  assert.equal(manifest.default_locale, "en");
  assert.equal(manifest.description, "__MSG_extensionDescription__");
  assert.equal(keys.filter(key => key.startsWith("rule_")).length, 18);
  for (const [locale, title, dismiss] of [
    ["en", "RepoPeek found suspicious behavior", "Dismiss"],
    ["zh_TW", "RepoPeek 發現可疑行為", "關閉"],
    ["zh_CN", "RepoPeek 发现可疑行为", "关闭"],
  ]) {
    const catalog = messages(locale);
    assert.deepEqual(Object.keys(catalog).sort(), keys);
    for (const key of keys) assert.ok(catalog[key].message.trim(), locale + " " + key);
    assert.equal(catalog.warningTitle.message, title);
    assert.equal(catalog.dismiss.message, dismiss);
    const tag = locale.replace("_", "-");
    assert.equal(catalog.languageTag.message, tag);
    assert.equal(new URL(scannerUrl({url:"https://github.com/team/demo"},tag)).pathname, tag === "en" ? "/" : "/" + tag + "/");
  }
});
