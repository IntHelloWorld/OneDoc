import type { MultiBodyTextRange } from "../../lib/multiBodyText";

interface Leaf {
  node: Node;
  start: number;
  end: number;
}

/**
 * Match the verified projection in order. Element offsets are child boundaries,
 * text offsets are UTF-16 positions. Never search ahead for an equal substring.
 * A mismatch disables text targeting instead of widening a selection.
 */
export function mapWriterText(content: HTMLElement, text: string) {
  const boundaries = new Map<Node, number[]>();
  const leaves: Leaf[] = [];
  let cursor = 0;
  let row = 0;
  let column = 0;
  let valid = true;

  function consume(value: string) {
    if (!text.startsWith(value, cursor)) valid = false;
    cursor += value.length;
  }

  function visit(node: Node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const start = cursor;
      consume(node.textContent!);
      leaves.push({ node, start, end: cursor });
      boundaries.set(node, [start]);
      return;
    }
    if (!(node instanceof Element)) return;
    if (node.matches('[data-writer-decoration], [aria-hidden="true"], [role="alert"], [role="img"], .no-print')) return;
    if (node.localName === "math") {
      // The expression is projected once from source, not from MathML glyphs.
      const start = cursor;
      consume(node.getAttribute("aria-label")!);
      leaves.push({ node, start, end: cursor });
      return;
    }
    if (node.localName === "tr") {
      if (row++ || cursor) consume("\n");
      column = 0;
    } else if (node.localName === "td" || node.localName === "th") {
      if (column++) consume("\t");
    } else if (node.matches("li + li, td > p + p, th > p + p, [data-writer-newline]") ||
               (node.localName === "figcaption" && cursor)) {
      consume("\n");
    }
    const edges = [cursor];
    for (const child of node.childNodes) {
      visit(child);
      edges.push(cursor);
    }
    boundaries.set(node, edges);
  }

  visit(content);
  if (!valid || cursor !== text.length) return;

  function offset(node: Node, position: number) {
    const edges = boundaries.get(node);
    if (edges) return node.nodeType === Node.TEXT_NODE ? edges[0] + position : edges[position];
    // A selected part of an equation is indivisible. Its DOM glyphs are not
    // source text. A decoration alone has no address in the writing stream.
    const formula = leaves.find(item => item.node.nodeType === Node.ELEMENT_NODE && item.node.contains(node));
    if (formula && node === formula.node && !position) return formula.start;
    if (formula && node === formula.node && position === node.childNodes.length) return formula.end;
  }

  function range({ start, end }: Pick<MultiBodyTextRange, "start" | "end">) {
    const hits = leaves.filter(leaf => leaf.end > start && leaf.start < end);
    if (!hits.length) return;
    const first = hits[0];
    const last = hits[hits.length - 1];
    const selection = document.createRange();
    if (first.node.nodeType === Node.TEXT_NODE) selection.setStart(first.node, Math.max(0, start - first.start));
    else selection.setStartBefore(first.node);
    if (last.node.nodeType === Node.TEXT_NODE) selection.setEnd(last.node, Math.min(end, last.end) - last.start);
    else selection.setEndAfter(last.node);
    return selection;
  }

  return { offset, range };
}
