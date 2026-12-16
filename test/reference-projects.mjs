// Maintainer-selected paths only. Never derive requests from scanned content.
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFileSync } from "node:child_process";

const projects = [
  ["expressjs/express","43fca52d28a422c8be48fd489cbd4f2d6152bab6","package.json index.js lib/application.js lib/request.js lib/response.js"],
  ["sindresorhus/yocto-queue","72a8fa96a9d389765cdf2bb9c6daba8302fc375d","package.json index.js test.js"],
  ["sindresorhus/p-limit","a8a6fbec4e0e866d6d779b10889bb4f5567e70eb","package.json index.js test.js"],
  ["pallets/flask","49943b5a94413a530761350f04e896f76e8d620e","pyproject.toml src/flask/app.py src/flask/cli.py src/flask/helpers.py"],
  ["psf/requests","76dfda3dbbe33933fa68700320ad889a3b97aa6a","pyproject.toml src/requests/api.py src/requests/sessions.py src/requests/utils.py"],
  ["lodash/lodash","2b5e6f7399a7b48005140b5d5c6bc6c0e62919a8","package.json lodash.js"],
  ["tj/commander.js","6d7d1143f1a681dae2116f216cf255212a6208f8","package.json index.js lib/command.js lib/option.js"],
  ["fastify/fastify","b7b06cf4ff8d1c0d150078640053c7329edfb521","package.json fastify.js lib/request.js lib/reply.js"],
];

async function download(url) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw Error(String(response.status));
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    if ((size += chunk.length) > 1048576) throw Error("file limit");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

for (const [repo, revision, selection] of projects) {
  const dir = await mkdtemp(join(tmpdir(), "repopeek-reference-"));
  try {
    const files = selection.split(" ");
    const missed = [];
    await Promise.all(files.map(async path => {
      const url = 'https://raw.githubusercontent.com/' + [repo,revision,path].join("/");
      try {
        const bytes = await download(url);
        await mkdir(dirname(join(dir,path)), {recursive:true});
        await writeFile(join(dir,path),bytes,{flag:"wx"});
      } catch (error) { missed.push([path,error.message]); }
    }));
    const report = JSON.parse(execFileSync(process.execPath, ["apps/cli/dist/repopeek.cjs","--json","--fail-on","never","--",dir], {timeout:30000}));
    const unavailable = report.checks.filter(c => c.status === "unavailable").map(c => [c.path,c.reason?.key]);
    console.log(JSON.stringify({repo,revision,files:files.length-missed.length,missed,counts:report.counts,unavailable,
      findings:report.findings.map(f=>[f.path,f.line,f.detail.key])}));
    if (missed.length || report.counts.high) process.exitCode = 1;
  } finally { await rm(dir,{recursive:true,force:true}); }
}
