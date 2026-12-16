import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const read = path => readFileSync(path, "utf8");
const extension = "apps/browser-extension";
const {version} = JSON.parse(read(extension + "/extension/manifest.json"));
assert.match(version, /^\d+(\.\d+){1,3}$/);
const output = resolve("release-candidate");
mkdirSync(output, {recursive: true});
const zip = (name, cwd, ...files) => {
  // Create each archive from scratch, never append entries from a prior run.
  const bytes = execFileSync("zip", ["-q", "-r", "-", ...files], {cwd, maxBuffer: 64 * 1024 * 1024});
  writeFileSync(join(output,name),bytes);
};
const addon = "repopeek-" + version + ".zip";
copyFileSync(join(extension,"dist",addon),join(output,addon));
assert.ok(read("apps/cli/dist/repopeek.cjs").includes(read("LICENSE")));
assert.equal(read("apps/web/out/LICENSE.txt").trim(),read("LICENSE").trim());
for (const page of ["index.html","zh-TW/index.html","zh-CN/index.html"]) {
  assert.ok(read("apps/web/out/" + page).includes("RepoPeek"));
}
copyFileSync("LICENSE","apps/cli/dist/LICENSE");
zip("repopeek-cli.zip","apps/cli/dist","repopeek.cjs","LICENSE","THIRD_PARTY_NOTICES.txt");
zip("repopeek-web.zip","apps/web/out",".");
const checksums = [];
for (const name of [addon,"repopeek-cli.zip","repopeek-web.zip"]) {
  const archive = join(output,name);
  execFileSync("unzip",["-tq",archive]);
  const notices = execFileSync("unzip",["-p",archive,"THIRD_PARTY_NOTICES.txt"],{encoding:"utf8"});
  assert.ok(notices.includes("RepoPeek third-party notices") && notices.length > 100);
  if (name === addon) {
    assert.equal(execFileSync("unzip",["-p",archive,"LICENSE"],{encoding:"utf8"}),read("LICENSE"));
    assert.equal(JSON.parse(execFileSync("unzip",["-p",archive,"manifest.json"],{encoding:"utf8"})).version,version);
  }
  checksums.push(createHash("sha256").update(readFileSync(archive)).digest("hex") + "  " + name);
}
writeFileSync(join(output,"SHA256SUMS"),checksums.join("\n")+"\n");
console.log(checksums.join("\n"));
