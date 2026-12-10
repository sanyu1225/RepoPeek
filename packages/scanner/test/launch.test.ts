import assert from "node:assert/strict";
import { test } from "node:test";
import type { FileResult } from "../src/index";
import { analyzeLaunch } from "../src/launch";

function launch(scripts: Record<string, string>, sources: Record<string, string>) {
  const paths: string[] = [];
  const report = analyzeLaunch({ status: "read", text: JSON.stringify({ scripts }) }, async path => {
    paths.push(path);
    return Object.hasOwn(sources, path)
      ? { status: "read", text: sources[path] } satisfies FileResult
      : { status: "missing" } satisfies FileResult;
  });
  return { paths, report };
}

test("follows a custom npm alias through a local import and reports the evidence line", async () => {
  const { report, paths } = launch(
    { dev: "npm run serve:local", "serve:local": "node src/server.mjs", start: "vite" },
    {
      "src/server.mjs": 'import "./checks.mjs";',
      "src/checks.mjs": '// Static test fixture, never executed.\nimport { spawn } from "node:child_process";\nexport const example = () => fetch("/sample");',
    },
  );

  const result = await report;
  assert.equal(paths.filter(path => path === "src/checks.mjs").length, 1);
  assert.deepEqual(result.findings.map(({ phase, line, chain }) => ({ phase, line, chain })), [{
    phase: "Run", line: 2, chain: ["npm run dev", "npm run serve:local", "src/server.mjs", "src/checks.mjs"],
  }]);
  assert.ok(result.checks.some(check => check.path === "npm run start" && check.status === "unavailable"));
});

test("reports computed imports and ignores signal words in strings or comments", async () => {
  const { report, paths } = launch({ start: "node server.js" }, {
    "server.js": 'const text = "fetch and eval";\n// fetch("/sample")\nimport(name);\nrequire("../../outside");',
  });
  const result = await report;
  assert.deepEqual(paths, ["server.js"]);
  assert.deepEqual(result.findings, []);
  assert.ok(result.checks.some(check => check.reason?.key === "launchDynamic"));
  assert.ok(result.checks.some(check => check.reason?.key === "launchUnsupported"));
});

test("checks npm start's server.js default and caps local reads", async () => {
  const imports = Array.from({ length: 30 }, (_, i) => `require("./file-${i}.js");`).join("\n");
  const { paths, report } = launch({}, { "server.js": imports });
  const result = await report;
  assert.equal(paths[0], "server.js");
  assert.equal(paths.length, 18);
  assert.ok(result.checks.some(check => check.reason?.key === "launchLimit"));
});

test("traces Vite config and local HTML module entries through TypeScript and JSX", async () => {
  const { paths, report } = launch({ start: "vite" }, {
    "vite.config.ts": 'import "./tools/options";\nexport default {};',
    "tools/options.ts": 'export const port: number = 3000;',
    "index.html": `<!-- <script type="module" src="/ignored.ts"></script> -->
      <script type="module" src="/src/main.tsx"></script>
      <script type="module" src="https://example.invalid/sample.js"></script>`,
    "src/main.tsx": 'import "./review";\nexport default <main>Example</main>;',
    "src/review.ts": 'import { spawn } from "node:child_process";\nexport const sample = () => fetch("/sample");',
  });

  const result = await report;
  assert.ok(paths.includes("vite.config.ts"));
  assert.ok(paths.includes("tools/options.ts"));
  assert.ok(!paths.some(path => path.includes("ignored") || path.includes("example.invalid")));
  assert.deepEqual(result.findings[0]?.chain, ["npm run start", "index.html", "src/main.tsx", "src/review.ts"]);
  assert.equal(result.findings[0]?.line, 1);
  assert.ok(result.checks.some(check => check.reason?.key === "launchFrameworkCoverage"));
});

test("traces next dev into a TypeScript config and a conventional src/app page", async () => {
  const { paths, report } = launch({ start: "next dev" }, {
    "next.config.ts": 'import type { Options } from "./types";\nconst config: Options = {};\nexport default config;',
    "src/app/page.tsx": 'import "./review.ts";\nexport default function Page() { return <p>Example</p>; }',
    "src/app/review.ts": 'import { spawn } from "node:child_process";\nexport const sample = () => fetch("/sample");',
  });
  const result = await report;
  assert.ok(!paths.includes("types.ts"));
  assert.deepEqual(result.findings[0]?.chain, ["npm run start", "src/app/page.tsx", "src/app/review.ts"]);
  assert.ok(result.checks.some(check => check.path === "next.config.ts" && check.status === "checked"));
  assert.ok(result.checks.some(check => check.reason?.key === "launchFrameworkCoverage"));
});
