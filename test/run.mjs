import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = mkdtempSync(join(root, ".repopeek-test-"));

try {
  const compile = spawnSync(
    process.execPath,
    [join(root, "node_modules/typescript/bin/tsc"), "-p", "test/tsconfig.json", "--outDir", output],
    { cwd: root, stdio: "inherit" },
  );

  if (compile.error) throw compile.error;
  if (compile.status === 0) {
    const suffix = process.argv.includes("--examples") ? "community.test.js"
      : process.argv.includes("--benchmark") ? "benchmark.test.js" : ".test.js";
    const testFiles = readdirSync(output, { recursive: true })
      .filter(path => path.endsWith(suffix))
      .sort()
      .map(path => join(output, path));
    if (!testFiles.length) throw new Error("No compiled test files found");
    const tests = spawnSync(process.execPath, ["--test", ...testFiles], {
      cwd: root,
      stdio: "inherit",
    });
    if (tests.error) throw tests.error;
    process.exitCode = tests.status ?? 1;
  } else {
    process.exitCode = compile.status ?? 1;
  }
} finally {
  rmSync(output, { recursive: true, force: true });
}
