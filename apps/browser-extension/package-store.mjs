import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
const manifest = JSON.parse(readFileSync("extension/manifest.json", "utf8"));
mkdirSync("dist", { recursive: true });
const output = resolve("dist", `repopeek-${manifest.version}.zip`);
rmSync(output, { force: true });
execFileSync("zip", ["-q", output, "manifest.json", "popup.html", "popup.css", "popup.mjs", "target.mjs",
  ...["en", "zh_TW", "zh_CN"].map(locale => `_locales/${locale}/messages.json`),
  ...Object.values(manifest.icons), "generated/content.js", "generated/background.js"], { cwd: "extension" });
execFileSync("zip", ["-qj", output, resolve("../../LICENSE"), resolve("extension/generated/THIRD_PARTY_NOTICES.txt")]);
console.log(output);
