import type { CSSProperties, ReactNode } from "react";
import { Sparkles } from "lucide-react";
import { buildFontFamily, getPageSheetStyle } from "../../lib/style";
import type { StyleProfile } from "../../types/style";
import {
  formatSectionPageNumber,
  type SectionBreakBlock,
} from "./previewHelpers";

export interface SectionSheetChromeProps {
  style: StyleProfile;
  compactFluid?: boolean;
  sectionIndex: number;
  totalSections: number;
  estimatedPages: number;
  sectionStartPage: number;
  breakBlock?: SectionBreakBlock;
  isEmptyOnlyDoc: boolean;
  hasPendingDiff: boolean;
  dividerSlot?: ReactNode;
  insertToolbarSlot?: ReactNode;
  children: ReactNode;
}

export function SectionSheetChrome({
  style,
  compactFluid = false,
  sectionIndex,
  totalSections,
  estimatedPages,
  sectionStartPage,
  breakBlock,
  isEmptyOnlyDoc,
  hasPendingDiff,
  dividerSlot,
  insertToolbarSlot,
  children,
}: SectionSheetChromeProps) {
  const hf = style.headerFooter;
  const baseSheet = getPageSheetStyle(style);
  const orientation = breakBlock?.orientation;
  const isLandscape =
    orientation === "landscape"
      ? true
      : orientation === "portrait"
      ? false
      : style.page.widthMm > style.page.heightMm;

  const sheetW =
    orientation === "landscape"
      ? Math.max(style.page.widthMm, style.page.heightMm)
      : orientation === "portrait"
      ? Math.min(style.page.widthMm, style.page.heightMm)
      : style.page.widthMm;
  const sheetH =
    orientation === "landscape"
      ? Math.min(style.page.widthMm, style.page.heightMm)
      : orientation === "portrait"
      ? Math.max(style.page.widthMm, style.page.heightMm)
      : style.page.heightMm;

  const sheetStyle: CSSProperties = compactFluid
    ? {
        ...baseSheet,
        width: "100%",
        maxWidth: `${sheetW}mm`,
        minHeight: `${sheetH}mm`,
        paddingTop: "24px",
        paddingBottom: "24px",
        paddingLeft: "20px",
        paddingRight: "20px",
      }
    : {
        ...baseSheet,
        width: `${sheetW}mm`,
        minHeight: `${sheetH}mm`,
      };

  const isDifferentFirst = Boolean(
    breakBlock?.differentFirstPage ??
      (sectionIndex === 0 ? hf.differentFirstPage : false)
  );

  const effectiveHeaderText =
    breakBlock?.headerText !== undefined ? breakBlock.headerText : hf.headerText;
  const effectiveFooterText =
    breakBlock?.footerText !== undefined ? breakBlock.footerText : hf.footerText;

  const showHeader = isDifferentFirst
    ? Boolean(hf.showHeader && hf.firstPageHeaderText?.trim())
    : Boolean((hf.showHeader || breakBlock?.headerText) && effectiveHeaderText);
  const renderedHeaderText = isDifferentFirst
    ? hf.firstPageHeaderText
    : effectiveHeaderText;

  const pageNumberSample = formatSectionPageNumber(
    sectionStartPage,
    breakBlock?.pageNumberStyle ?? "decimal",
    hf.pageNumberFormat,
    estimatedPages
  );

  const showFooter = isDifferentFirst
    ? Boolean(hf.showFooter && hf.firstPageFooterText?.trim())
    : Boolean(
        (hf.showFooter || breakBlock?.footerText) &&
          ((hf.showPageNumber && pageNumberSample !== null) ||
            effectiveFooterText)
      );
  const renderedFooterText = isDifferentFirst
    ? hf.firstPageFooterText
    : effectiveFooterText;

  return (
    <div className="w-full flex flex-col items-center">
      {dividerSlot}

      <div
        style={sheetStyle}
        className="onedoc-print-sheet rounded-[2px] shadow-[0_1px_3px_rgba(15,23,42,0.06),0_12px_32px_-8px_rgba(15,23,42,0.08)] ring-1 ring-zinc-900/[0.04] relative flex flex-col justify-between select-text"
      >
        <div className="min-w-0">
          {showHeader && renderedHeaderText && (
            <div
              className="mb-5 pb-1.5 text-[9pt] text-right"
              style={{
                color: style.colors.muted,
                borderBottom: hf.headerBorderBottom
                  ? `0.75pt solid ${style.colors.border}`
                  : undefined,
                fontFamily: buildFontFamily(style.typography.body),
              }}
            >
              {renderedHeaderText}
            </div>
          )}

          <div className="space-y-0.5">
            {isEmptyOnlyDoc && !hasPendingDiff ? (
              <div className="py-24 text-center space-y-2 select-none">
                <div className="w-9 h-9 rounded-xl bg-zinc-100/90 border border-zinc-200/70 flex items-center justify-center mx-auto text-zinc-400">
                  <Sparkles className="w-4 h-4" />
                </div>
                <p className="text-sm text-zinc-400">
                  当前文档为空，可在右侧让 AI Agent 撰写或使用下方快捷插入。
                </p>
              </div>
            ) : (
              children
            )}
          </div>

          {insertToolbarSlot}
        </div>

        {showFooter && (
          <div
            className="mt-10 pt-3 text-[9pt] flex items-center gap-4"
            style={{
              color: style.colors.muted,
              justifyContent:
                hf.pageNumberAlign === "left"
                  ? "flex-start"
                  : hf.pageNumberAlign === "right"
                  ? "flex-end"
                  : "center",
              fontFamily: buildFontFamily(style.typography.body),
            }}
          >
            {renderedFooterText && <span>{renderedFooterText}</span>}
            {!isDifferentFirst &&
              hf.showPageNumber &&
              pageNumberSample !== null && <span>{pageNumberSample}</span>}
          </div>
        )}
      </div>

      {totalSections > 1 && (
        <div className="no-print mt-2 mb-1 inline-flex items-center gap-2 px-2.5 py-0.5 rounded-full text-[10.5px] text-zinc-400 tabular-nums select-none">
          <span>
            第 {sectionIndex + 1} 节 · {isLandscape ? "横向" : "纵向"} ({sheetW}{" "}
            × {sheetH} mm)
          </span>
        </div>
      )}
    </div>
  );
}
