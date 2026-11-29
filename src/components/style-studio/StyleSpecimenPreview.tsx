import { Sparkles } from "lucide-react";
import { buildFontFamily, specToCss } from "../../lib/styleCssMapper";
import type { StyleProfile } from "../../types/style";

export interface StyleSpecimenPreviewProps {
  draft: StyleProfile;
  specimenHeadingNumbers: Map<string, string>;
}

export function StyleSpecimenPreview({
  draft,
  specimenHeadingNumbers,
}: StyleSpecimenPreviewProps) {
  const h1SamplePrefix = specimenHeadingNumbers.get("spec-h1") ?? "";
  const h2SamplePrefix = specimenHeadingNumbers.get("spec-h2") ?? "";
  const h1Preview = `${h1SamplePrefix}项目背景与目标`;
  const h2Preview = `${h2SamplePrefix}核心技术路线`;

  const thColor =
    draft.table.style === "three_line" || draft.table.headerBg === "transparent"
      ? draft.typography.tableHeader.color
      : draft.table.headerTextColor;

  return (
    <div className="rounded-xl border border-zinc-200/75 bg-[#F4F5F7] p-4 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-500">
          <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
          <span>实时样式样张预览 · 所见即导出</span>
        </div>
        <span className="text-[10.5px] font-mono text-zinc-400 tabular-nums">
          {draft.page.size} · {draft.page.marginTopMm}/
          {draft.page.marginBottomMm}/{draft.page.marginLeftMm}/
          {draft.page.marginRightMm} mm
        </span>
      </div>

      <div className="p-6 rounded-xl bg-white border border-zinc-200/80 shadow-[0_6px_24px_-12px_rgba(15,23,42,0.12)] space-y-1">
        <div style={specToCss(draft.typography.title)}>
          文档主标题效果示例 Title
        </div>
        <div style={specToCss(draft.typography.h1)}>{h1Preview}</div>
        <div style={specToCss(draft.typography.h2)}>{h2Preview}</div>
        <p style={specToCss(draft.typography.body)}>
          本段正文实时呈现当前设置的中文字体（{draft.typography.body.fontZh}
          ）、西文字体（{draft.typography.body.fontEn}）、字号（
          {draft.typography.body.sizePt}pt）、行距及首行缩进{" "}
          {draft.typography.body.firstLineIndentChars} 字符的效果。
        </p>
        <div className="pt-2">
          <table
            style={{
              width: "100%",
              borderCollapse: "collapse",
              borderTop:
                draft.table.style === "three_line"
                  ? `1.5pt solid ${draft.table.borderColor}`
                  : `0.75pt solid ${draft.table.borderColor}`,
              borderBottom:
                draft.table.style === "three_line"
                  ? `1.5pt solid ${draft.table.borderColor}`
                  : `0.75pt solid ${draft.table.borderColor}`,
            }}
          >
            <thead>
              <tr
                style={{
                  backgroundColor:
                    draft.table.style === "three_line" ||
                    draft.table.headerBg === "transparent"
                      ? "transparent"
                      : draft.table.headerBg,
                  borderBottom: `0.75pt solid ${draft.table.borderColor}`,
                }}
              >
                <th
                  style={{
                    fontFamily: buildFontFamily(draft.typography.tableHeader),
                    fontSize: `${draft.typography.tableHeader.sizePt}pt`,
                    color: thColor,
                    padding: "4pt 8pt",
                    textAlign: "left",
                  }}
                >
                  指标项
                </th>
                <th
                  style={{
                    fontFamily: buildFontFamily(draft.typography.tableHeader),
                    fontSize: `${draft.typography.tableHeader.sizePt}pt`,
                    color: thColor,
                    padding: "4pt 8pt",
                    textAlign: "left",
                  }}
                >
                  规范说明
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td
                  style={{
                    fontFamily: buildFontFamily(draft.typography.tableCell),
                    fontSize: `${draft.typography.tableCell.sizePt}pt`,
                    padding: "4pt 8pt",
                  }}
                >
                  版心参数
                </td>
                <td
                  style={{
                    fontFamily: buildFontFamily(draft.typography.tableCell),
                    fontSize: `${draft.typography.tableCell.sizePt}pt`,
                    padding: "4pt 8pt",
                  }}
                >
                  {draft.page.size} · 上{draft.page.marginTopMm} / 左
                  {draft.page.marginLeftMm}mm
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
