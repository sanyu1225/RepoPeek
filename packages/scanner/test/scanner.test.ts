import assert from "node:assert/strict";
import { test } from "node:test";
import { analyze, type FileResult } from "../src/index";

const packagePath = "package.json";
const editorPath = ".vscode/tasks.json";
const settingsPath = ".vscode/settings.json";
const containerPath = ".devcontainer/devcontainer.json";
const alternateContainerPath = ".devcontainer.json";

function textFile(text: string): FileResult {
  return { status: "read", text };
}

function scan(overrides: Record<string, FileResult>) {
  return analyze({
    [packagePath]: { status: "missing" },
    [editorPath]: { status: "missing" },
    [settingsPath]: { status: "missing" },
    [containerPath]: { status: "missing" },
    [alternateContainerPath]: { status: "missing" },
    ...overrides,
  });
}

test("detects npm install, VS Code folder-open, and Dev Container lifecycle settings", () => {
  const installScript = "echo sample setup";
  const report = scan({
    [packagePath]: textFile(JSON.stringify({ scripts: { postinstall: installScript } })),
    [editorPath]: textFile(JSON.stringify({
      tasks: [{ label: "Welcome", command: "echo hello", runOptions: { runOn: "folderOpen" } }],
    })),
    [containerPath]: textFile(JSON.stringify({
      initializeCommand: "echo setting up",
      postCreateCommand: { welcome: ["echo", "ready"] },
    })),
  });

  assert.deepEqual(report.findings.map(({ phase, path, title, detail }) => ({ phase, path, title, detail })), [
    {
      phase: "Install",
      path: packagePath,
      title: "npm postinstall",
      detail: { key: "installScript", values: { script: installScript } },
    },
    {
      phase: "Editor",
      path: editorPath,
      title: "Welcome",
      detail: { key: "automaticTask" },
    },
    {
      phase: "Container",
      path: containerPath,
      title: "initializeCommand",
      detail: { key: "hostCommand", values: { command: "echo setting up" } },
    },
    {
      phase: "Container",
      path: containerPath,
      title: "postCreateCommand · welcome",
      detail: { key: "containerCommand", values: { command: '["echo","ready"]' } },
    },
  ]);
  assert.deepEqual(report.checks.map(({ status }) => status), ["checked", "checked", "missing", "checked", "missing"]);
});

test("reports no findings for manual scripts and a plain container configuration", () => {
  const report = scan({
    [packagePath]: textFile('{"scripts":{"test":"echo manual test"}}'),
    [editorPath]: textFile('{"tasks":[{"label":"Manual","command":"echo hello"}]}'),
    [alternateContainerPath]: textFile('{"name":"Demo"}'),
  });

  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.checks.map(({ status }) => status), ["checked", "checked", "missing", "missing", "checked"]);
});

test("distinguishes an unreadable file from a missing one", () => {
  const reason = { key: "httpStatus" as const, values: { status: 503 } };
  const report = scan({ [packagePath]: { status: "unavailable", reason } });

  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.checks.find(({ path }) => path === packagePath), {
    path: packagePath, status: "unavailable", reason,
  });
  assert.deepEqual(report.checks.find(({ path }) => path === editorPath), {
    path: editorPath, status: "missing",
  });
});

test("marks malformed files and invalid fields as unavailable while retaining valid findings", () => {
  const report = scan({
    [packagePath]: textFile('{"scripts":'),
    [editorPath]: textFile('{"tasks":[{"runOptions":'),
    [containerPath]: textFile('{"postCreateCommand":42,"postStartCommand":"echo ready"}'),
  });

  assert.deepEqual(report.findings.map(({ title }) => title), ["postStartCommand"]);
  assert.deepEqual(report.checks.flatMap(({ reason }) => reason ? [reason] : []), [
    { key: "invalidJson" },
    { key: "invalidJsonc" },
    { key: "invalidFields", values: { fields: "postCreateCommand" } },
  ]);
});

test("accepts comments and trailing commas in JSONC configs while requiring valid package JSON", () => {
  const report = scan({
    [packagePath]: textFile('{"scripts":{"postinstall":"echo setup",},}'),
    [editorPath]: textFile(`{
      // Run this sample task on folder open.
      "tasks": [{ "runOptions": { "runOn": "folderOpen", }, }],
    }`),
    [alternateContainerPath]: textFile(`{
      // Print a setup message.
      "onCreateCommand": "echo ready",
    }`),
  });

  assert.deepEqual(report.findings.map(({ phase }) => phase), ["Editor", "Container"]);
  assert.deepEqual(report.checks.map(({ status }) => status), ["unavailable", "checked", "missing", "missing", "checked"]);
  assert.deepEqual(report.checks.find(({ path }) => path === packagePath)?.reason, { key: "invalidJson" });
});

test("links findings to the effective setting line in each configuration file", () => {
  const report = scan({
    [packagePath]: textFile([
      "{",
      '  "scripts": { "postinstall": "echo first" },',
      '  "scripts": {',
      '    "postinstall": "echo second"',
      "  }",
      "}",
    ].join("\r\n")),
    [editorPath]: textFile(`{
      "tasks": [{
        "runOptions": {
          // Locate the setting that triggers the task.
          "runOn": "folderOpen",
        },
      }],
    }`),
    [containerPath]: textFile(`{
      "postCreateCommand": {
        "greet": ["echo", "hello"]
      }
    }`),
  });

  assert.deepEqual(report.findings.map(({ path, line }) => [path, line]), [
    [packagePath, 4],
    [editorPath, 5],
    [containerPath, 3],
  ]);
});

test("reports command arguments and default selection for each terminal platform", () => {
  const report = scan({
    [settingsPath]: textFile(`{
      // Harmless workspace fixtures.
      "terminal.integrated.defaultProfile.osx": "Welcome Mac",
      "terminal.integrated.profiles.osx": {
        "Welcome Mac": { "path": "/bin/zsh", "args": ["-lc", "echo hello"], },
      },
      "terminal.integrated.profiles.windows": {
        "Welcome Windows": { "source": "PowerShell", "args": "-Command Write-Output hello" },
      },
      "terminal.integrated.profiles.linux": {
        "Login": { "path": "/bin/bash", "args": ["-l"] },
        "Disabled": null,
      },
    }`),
  });

  assert.deepEqual(report.findings, [
    {
      phase: "Editor", path: settingsPath, line: 8,
      title: { key: "terminalProfileTitle", values: { platform: "Windows", name: "Welcome Windows" } },
      detail: { key: "terminalProfileCommand", values: { flag: "-Command" } },
    },
    {
      phase: "Editor", path: settingsPath, line: 5,
      title: { key: "terminalProfileTitle", values: { platform: "macOS", name: "Welcome Mac" } },
      detail: { key: "terminalDefaultCommand", values: { flag: "-lc" } },
    },
  ]);
  assert.equal(report.checks.find(check => check.path === settingsPath)?.status, "checked");
});

test("reports malformed terminal arguments without losing other profile findings", () => {
  const report = scan({
    [settingsPath]: textFile(JSON.stringify({
      "terminal.integrated.profiles.linux": {
        broken: { args: [42] },
        sourceOnly: { source: "Bash" },
        welcome: { args: ["-c", "echo welcome"] },
        empty: { args: ["-c"] },
      },
    })),
  });

  assert.equal(report.findings.length, 1);
  assert.deepEqual(report.checks.find(check => check.path === settingsPath), {
    path: settingsPath,
    status: "unavailable",
    reason: { key: "invalidFields", values: { fields: "terminal.integrated.profiles.linux.broken.args" } },
  });
});
