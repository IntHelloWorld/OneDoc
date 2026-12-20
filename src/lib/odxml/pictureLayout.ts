import type { DocBlock, PictureAnchor, PictureCrop, PictureLayout } from "../../types/document";
import { isLayoutId } from "../style/headingLayouts";

type ImageBlock = Extract<DocBlock, { type: "image" }>;
const MAX_EMU = 20_116_800;

const cropNames = {
  left: "data-crop-left",
  top: "data-crop-top",
  right: "data-crop-right",
  bottom: "data-crop-bottom",
} as const satisfies Record<keyof PictureCrop, string>;

const anchorNames = {
  xEmu: "data-x-emu",
  yEmu: "data-y-emu",
  horizontal: "data-relative-x",
  vertical: "data-relative-y",
  wrap: "data-wrap",
  zIndex: "data-z-index",
  allowOverlap: "data-allow-overlap",
  behindText: "data-behind-text",
} as const satisfies Record<keyof PictureAnchor, string>;

// The order here is shared by the attribute reader and canonical writer.
const names = {
  widthEmu: "data-width-emu",
  heightEmu: "data-height-emu",
  ...cropNames,
  grayscale: "data-grayscale",
  bilevel: "data-bilevel",
  fill: "data-picture-fill",
  ...anchorNames,
  snapToGrid: "data-picture-snap",
  legacyVml: "data-legacy-vml",
  paragraphLayoutRef: "data-paragraph-layout-ref",
  text: "data-anchor-text",
} as const satisfies Record<keyof (Omit<PictureLayout, "crop" | "anchor"> & PictureCrop & PictureAnchor), string>;

const fields = Object.keys(names) as (keyof typeof names)[];
const cropFields = Object.keys(cropNames);
const anchorFields = Object.keys(anchorNames);
const layoutFields = [
  "crop", "anchor", ...fields.filter(key => !cropFields.includes(key) && !anchorFields.includes(key)),
];
export const pictureAttributes = new Set<string>(Object.values(names));

export class PictureLayoutError extends Error {}

function checkRecord(value: unknown, allowed: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      !Object.keys(value).length || Object.entries(value).some(([key, item]) =>
        !allowed.includes(key) || item === undefined || item === null
      )) {
    throw new PictureLayoutError("图片版式包含无效字段或空值");
  }
}

function integer(value: unknown, low: number, high: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= low && value <= high;
}

function assertCrop(crop: unknown): void {
  checkRecord(crop, cropFields);
  const { left = 0, top = 0, right = 0, bottom = 0 } = crop;
  if (!integer(left, 0, 65535) || !integer(top, 0, 65535) ||
      !integer(right, 0, 65535) || !integer(bottom, 0, 65535) ||
      left + right >= 65536 || top + bottom >= 65536) {
    throw new PictureLayoutError("图片裁剪值须为 0–65535 的整数，每对相对边的总和须小于 65536");
  }
}

function assertAnchor(anchor: unknown): asserts anchor is PictureAnchor {
  checkRecord(anchor, anchorFields);
  const { xEmu, yEmu, horizontal, vertical, wrap, zIndex, behindText, allowOverlap } = anchor;
  if (!integer(xEmu, -MAX_EMU, MAX_EMU) || !integer(yEmu, -MAX_EMU, MAX_EMU)) {
    throw new PictureLayoutError("浮动图片须指定水平和垂直偏移量，范围为 ±20116800 EMU");
  }
  if (!integer(zIndex, 0, 2147483647)) {
    throw new PictureLayoutError("浮动图片的层级须为 0–2147483647 的整数");
  }
  if ((horizontal !== "column" && horizontal !== "margin" && horizontal !== "page") ||
      (vertical !== "paragraph" && vertical !== "margin" && vertical !== "page") ||
      (wrap !== "topAndBottom" && wrap !== "none")) {
    throw new PictureLayoutError("浮动图片须指定有效的水平、垂直定位基准和环绕方式");
  }
  if ((behindText !== undefined && typeof behindText !== "boolean") ||
      (allowOverlap !== undefined && typeof allowOverlap !== "boolean")) {
    throw new PictureLayoutError("图片重叠和衬于文字下方选项须为 true 或 false");
  }
  if (behindText && wrap !== "none") {
    throw new PictureLayoutError("衬于文字下方的图片必须禁用环绕");
  }
}

export function assertPictureLayoutProperties(layout: unknown): asserts layout is PictureLayout {
  checkRecord(layout, layoutFields);
  if (!integer(layout.widthEmu, 1, MAX_EMU) || !integer(layout.heightEmu, 1, MAX_EMU)) {
    throw new PictureLayoutError("图片宽高须为 1–20116800 EMU 的整数");
  }
  if (layout.crop !== undefined) assertCrop(layout.crop);
  if (layout.anchor !== undefined) assertAnchor(layout.anchor);
  if (layout.legacyVml === true && layout.anchor && (
    layout.anchor.horizontal !== "column" || layout.anchor.vertical !== "paragraph" ||
    layout.anchor.wrap !== "topAndBottom"
  )) {
    throw new PictureLayoutError("旧版图片仅支持相对栏与段落的上下环绕");
  }
  for (const field of ["grayscale", "bilevel", "snapToGrid", "legacyVml"]) {
    if (layout[field] !== undefined && typeof layout[field] !== "boolean") {
      throw new PictureLayoutError("图片灰度、黑白、旧版排版和对齐网格选项须为 true 或 false");
    }
  }
  if (layout.fill !== undefined && (typeof layout.fill !== "string" || !/^#[0-9a-fA-F]{6}$/.test(layout.fill))) {
    throw new PictureLayoutError("图片填充色应为 #RRGGBB");
  }
  if (layout.paragraphLayoutRef !== undefined && !isLayoutId(layout.paragraphLayoutRef)) {
    throw new PictureLayoutError("图片的段落版式标识无效");
  }
  const { text } = layout;
  if (text !== undefined && (!layout.anchor || typeof text !== "string" || !text ||
      text.length > 65536 || /[\p{Cc}\p{Cs}\u2028\u2029\uFFFE\uFFFF]/u.test(text) ||
      Array.from(text).length > 32768)) {
    throw new PictureLayoutError("浮动图片的同段文字须为 1–32768 个字符的单行文本");
  }
}

export function assertPictureLayout(image: ImageBlock): void {
  if (image.widthMm === null) throw new PictureLayoutError("图片宽度不能为 null");
  if (image.layout === undefined) return;
  if (image.widthMm !== undefined) throw new PictureLayoutError("图片不能同时指定宽度和精确版式");
  assertPictureLayoutProperties(image.layout);
}

function decodeValue(field: keyof typeof names, raw: string): string | number | boolean {
  switch (field) {
    case "widthEmu": case "heightEmu": case "zIndex":
    case "left": case "top": case "right": case "bottom":
      return /^[0-9]+$/.test(raw) ? Number(raw) : raw;
    case "xEmu": case "yEmu":
      return /^-?[0-9]+$/.test(raw) ? Number(raw) : raw;
    case "allowOverlap": case "behindText": case "grayscale": case "bilevel": case "snapToGrid": case "legacyVml":
      return raw === "true" || raw === "false" ? raw === "true" : raw;
    default:
      return raw;
  }
}

export function parsePictureLayout(attrs: Map<string, string>): PictureLayout | undefined {
  const layout: Record<string, unknown> = {};
  const crop: Record<string, unknown> = {};
  const anchor: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = attrs.get(names[field]);
    if (raw === undefined) continue;
    const target = cropFields.includes(field) ? crop : anchorFields.includes(field) ? anchor : layout;
    target[field] = decodeValue(field, raw);
  }
  if (Object.keys(crop).length) layout.crop = crop;
  if (Object.keys(anchor).length) layout.anchor = anchor;
  if (!Object.keys(layout).length) return;
  if (attrs.has("data-width-mm")) throw new PictureLayoutError("图片不能同时指定 data-width-mm 和精确版式");
  assertPictureLayoutProperties(layout);
  return layout;
}

export function serializePictureAttributes(image: ImageBlock): [string, string][] {
  assertPictureLayout(image);
  if (!image.layout) return [];
  const { crop, anchor, ...rest } = image.layout;
  const flat = { ...rest, ...crop, ...anchor };
  const attrs: [string, string][] = [];
  for (const field of fields) {
    const value = flat[field];
    if (value !== undefined) attrs.push([names[field], String(value)]);
  }
  return attrs;
}
