export type Node = {
  type: string;
  loc?: { start: { line: number } };
  [key: string]: unknown;
};

export function node(value: unknown): Node | undefined {
  if (value && typeof value === "object" && "type" in value && typeof value.type === "string") {
    return value as Node;
  }
}

export function* children(parent: Node) {
  for (const value of Object.values(parent)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      const child = node(item);
      if (child) yield child;
    }
  }
}

export function identifier(value: unknown): string | undefined {
  const syntax = node(value);
  if (syntax?.type === "Identifier" && typeof syntax.name === "string") return syntax.name;
}

export function literal(value: unknown): unknown {
  const syntax = node(value);
  if (syntax?.type === "StringLiteral") return syntax.value;
}

export function member(value: unknown, name: string): Node | undefined {
  const syntax = node(value);
  if (syntax?.type !== "MemberExpression" && syntax?.type !== "OptionalMemberExpression") return;
  if ((syntax.computed ? literal(syntax.property) : identifier(syntax.property)) === name) return syntax;
}

export function call(syntax: Node) {
  return syntax.type === "CallExpression" || syntax.type === "OptionalCallExpression";
}
