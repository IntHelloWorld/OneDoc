import { z } from "zod";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const text = z.string().regex(/^[^\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF\p{Cs}]*$/u);
export const nameSchema = text.refine(value =>
  value !== "" && value.trim() === value && Array.from(value).length <= 80 && !/\p{Cc}/u.test(value),
);

const fontSchema = z.strictObject({
  cjk: nameSchema,
  latin: nameSchema,
  sizePt: z.number().min(5).max(72).multipleOf(0.5),
  bold: z.boolean(),
  align: z.enum(["left", "center", "right", "justify"]),
});
const spacing = z.int().min(0).max(144);
const heading = z.strictObject({
  font: fontSchema,
  indentPt: z.int().min(0).max(72),
  beforePt: spacing,
  afterPt: spacing,
});
const groups = z.strictObject({
  title: fontSchema,
  heading1: heading,
  heading2: heading,
  heading3: heading,
  body: z.strictObject({
    font: fontSchema,
    firstLineChars: z.number().min(0).max(8),
    lineSpacing: z.number().min(1).max(3),
    beforePt: spacing,
    afterPt: spacing,
  }),
  table: z.strictObject({
    header: fontSchema,
    cell: fontSchema,
    border: z.enum(["grid", "horizontal", "none"]),
  }),
  figureCaption: fontSchema,
  tableCaption: fontSchema,
});
const margin = z.int().min(0).max(100);
const page = z.strictObject({
  paper: z.enum(["a4", "letter"]),
  topMm: margin,
  rightMm: margin,
  bottomMm: margin,
  leftMm: margin,
}).refine(p =>
  p.leftMm + p.rightMm <= (p.paper === "a4" ? 210 : 215) - 50 &&
  p.topMm + p.bottomMm <= (p.paper === "a4" ? 297 : 279) - 50,
  "请至少留出 50 毫米的正文区域",
);

export const templateSchema = z.strictObject({
  format: z.literal("onedoc-next.template"),
  version: z.literal(1),
  id,
  name: nameSchema,
  base: z.enum(["report", "brief"]),
  groups,
  review: z.record(groups.keyof(), z.enum(["pending", "confirmed", "unused"])),
  numbering: z.strictObject({
    headings: z.enum(["none", "decimal", "chinese"]),
    figures: z.boolean(),
    tables: z.boolean(),
  }),
  page,
});

export type Font = z.infer<typeof fontSchema>;
export type Template = z.infer<typeof templateSchema>;
export type Group = keyof Template["groups"];

const rows = z.array(z.array(text).min(1).max(63)).min(2).max(1000)
  .refine(values => values.every(row => row.length === values[0].length), "表格各行列数须一致");
const maxImageBytes = 8 * 1024 * 1024;

export const blockSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("title"), id, text }),
  z.strictObject({ type: z.literal("heading"), id, level: z.literal([1, 2, 3]), text }),
  z.strictObject({ type: z.literal("paragraph"), id, text }),
  z.strictObject({
    type: z.literal("list"), id, ordered: z.boolean(), items: z.array(text).min(1).max(1000),
  }),
  z.strictObject({ type: z.literal("table"), id, rows, caption: text }),
  z.strictObject({
    type: z.literal("image"), id, caption: text,
    mime: z.enum(["image/png", "image/jpeg"]),
    data: z.base64().min(4).max(Math.ceil(maxImageBytes / 3) * 4),
  }).refine(image => {
    // Rust decodes the actual pixels before the image crosses into the WebView.
    const padding = image.data.endsWith("==") ? 2 : image.data.endsWith("=") ? 1 : 0;
    return image.data.length / 4 * 3 - padding <= maxImageBytes &&
      image.data.startsWith(image.mime === "image/png" ? "iVBORw0KGgo" : "/9j/");
  }, "图片类型与数据不匹配"),
]);

export type DocBlock = z.infer<typeof blockSchema>;

export function assertNever(_value: never): never {
  throw new Error("不支持的正文类型");
}

const encoder = new TextEncoder();
const bytes = (value: string) => encoder.encode(value).byteLength;

function blockBytes(block: DocBlock): number {
  switch (block.type) {
    case "title":
    case "heading":
    case "paragraph": return bytes(block.text);
    case "list": return block.items.reduce((n, item) => n + bytes(item), 0);
    case "table": return block.rows.reduce(
      (n, row) => row.reduce((size, cell) => size + bytes(cell), n), bytes(block.caption),
    );
    case "image": return block.data.length + bytes(block.caption);
    default: return assertNever(block);
  }
}

function elements(block: DocBlock): number {
  switch (block.type) {
    case "title":
    case "heading":
    case "paragraph":
    case "image": return 1;
    case "list": return 1 + block.items.length;
    case "table": return 1 + block.rows.reduce((n, row) => n + row.length, 0);
    default: return assertNever(block);
  }
}

export const documentSchema = z.strictObject({
  format: z.literal("onedoc-next.document"),
  version: z.literal(1),
  id,
  name: nameSchema,
  blocks: z.array(blockSchema).max(10_000),
  template: templateSchema,
}).refine(doc =>
  new Set(doc.blocks.map(block => block.id)).size === doc.blocks.length,
  "正文块标识符重复",
).refine(doc =>
  doc.blocks.filter(block => block.type === "title").length <= 1,
  "文档仅支持一个总标题",
).refine(doc =>
  doc.blocks.reduce((n, block) => n + elements(block), 0) <= 100_000,
  "正文块、列表项与表格单元格总数超过 100000",
).refine(doc =>
  doc.blocks.reduce((n, block) => n + blockBytes(block), 0) <= 32 * 1024 * 1024,
  "正文与图片总量超过 32 MiB",
);

export type Document = z.infer<typeof documentSchema>;
