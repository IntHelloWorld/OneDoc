import { assertNever, type DocBlock, type Template } from "./model";

type Numbering = Template["numbering"];

// The document contract caps the number of blocks at ten thousand.
export function chineseNumber(n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > 10_000) {
    throw new RangeError("编号必须在 1 至 10000 之间");
  }
  const digits = "零一二三四五六七八九";
  const units = ["", "十", "百", "千", "万"];
  let label = "";
  let gap = false;
  for (let exponent = 4; exponent >= 0; exponent--) {
    const digit = Math.floor(n / 10 ** exponent) % 10;
    if (digit === 0) {
      if (label) gap = true;
      continue;
    }
    if (gap) label += digits[0];
    if (digit !== 1 || exponent !== 1 || label) label += digits[digit];
    label += units[exponent];
    gap = false;
  }
  return label;
}

function headingLabel(
  levels: number[],
  level: 1 | 2 | 3,
  scheme: Numbering["headings"],
) {
  switch (scheme) {
    case "none": return "";
    case "decimal": return levels.slice(0, level).join(".");
    case "chinese":
      switch (level) {
        case 1: return chineseNumber(levels[0]) + "、";
        case 2: return "（" + chineseNumber(levels[1]) + "）";
        case 3: return levels[2] + ".";
        default: return assertNever(level);
      }
    default: return assertNever(scheme);
  }
}

/** Compute labels once for the complete sequence, independently of selection. */
export function numberBlocks(blocks: readonly DocBlock[], rules: Numbering): ReadonlyMap<string, string> {
  const levels = [0, 0, 0];
  const labels = new Map<string, string>();
  let figures = 0;
  let tables = 0;
  for (const block of blocks) {
    switch (block.type) {
      case "title":
      case "paragraph":
      case "list":
        break;
      case "heading": {
        const { level } = block;
        for (let i = 0; i < level - 1; i++) {
          if (levels[i] === 0) levels[i] = 1;
        }
        levels[level - 1]++;
        levels.fill(0, level);
        const label = headingLabel(levels, level, rules.headings);
        if (label) labels.set(block.id, label);
        break;
      }
      case "image":
        if (rules.figures) labels.set(block.id, "图 " + ++figures);
        break;
      case "table":
        if (rules.tables) labels.set(block.id, "表 " + ++tables);
        break;
      default: assertNever(block);
    }
  }
  return labels;
}
