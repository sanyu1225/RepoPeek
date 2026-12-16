import { call, identifier, literal, node } from "./syntax";

const sensitivePath = /(?:^|[/\\])(?:\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|\.env(?:\.(?!(?:example|sample|template)$)[\w.-]+)?|id_rsa|id_ed25519|login data|cookies(?:\.sqlite)?|local state|logins\.json|key4\.db|local extension settings|wallet\.dat|wallets?|exodus\.wallet)(?:[/\\]|$)/i;
export const secretKey = /(?:^|_)(?:SECRET|TOKEN|PASSWORD|PRIVATE_KEY|API_KEY|MNEMONIC|SEED_PHRASE)(?:_|$)/i;
// Fold bounded literal concatenations only, without interpreting arbitrary expressions.
export function staticText(value: unknown, depth = 0): string | undefined {
  const direct = literal(value);
  if (typeof direct === "string") return direct.length <= 4096 ? direct : undefined;
  const n = node(value);
  if (depth >= 8 || n?.type !== "BinaryExpression" || n.operator !== "+") return;
  const left = staticText(n.left, depth + 1);
  const right = staticText(n.right, depth + 1);
  if (left !== undefined && right !== undefined && left.length + right.length <= 4096) return left + right;
}

export function name(value: unknown): string {
  const n = node(value);
  if (n?.type !== "MemberExpression" && n?.type !== "OptionalMemberExpression") return identifier(n) ?? "";
  const key = n.computed ? staticText(n.property) : identifier(n.property);
  return typeof key === "string" ? key : "";
}

export function qualified(value: unknown) {
  const object = identifier(node(value)?.object);
  return object ? object + "." + name(value) : name(value);
}

// Inspect only literal fragments of common path expressions. Never resolve paths.
export function sensitive(value: unknown, depth = 0): boolean {
  const n = node(value);
  if (!n || depth > 8) return false;
  const text = staticText(n);
  if (text !== undefined) return sensitivePath.test(text);
  if (n.type === "TemplateLiteral" && Array.isArray(n.quasis)) {
    return n.quasis.some(q => sensitivePath.test(q.value.cooked ?? ""));
  }
  if (call(n) && ["join", "resolve"].includes(name(n.callee)) && Array.isArray(n.arguments)) {
    return n.arguments.some(arg => sensitive(arg, depth + 1));
  }
  return n.type === "BinaryExpression" && n.operator === "+" &&
    (sensitive(n.left, depth + 1) || sensitive(n.right, depth + 1));
}
