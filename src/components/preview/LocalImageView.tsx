import { useEffect, useState, type CSSProperties } from "react";
import { Globe, Image as ImageIcon, ShieldAlert } from "lucide-react";
import {
  formatTruncatedRemoteUrl,
  isDeclaredOdAssetPath,
  isRemoteHttpUrl,
  isSafeRasterDataUri,
} from "../../lib/imagePolicy";
import { assertPictureLayout } from "../../lib/odxml/pictureLayout";
import { specToCss } from "../../lib/style";
import { paragraphLayoutCss } from "../../lib/style/cssMapper";
import { resolveParagraphLayout } from "../../lib/style/paragraphLayouts";
import type { PictureLayout } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import { renderHighlightedText, renderRuns } from "./InlineRenderers";
import type { HighlightConfig, ImageBlock } from "./previewHelpers";

export interface LocalImageViewProps {
  block: ImageBlock;
  style: StyleProfile;
  odAssets: Record<string, string>;
  hl?: HighlightConfig;
}

// Keep anchors in reading order. Only Word resolves vertical offsets, wrapping
// and overlap after pagination. Constrain the horizontal hint to this column.
function pictureStyles(layout: PictureLayout, marginLeftMm: number): {
  frame: CSSProperties;
  raster: CSSProperties;
} {
  const { widthEmu, heightEmu, anchor, fill, grayscale, bilevel } = layout;
  const width = `${widthEmu / 36000}mm`;
  const frame: CSSProperties = {
    position: "relative",
    overflow: "hidden",
    width,
    maxWidth: "100%",
    aspectRatio: `${widthEmu} / ${heightEmu}`,
    backgroundColor: fill,
  };
  if (anchor) {
    const x = anchor.xEmu / 36000 - (anchor.horizontal === "page" ? marginLeftMm : 0);
    frame.alignSelf = "flex-start";
    frame.marginLeft = `clamp(0mm, ${x}mm, 100% - ${width})`;
  }
  const raster: CSSProperties = {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    objectFit: "fill",
    filter: bilevel ? "grayscale(1) contrast(1000)" : grayscale ? "grayscale(1)" : undefined,
  };
  if (layout.crop) {
    const { left = 0, right = 0, top = 0, bottom = 0 } = layout.crop;
    const sx = 65536 / (65536 - left - right);
    const sy = 65536 / (65536 - top - bottom);
    raster.transformOrigin = "top left";
    raster.transform = `scale(${sx}, ${sy}) translate(${-100 * left / 65536}%, ${-100 * top / 65536}%)`;
  }
  return { frame, raster };
}

export function LocalImageView({
  block,
  style,
  odAssets,
  hl,
}: LocalImageViewProps) {
  assertPictureLayout(block);
  const picture = block.layout && pictureStyles(block.layout, style.page.marginLeftMm);
  const hostRef = block.layout?.paragraphLayoutRef;
  const host = resolveParagraphLayout(hostRef, style.paragraphLayouts);
  const text = block.layout?.text;
  const trimmedSrc = block.src.trim();
  const [remoteApproved, setRemoteApproved] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    setRemoteApproved(false);
    setLoadFailed(false);
  }, [trimmedSrc]);

  const assetDataUri = Object.prototype.hasOwnProperty.call(
    odAssets,
    trimmedSrc
  )
    ? odAssets[trimmedSrc]
    : undefined;
  const safeRasterDataUri = isSafeRasterDataUri(trimmedSrc);
  const remoteHttpUrl = isRemoteHttpUrl(trimmedSrc);
  const declaredOdAsset = isDeclaredOdAssetPath(trimmedSrc);

  const alignCls =
    block.align === "left"
      ? "items-start text-left"
      : block.align === "right"
      ? "items-end text-right"
      : "items-center text-center";

  let imgElementSrc: string | null = null;
  if (assetDataUri && isSafeRasterDataUri(assetDataUri)) {
    imgElementSrc = assetDataUri;
  } else if (safeRasterDataUri) {
    imgElementSrc = trimmedSrc;
  } else if (remoteHttpUrl && remoteApproved) {
    imgElementSrc = trimmedSrc;
  }

  const remoteInfo = remoteHttpUrl
    ? formatTruncatedRemoteUrl(trimmedSrc)
    : null;
  const image = imgElementSrc && !loadFailed ? (
    <img
      src={imgElementSrc}
      alt={block.alt ?? block.caption ?? "文档图片"}
      referrerPolicy={remoteHttpUrl ? "no-referrer" : undefined}
      onError={() => setLoadFailed(true)}
      style={picture ? picture.raster : {
        width: block.widthMm ? `${block.widthMm}mm` : undefined,
        maxWidth: "100%",
        height: "auto",
      }}
      className={picture ? undefined : "rounded-sm border border-[rgba(15,23,42,0.08)] shadow-2xs object-contain"}
    />
  ) : null;
  const drawing = image && picture ? (
    <div
      style={{
        ...picture.frame,
        ...(!block.layout?.anchor && host && { display: "inline-block" }),
      }}
      title={block.layout?.anchor ? "浮动位置和环绕方式请以 Word 预览为准" : undefined}
    >
      {image}
    </div>
  ) : image;

  return (
    <figure className={`my-3 flex flex-col ${alignCls}`}>
      {hostRef && !host && (
        <div role="alert" className="no-print text-xs text-amber-800">
          图片引用的段落版式 “{hostRef}” 不存在，请在 ODXML 源码中修正或移除 data-paragraph-layout-ref。
        </div>
      )}
      {drawing ? (
        host && !text ? (
          <div style={{
            ...specToCss(style.typography.body, false, block.align ?? "center"),
            ...paragraphLayoutCss(host),
            alignSelf: "stretch",
          }}>
            {drawing}
          </div>
        ) : drawing
      ) : remoteHttpUrl ? (
        <div data-writer-decoration=""
          onClick={(e) => e.stopPropagation()}
          style={{
            width: block.widthMm ? `${block.widthMm}mm` : "100%",
            maxWidth: "100%",
          }}
          className="px-4 py-4 rounded-lg border border-dashed border-[#FCD34D] bg-[#FEF3C7]/45 text-[#475569] flex flex-col items-center justify-center gap-1.5 text-xs"
        >
          <div className="flex items-center gap-1.5 font-medium text-[#B45309]">
            <Globe className="w-4 h-4 text-[#D97706] shrink-0" strokeWidth={1.5} />
            <span>
              {loadFailed
                ? "外部网络图片加载失败"
                : "外部网络图片（防自动外联，点击加载）"}
            </span>
          </div>
          {remoteInfo?.host && (
            <span className="text-[11px] font-medium text-[#B45309]">
              {remoteInfo.host}
            </span>
          )}
          <span
            title={trimmedSrc}
            className="text-[10.5px] font-mono text-[#64748B] break-all max-w-full text-center"
          >
            {remoteInfo?.displayUrl ?? trimmedSrc}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setLoadFailed(false);
              setRemoteApproved(true);
            }}
            className="no-print mt-1 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white hover:bg-[#FEF3C7] text-[#B45309] border border-[#FCD34D] transition-colors duration-150 cursor-pointer"
          >
            <ImageIcon className="w-3 h-3" strokeWidth={1.5} />
            <span>{loadFailed ? "重试加载" : "加载图片"}</span>
          </button>
        </div>
      ) : declaredOdAsset ? (
        <div data-writer-decoration=""
          style={{
            width: block.widthMm ? `${block.widthMm}mm` : "100%",
            maxWidth: "100%",
          }}
          className="px-4 py-6 rounded-lg border border-dashed border-[rgba(15,23,42,0.14)] bg-[#FAFBFC] text-[#475569] flex flex-col items-center justify-center gap-1.5 text-xs"
        >
          <ImageIcon className="w-5 h-5 text-[#94A3B8]" strokeWidth={1.5} />
          <span className="font-medium text-[#0F172A]">
            {block.alt || "内嵌图片资产缺失"}
          </span>
          <span className="text-[11px] font-mono text-[#94A3B8] break-all max-w-full">
            {trimmedSrc}
          </span>
        </div>
      ) : (
        <div data-writer-decoration=""
          style={{
            width: block.widthMm ? `${block.widthMm}mm` : "100%",
            maxWidth: "100%",
          }}
          className="px-4 py-5 rounded-lg border border-dashed border-[#F5C2C8] bg-[#FDECEE]/55 text-[#475569] flex flex-col items-center justify-center gap-1.5 text-xs"
        >
          <div className="flex items-center gap-1.5 font-medium text-[#C2253A]">
            <ShieldAlert className="w-4 h-4 shrink-0" strokeWidth={1.5} />
            <span>
              {loadFailed
                ? "图片解码失败"
                : "不支持自动读取本地路径图片（安全策略拦截）"}
            </span>
          </div>
          <span className="text-[11px] text-[#475569] text-center">
            请通过下方「插入图片」重新选择嵌入为文档安全资产。
          </span>
          {trimmedSrc && (
            <span className="text-[10.5px] font-mono text-[#94A3B8] break-all max-w-full">
              {trimmedSrc.length > 96
                ? `${trimmedSrc.slice(0, 93)}...`
                : trimmedSrc}
            </span>
          )}
        </div>
      )}

      {text && (
        <p style={{
          ...specToCss(style.typography.body, undefined, block.align),
          ...paragraphLayoutCss(host),
          alignSelf: "stretch",
          whiteSpace: "pre-wrap",
        }}>
          {renderRuns([{ text, ...(host?.mark && { typography: host.mark }) }], hl)}
        </p>
      )}
      {block.caption && (
        <figcaption
          className="mt-1.5"
          style={{
            ...specToCss(style.typography.caption, false),
            textAlign:
              block.align === "left"
                ? "left"
                : block.align === "right"
                ? "right"
                : "center",
          }}
        >
          {renderHighlightedText(block.caption, hl)}
        </figcaption>
      )}
    </figure>
  );
}
