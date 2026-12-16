import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")).packages;
const read = path => readFileSync(join(root,path), "utf8").trim();

function packagePath(file, cwd) {
  let path = relative(root, resolve(cwd, file)).split(sep).join("/");
  while (path.includes("node_modules/")) {
    if (lock[path]) return path;
    path = dirname(path).split(sep).join("/");
  }
  if (file.includes("node_modules/")) throw Error("Missing package metadata for " + file);
}

// Some npm tarballs declare an SPDX identifier without shipping a license file.
// Keep attribution separate from the standard license terms and pin exceptions.
const metadataOnly = new Map([
  ["@schummar/icu-type-parser@1.21.5", "Copyright (c) 2021 Marco Schumacher\nhttps://github.com/schummar/schummar-translate/blob/de1cde15a76f4f60874dbe9b7c5395ae2d38b610/LICENSE"],
  ["@swc/counter@0.1.3", "SWC project"],
  ["client-only@0.0.1", "No author listed in the npm package manifest."],
  ["react-remove-scroll-bar@2.3.8", "Author listed in the npm package manifest: Anton Korzunov"],
]);

// esbuild lists the actual bundle inputs. For Next include the broader production
// dependency inventory and bundled notices shipped in Next's compiled directory.
export function notices(output, metafile, cwd = root) {
  const packages = metafile
    ? new Set(Object.keys(metafile.inputs).map(file => packagePath(file, cwd)).filter(Boolean))
    : new Set(Object.keys(lock).filter(path => path.includes("node_modules/") &&
        !lock[path].dev && !lock[path].link && !lock[path].optional));
  const sections = ["RepoPeek third-party notices"];
  for (const path of [...packages].sort()) {
    const { version, license } = lock[path];
    const name = path.split("node_modules/").pop();
    const docs = readdirSync(join(root,path)).filter(file => /^(licen[cs]e|notice|copying)([.-].*)?$/i.test(file)).sort();
    const header = name + "@" + version + " (" + license + ")";
    if (!docs.length) {
      const credit = metadataOnly.get(name + "@" + version);
      if (!credit || !["MIT", "Apache-2.0"].includes(license)) throw Error("Review missing license for " + header);
      const terms = license === "MIT" ? read("LICENSE").split("\n").slice(4).join("\n") : read("node_modules/@swc/helpers/LICENSE");
      sections.push(header + "\nNo separate license file in the installed package. See https://www.npmjs.com/package/" +
        name + "/v/" + version + "\n" + credit + "\n\n" + terms);
    } else sections.push([header, ...docs.map(file => read(join(path,file)))].join("\n\n"));
  }
  if (!metafile) {
    const compiled = "node_modules/next/dist/compiled";
    for (const name of readdirSync(join(root,compiled)).sort()) {
      const path = join(compiled,name,"LICENSE");
      if (existsSync(join(root,path))) sections.push("Next.js compiled dependency: " + name + "\n\n" + read(path));
    }
  }
  writeFileSync(join(root,output), sections.join("\n\n" + "-".repeat(72) + "\n\n") + "\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  notices("apps/web/out/THIRD_PARTY_NOTICES.txt");
  writeFileSync(join(root,"apps/web/out/LICENSE.txt"),read("LICENSE") + "\n");
}
