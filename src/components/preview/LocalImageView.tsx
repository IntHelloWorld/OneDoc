import { useEffect, useState } from "react";
import { Globe, Image as ImageIcon, ShieldAlert } from "lucide-react";
import {
  formatTruncatedRemoteUrl,
  isDeclaredOdAssetPath,
  isRemoteHttpUrl,
  isSafeRasterDataUri,
} from "../../lib/imagePolicy";
import { specToCss } from "../../lib/style";
import type { StyleProfile } from "../../types/style";
import { renderHighlightedText } from "./InlineRenderers";
import type { HighlightConfig, ImageBlock } from "./previewHelpers";

export interface LocalImageViewProps {
  block: ImageBlock;
  style: StyleProfile;
  odAssets: Record<string, string>;
  hl?: HighlightConfig;
}

export function LocalImageView({
  block,
  style,
  odAssets,
  hl,
}: LocalImageViewProps) {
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

  return (
    <figure className={`my-3 flex flex-col ${alignCls}`}>
      {imgElementSrc && !loadFailed ? (
        <img
          src={imgElementSrc}
          alt={block.alt ?? block.caption ?? "文档图片"}
          referrerPolicy={remoteHttpUrl ? "no-referrer" : undefined}
          onError={() => setLoadFailed(true)}
          style={{
            width: block.widthMm ? `${block.widthMm}mm` : undefined,
            maxWidth: "100%",
            height: "auto",
          }}
          className="rounded-sm border border-[rgba(15,23,42,0.08)] shadow-2xs object-contain"
        />
      ) : remoteHttpUrl ? (
        <div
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
        <div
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
        <div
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
