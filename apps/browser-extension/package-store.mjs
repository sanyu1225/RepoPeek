import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
const manifest = JSON.parse(readFileSync("extension/manifest.json", "utf8"));
mkdirSync("dist", { recursive: true });
const output = resolve("dist", `repopeek-${manifest.version}.zip`);
rmSync(output, { force: true });
execFileSync("zip", ["-q", output, "manifest.json", "popup.html", "popup.css", "popup.mjs", "target.mjs",
  "icon-32.png", "icon-128.png", "generated/content.js", "generated/background.js"], { cwd: "extension" });
console.log(output);
