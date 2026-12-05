import { Eye } from "lucide-react";
import { buildFontFamily, specToCss } from "../../lib/style";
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
    <div className="rounded-xl border border-[rgba(15,23,42,0.06)] bg-[#F2F4F7] p-4 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#475569]">
          <Eye className="w-3.5 h-3.5 text-[#2563EB]" strokeWidth={1.5} />
          <span>实时样式样张预览 · 所见即导出</span>
        </div>
        <span className="text-[11px] font-mono text-[#64748B] tabular-nums">
          {draft.page.size} · {draft.page.marginTopMm}/
          {draft.page.marginBottomMm}/{draft.page.marginLeftMm}/
          {draft.page.marginRightMm} mm
        </span>
      </div>

      <div className="p-6 rounded-sm bg-white onedoc-sheet-shadow space-y-1">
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
