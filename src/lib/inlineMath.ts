/** Linear Office Math. Keep run.text as the editable source, never as raw XML. */
export type MathNode =
  | { kind: "literal"; value: string }
  | { kind: "group"; body: MathNode[] }
  | { kind: "frac"; numerator: MathNode[]; denominator: MathNode[] }
  | { kind: "radical"; degree?: MathNode[]; body: MathNode[] }
  | { kind: "script"; base: MathNode; sub?: MathNode[]; sup?: MathNode[] };

export class InlineMathError extends Error {}

const MAX_BYTES = 4096;
const MAX_ATOMS = 512;
const MAX_DEPTH = 16;
const SPECIAL = "{}_^\\";
const utf8 = new TextEncoder();

export function parseInlineMath(source: string): MathNode[] {
  if (source.length > MAX_BYTES || utf8.encode(source).length > MAX_BYTES) {
    throw new InlineMathError("公式不能超过 4096 字节");
  }
  if (/[\u0000-\u001f\u007f-\u009f\ud800-\udfff\ufffe\uffff]/u.test(source)) {
    throw new InlineMathError("公式含无效字符或换行");
  }

  // Match Rust char boundaries for astral mathematical letters and operators.
  const chars = Array.from(source);
  let pos = 0;
  let atoms = 0;

  function countAtom() {
    if (++atoms > MAX_ATOMS) throw new InlineMathError("公式不能超过 512 个元素");
  }

  function argument(depth: number): MathNode[] {
    if (chars[pos] !== "{") throw new InlineMathError("公式参数需要用 { } 括起来");
    if (depth >= MAX_DEPTH) throw new InlineMathError("公式最多嵌套 16 层");
    pos++;
    const body = sequence(depth + 1);
    if (chars[pos] !== "}") throw new InlineMathError("公式缺少右花括号 }");
    pos++;
    return body;
  }

  function atom(depth: number): MathNode {
    countAtom();
    if (chars[pos] === "{") return { kind: "group", body: argument(depth) };
    const value = chars[pos++];
    if (value === "_" || value === "^") {
      throw new InlineMathError("上下标前需要有字符或表达式");
    }
    if (value !== "\\") return { kind: "literal", value };
    if (pos < chars.length && SPECIAL.includes(chars[pos])) {
      return { kind: "literal", value: chars[pos++] };
    }
    const start = pos;
    while (pos < chars.length && /[a-zA-Z]/.test(chars[pos])) pos++;
    switch (chars.slice(start, pos).join("")) {
      case "sqrt":
        return { kind: "radical", body: argument(depth) };
      case "root":
        return { kind: "radical", degree: argument(depth), body: argument(depth) };
      case "frac":
        return { kind: "frac", numerator: argument(depth), denominator: argument(depth) };
      default:
        throw new InlineMathError("未知公式命令，支持 \\sqrt、\\root 和 \\frac");
    }
  }

  function sequence(depth: number): MathNode[] {
    const nodes: MathNode[] = [];
    const start = pos;
    while (pos < chars.length && chars[pos] !== "}") {
      const base = atom(depth);
      let sub: MathNode[] | undefined;
      let sup: MathNode[] | undefined;
      while (chars[pos] === "_" || chars[pos] === "^") {
        countAtom();
        if (chars[pos++] === "_") {
          if (sub) throw new InlineMathError("同一元素不能有两个下标");
          sub = argument(depth);
        } else {
          if (sup) throw new InlineMathError("同一元素不能有两个上标");
          sup = argument(depth);
        }
      }
      nodes.push(sub || sup ? { kind: "script", base, sub, sup } : base);
    }
    if (!chars.slice(start, pos).some((value) => value !== " ")) {
      throw new InlineMathError("公式和参数不能为空");
    }
    return nodes;
  }

  const result = sequence(0);
  if (pos !== chars.length) throw new InlineMathError("公式中有多余的右花括号 }");
  return result;
}

export function inlineMathError(source: string): string | undefined {
  try {
    parseInlineMath(source);
  } catch (error) {
    if (error instanceof InlineMathError) return error.message;
    throw error;
  }
}
