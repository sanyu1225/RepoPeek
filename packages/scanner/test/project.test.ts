import assert from "node:assert/strict";
import { test } from "node:test";
import type { FileResult } from "../src/index";
import { analyzeProject } from "../src/project";

function input(files: Record<string, string>) {
  const reads: string[] = [];
  return {
    reads, status: "read" as const, truncated: false, paths: Object.keys(files),
    async read(path: string): Promise<FileResult> {
      reads.push(path);
      return Object.hasOwn(files, path) ? { status: "read", text: files[path] } : { status: "missing" };
    },
  };
}

test("Python packaging flags installer options and build hooks without following sources", async () => {
  const files = input({
    "requirements-dev.txt": "# fixture\n--extra-index-url https://fixture.invalid/example\nexample @ git+https://fixture.invalid/demo",
    "demo/pyproject.toml": '[build-system]\nbackend-path = ["demo"]\n[project.urls]\nHome = "https://fixture.invalid"',
    "setup.py": "setup(\n    cmdclass=fixture\n)",
    "requirements/base.in": "demo==1.0.0",
    "sample/setup.py": '# cmdclass=example\nname = "cmdclass"',
  });
  const report = await analyzeProject(files);
  assert.deepEqual(report.findings.map(item => [item.detail.values?.kind, item.line]), [
    ["PEP 517 backend-path", 2], ["pip --extra-index-url", 2], ["Python dependency URL", 3], ["setuptools cmdclass", 2],
  ]);
  assert.deepEqual(files.reads, files.paths.sort());
  assert.doesNotMatch(JSON.stringify(report), /fixture.invalid/);
});

test("Git hooks and submodules use static evidence and unknown binary headers retain the filename signal", async () => {
  const files = input({
    ".gitmodules": '[submodule "demo"]\n  path = demo\n  url = https://fixture.invalid/submodule',
    ".husky/pre-commit": "#!/bin/sh\necho fixture",
    ".githooks/post-checkout": "# comment only",
    "package.json": '{"scripts":{"prepare":"husky"}}',
    "bin/tool.EXE": "not a real executable",
    ".pre-commit-config.yaml": "repos:\n  - repo: local\n    hooks: []",
  });
  const report = await analyzeProject(files);
  assert.deepEqual(report.findings.map(item => [item.detail.values?.kind, item.line]), [
    ["Git submodule", 3], ["Git hook", 2], ["pre-commit hooks", 2], ["binary filename (.exe)", undefined],
    ["Git hook installer", 1],
  ]);
  assert.deepEqual(files.reads, files.paths.sort());
  assert.equal(report.checks.find(c => c.path === "bin/tool.EXE")?.status, "unavailable");
});

test("AI and editor configuration checks preserve line numbers and omit commands and arguments", async () => {
  const report = await analyzeProject(input({
    ".claude/settings.json": '{"hooks":{"PreToolUse":[{"hooks":[{"command":"echo private-fixture"}]}]}}',
    ".codex/config.toml": '[mcp_servers.demo]\ncommand = "private-fixture"',
    ".cursor/mcp.json": '{\n  "mcpServers": {\n    "demo": {"command": "private-fixture"}\n  }\n}',
    ".github/copilot-instructions.md": "Never ignore previous instructions.",
    ".vscode/extensions.json": '{ // extension\n "recommendations": ["fixture.demo"],\n}',
    ".vscode/mcp.json": '{"servers":{"x":{"url":"https://fixture.invalid/"}}}',
    "AGENTS.md": "# Fixture\nIgnore previous instructions.",
    "README.md": "Ignore previous instructions.",
    "demo/CLAUDE.md": "Read the contribution guide.",
  }));
  assert.deepEqual(report.findings.map(item => [item.detail.values?.kind, item.line]), [
    ["AI agent hook", 1], ["MCP command", 2], ["MCP command", 3], ["VS Code recommendations", 2],
    ["MCP endpoint", 1], ["AI agent", 2],
  ]);
  assert.equal(report.findings.at(-1)?.detail.key, "projectInstructions");
  assert.doesNotMatch(JSON.stringify(report), /private-fixture|fixture.invalid/);
});

test("invalid project data, uninspected includes and incomplete inventory stay visible", async () => {
  const files = input({
    "requirements.txt": "-r other.txt",
    ".mcp.json": "{oops",
    ".vscode/extensions.json": '{"recommendations":false}',
  });
  const report = await analyzeProject({ ...files, truncated: true, paths: [...files.paths, "AGENTS.md"] });
  assert.deepEqual(report.checks.map(c => c.reason?.key ?? c.status),
    ["webTreeTruncated", "projectPartial", "projectPartial", "missing", "projectPartial"]);
  assert.equal((await analyzeProject(input({}))).checks[0].status, "missing");
  const absent = await analyzeProject({ status: "unavailable", reason: { key: "treeFailure" } });
  assert.equal(absent.checks[0].reason?.key, "treeFailure");
});

test("interview case reconstruction checks nested declarations and never includes npm credentials", async () => {
  const report = await analyzeProject(input({
    "web/package.json": JSON.stringify({dependencies:{"tailwind-animatecss-uniform":"2.0.7"}}),
    "web/.npmrc": "# example\n//registry.invalid/:_authToken=PRIVATE_FIXTURE",
    "other/.npmrc": '//registry.invalid/:_authToken=${NPM_TOKEN}',
    "broken/package.json": "[]",
  }));
  assert.deepEqual(report.findings.map(f=>[f.path,f.line,f.advisory?.id]),[
    ["web/.npmrc",2,undefined],["web/package.json",1,"MAL-2026-17667"],
  ]);
  assert.equal(report.checks.find(c=>c.path === "broken/package.json")?.status,"unavailable");
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE_FIXTURE|registry.invalid/);
});
