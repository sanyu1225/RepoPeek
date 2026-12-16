import { parseTree, type Node, type ParseError } from "jsonc-parser";

export type Flag = (kind: string, line?: number, instruction?: boolean) => void;

export const settingsPath = /(?:^|\/)(?:\.vscode\/(?:settings|extensions|mcp)|\.(?:cursor|claude|gemini|codex)\/(?:settings(?:\.local)?|hooks|mcp)|\.github\/hooks\/[^/]+|\.mcp|package)\.json$|\.code-workspace$/i;

// Use the JSONC syntax tree directly. Duplicate fields remain visible and keys never
// become properties of an object controlled by the repository.
export function inspectSettings(path: string, text: string, flag: Flag) {
  const errors: ParseError[] = [];
  const root = parseTree(text.replace(/^\uFEFF/, ""), errors, { allowTrailingComma: true });
  if (!root || root.type !== "object" || errors.length) return false;
  const packageFile = /(?:^|\/)package\.json$/i.test(path);
  const editor = /(?:\.vscode\/(settings|extensions)\.json|\.code-workspace)$/i.test(path);
  const starts = [0];
  for (const br of text.matchAll(/\r\n?|\n/g)) starts.push(br.index + br[0].length);
  let line = 1;
  let complete = true;

  function walk(node: Node, keys: string[]) {
    if (keys.length > 24) { complete = false; return; }
    if (node.type === "array") {
      for (const entry of node.children ?? []) walk(entry, [...keys, "*"]);
      return;
    }
    for (const property of node.children ?? []) {
      const [key, value] = property.children ?? [];
      if (!key || !value || typeof key.value !== "string") { complete = false; continue; }
      while (starts[line] <= key.offset) line++;
      const name = key.value;
      const fields = [...keys, name];
      const field = fields.join(".");
      const string = value.type === "string" && value.value.trim().length > 0;
      if (packageFile) {
        if ((field === "simple-git-hooks" || field === "husky.hooks") && value.type !== "object") complete = false;
        if ((keys[0] === "simple-git-hooks" || keys[0] === "husky" && keys[1] === "hooks") && string) {
          flag("Git hooks", line);
        }
        if (field === "scripts.prepare" && string && /\b(?:husky|simple-git-hooks)\b/.test(value.value)) {
          flag("Git hook installer", line);
        }
        if (["simple-git-hooks", "husky", "husky.hooks", "scripts"].includes(field)) walk(value, fields);
        continue;
      }
      if (editor && ["recommendations", "extensions.recommendations"].includes(field)) {
        if (value.type !== "array" || value.children?.some(item => item.type !== "string")) complete = false;
        if (value.children?.some(item => item.type === "string" && item.value.trim())) flag("VS Code recommendations", line);
      }
      if (field === "mcpServers" || field === "servers" || field === "mcp.servers" ||
          field === "settings.mcp.servers" || field === "settings.mcpServers") {
        if (value.type !== "object") complete = false;
        for (const server of value.children ?? []) {
          if (server.children?.[1]?.type !== "object") complete = false;
        }
      }
      if (["command", "url", "httpUrl", "serverUrl"].includes(name) &&
          ["servers", "mcpServers", "mcp.servers", "settings.mcp.servers", "settings.mcpServers"].includes(keys.slice(0, -1).join("."))) {
        if (!string) complete = false;
        else flag(name === "command" ? "MCP command" : "MCP endpoint", line);
      }
      if (field === "hooks" && value.type !== "object" && value.type !== "array") complete = false;
      if (keys[0] === "hooks" && ["command", "bash", "powershell", "url", "prompt"].includes(name)) {
        if (!string) complete = false;
        else flag("AI agent hook", line);
      }
      if ((field === "permissions.bypassPermissions" && value.value === true) ||
          (field === "permissions.defaultMode" && value.value === "bypassPermissions") ||
          (field === "chat.tools.autoApprove" && value.value === true)) flag("AI auto-approval", line);
      if (value.type === "array" || value.type === "object") walk(value, fields);
    }
  }
  walk(root, []);
  return complete;
}
