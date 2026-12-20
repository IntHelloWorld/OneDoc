import type { DocBlock } from "../../types/document";
import type { PicturePlacementStyle, StyleProfile } from "../../types/style";
import {
  assertPictureLayout, assertPictureLayoutProperties, PictureLayoutError,
} from "../odxml/pictureLayout";
import { isDeclaredOdAssetPath } from "../imagePolicy";
import { deepClone, deepEqual, isPlainObject } from "./pointer";

type ImageBlock = Extract<DocBlock, { type: "image" }>;
type PlacementProfile = Pick<StyleProfile, "paragraphLayouts" | "picturePlacement">;

/** Only geometry and alignment travel with a reusable placement. No content or VML. */
function assertPlacement(value: unknown, profile: PlacementProfile): asserts value is PicturePlacementStyle {
  if (!isPlainObject(value) || !Object.hasOwn(value, "layout") ||
      Object.keys(value).some(key => key !== "align" && key !== "layout")) {
    throw new PictureLayoutError("图片版式只能指定布局和对齐方式");
  }
  if (Object.hasOwn(value, "align") && value.align !== "left" && value.align !== "center" && value.align !== "right") {
    throw new PictureLayoutError("图片版式仅支持居左、居中或居右");
  }
  const { layout } = value;
  assertPictureLayoutProperties(layout);
  if (layout.text !== undefined || layout.legacyVml !== undefined) {
    throw new PictureLayoutError("可复用图片版式不能包含同段文字或旧版图片设置");
  }
  const ref = layout.paragraphLayoutRef;
  if (ref !== undefined && !profile.paragraphLayouts?.some(p => p.id === ref)) {
    throw new PictureLayoutError("图片版式引用的段落版式 “" + ref + "” 不存在");
  }
}

export function picturePlacementIssue(profile: PlacementProfile): string | null {
  if (profile.picturePlacement === undefined) return null;
  try {
    assertPlacement(profile.picturePlacement, profile);
    return null;
  } catch (error) {
    if (error instanceof PictureLayoutError) return error.message;
    throw error;
  }
}

export function capturePicturePlacement(block: ImageBlock, profile: StyleProfile): PicturePlacementStyle {
  assertPictureLayout(block);
  if (!block.layout) {
    throw new PictureLayoutError("当前图片没有精确宽高，无法提取版式。请选择保留 Word 尺寸的独立图片。");
  }
  const placement = { layout: block.layout, ...(block.align !== undefined && { align: block.align }) };
  assertPlacement(placement, profile);
  return deepClone(placement);
}

// Match the compiler's authored PNG/JPEG signatures and 20 MiB data limit.
// Check the complete encoding, decoding only the signature and padding quartet.
function supportsPlacementSource(src: string, assets?: Readonly<Record<string, string>>): boolean {
  const path = src.trim();
  const uri = isDeclaredOdAssetPath(path) ? assets?.[path] : path;
  if (typeof uri !== "string") return false;
  const header = /^data:image\/(png|jpe?g);base64,/i.exec(uri);
  if (!header) return false;
  const data = uri.slice(header[0].length).replace(/[ \t\r\n\f]/g, "");
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  if (data.length % 4 || data.length / 4 * 3 - padding > 20 * 1024 * 1024 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return false;
  const tail = data.slice(-4);
  if (padding && btoa(atob(tail)) !== tail) return false;
  const signature = atob(data.slice(0, 12));
  return header[1].toLowerCase() === "png"
    ? signature.startsWith("\x89PNG\r\n\x1a\n")
    : signature.startsWith("\xff\xd8\xff");
}

/** Applying a placement replaces width-only sizing, never the destination identity, bytes or text. */
export function placePicture(
  block: ImageBlock, placement: PicturePlacementStyle, profile: StyleProfile,
  odAssets?: Readonly<Record<string, string>>
): ImageBlock {
  assertPlacement(placement, profile);
  assertPictureLayout(block);
  if (block.layout?.legacyVml !== undefined) {
    throw new PictureLayoutError("旧版图片不能更换为此版式");
  }
  if (!supportsPlacementSource(block.src, odAssets)) {
    throw new PictureLayoutError("图片版式仅支持已嵌入文档的 PNG 或 JPEG 图片，请检查图片资源。");
  }
  const { widthMm: _width, align: _align, layout: current, ...content } = block;
  if (current?.text !== undefined && !placement.layout.anchor) {
    throw new PictureLayoutError("嵌入式版式无法保留浮动图片的同段文字");
  }
  const next = { ...content, ...deepClone(placement) };
  const result: ImageBlock = current?.text === undefined ? next
    : { ...next, layout: { ...next.layout, text: current.text } };
  assertPictureLayout(result);
  if (deepEqual(block, result)) {
    throw new PictureLayoutError("当前图片已使用此版式");
  }
  return result;
}
