import { useMemo } from "react";
import {
  BookOpen,
  Heading,
  ListOrdered,
  ListTree,
  SeparatorHorizontal,
} from "lucide-react";
import { useJumpToBlock } from "../../hooks/useJumpToBlock";
import { computeHeadingDisplay, multiBodyOutline } from "../../lib/numbering";
import {
  getHeadingDisplayPrefix,
  getHeadingDisplayText,
} from "../../lib/style";
import { useActiveStyle, useAppStore } from "../../store/useAppStore";
import { ReadOnlyExternalNotice } from "../common/ReadOnlyExternalNotice";

type OutlineEntry =
  | { kind: "title"; id: string; text: string }
  | { kind: "subtitle"; id: string; text: string }
  | {
      kind: "heading";
      id: string;
      level: 1 | 2 | 3 | 4;
      prefix: string;
      text: string;
    }
  | { kind: "toc"; id: string; text: string; maxLevel: number }
  | {
      kind: "section_break";
      id: string;
      sectionNumber: number;
      label: string;
      badges: string[];
    };

const INDENT_CLS: Record<1 | 2 | 3 | 4, string> = {
  1: "pl-2",
  2: "pl-4",
  3: "pl-6",
  4: "pl-8",
};

const LEVEL_BADGE_CLS: Record<1 | 2 | 3 | 4, string> = {
  1: "bg-[#EEF1F5] text-[#0F172A]",
  2: "bg-[#F1F5F9] text-[#475569]",
  3: "bg-[#F8FAFC] text-[#64748B]",
  4: "bg-[#F8FAFC] text-[#94A3B8]",
};

function formatPageNumStyle(style?: string): string | null {
  switch (style) {
    case "decimal":
      return "数字页码";
    case "lowerRoman":
      return "小写罗马";
    case "upperRoman":
      return "大写罗马";
    case "none":
      return "无页码";
    default:
      return null;
  }
}

export function OutlinePanel() {
  const doc = useAppStore((s) => s.document);
  const activeFileKind = useAppStore((s) => s.activeFileKind);
  const odCorruptError = useAppStore((s) => s.odCorruptError);
  const selectedBlockIds = useAppStore((s) => s.selectedBlockIds);
  const renumberCurrentDocument = useAppStore((s) => s.renumberCurrentDocument);
  const handleJump = useJumpToBlock();
  const activeStyle = useActiveStyle();
  const policy = useAppStore(s => s.activeNativeTemplate?.multiBody?.policy);

  const headingDisplayMap = useMemo(
    () => policy
      ? new Map(multiBodyOutline(policy, doc, activeStyle.numbering).map(label => [label.blockId, label]))
      : computeHeadingDisplay(doc.blocks, activeStyle.numbering),
    [doc, activeStyle.numbering, policy]
  );

  const entries = useMemo<OutlineEntry[]>(() => {
    const out: OutlineEntry[] = [];
    let sectionNum = 1;

    for (const b of doc.blocks) {
      if (b.type === "title") {
        out.push({
          kind: "title",
          id: b.id,
          text: b.text.trim() || "(无主标题)",
        });
      } else if (b.type === "subtitle") {
        out.push({
          kind: "subtitle",
          id: b.id,
          text: b.text.trim() || "(无副标题)",
        });
      } else if (b.type === "heading") {
        const prefix = getHeadingDisplayPrefix(
          b,
          headingDisplayMap,
          activeStyle.numbering
        );
        const fullText = getHeadingDisplayText(
          b,
          headingDisplayMap,
          activeStyle.numbering
        );
        const cleanText =
          prefix && fullText.startsWith(prefix)
            ? fullText.slice(prefix.length)
            : fullText;
        out.push({
          kind: "heading",
          id: b.id,
          level: b.level,
          prefix,
          text: cleanText.trim() || "(空标题)",
        });
      } else if (b.type === "toc") {
        out.push({
          kind: "toc",
          id: b.id,
          text: b.title?.trim() || "目录",
          maxLevel: b.maxLevel ?? 3,
        });
      } else if (b.type === "section_break") {
        sectionNum += 1;
        const badges: string[] = [];
        if (b.orientation === "landscape") badges.push("横向");
        else if (b.orientation === "portrait") badges.push("纵向");
        const pn = formatPageNumStyle(b.pageNumberStyle);
        if (pn) badges.push(pn);
        if (b.breakType === "continuous") badges.push("连续");
        out.push({
          kind: "section_break",
          id: b.id,
          sectionNumber: sectionNum,
          label: b.label?.trim() || `第 ${sectionNum} 节`,
          badges,
        });
      }
    }

    return out;
  }, [doc.blocks, headingDisplayMap, activeStyle.numbering]);

  if (activeFileKind === "docx" || activeFileKind === "pdf") {
    const extLabel = activeFileKind === "pdf" ? "PDF" : "DOCX";
    return (
      <div className="flex-1 flex flex-col items-center justify-center">
        <ReadOnlyExternalNotice
          title={`外部 ${extLabel} 只读预览模式`}
          description={
            activeFileKind === "docx"
              ? "点击顶部的「转为 .od 文档」后即可查看完整章节大纲。"
              : "当前为外部 PDF 只读预览模式，不支持直接编辑与章节大纲跳转。"
          }
          icon={<ListTree className="w-4 h-4" strokeWidth={1.5} />}
        />
      </div>
    );
  }

  const isRichSemanticDoc =
    activeFileKind === "od" || activeFileKind === "welcome";
  const showRenumberButton =
    isRichSemanticDoc && !activeStyle.numbering.enabled;

  const headingCount = entries.filter((e) => e.kind === "heading").length;
  const sectionCount =
    entries.filter((e) => e.kind === "section_break").length + 1;

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Borderless Outline Header Row with Conditional Renumber Action */}
      <div className="px-3 py-2 flex items-center justify-between gap-2 shrink-0">
        <span className="text-xs font-semibold text-[#0F172A] tracking-tight truncate">
          文档大纲
        </span>
        {showRenumberButton && !policy ? (
          <button
            type="button"
            onClick={() => renumberCurrentDocument()}
            disabled={Boolean(odCorruptError)}
            title={
              odCorruptError
                ? "请先修复 doc.xml 语法错误后再重排编号"
                : "按当前模板规范确定性重排全部标题编号"
            }
            aria-label="重新编号"
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-35 disabled:pointer-events-none transition-colors duration-150 cursor-pointer shrink-0 whitespace-nowrap"
          >
            <ListOrdered className="w-3 h-3 shrink-0" strokeWidth={1.5} />
            <span>重新编号</span>
          </button>
        ) : (
          <span className="text-[11px] font-mono text-[#94A3B8] tabular-nums shrink-0">
            {headingCount} 标题 · {sectionCount} 节
          </span>
        )}
      </div>

      {/* Borderless Hierarchical Outline List */}
      <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-0.5">
        {entries.length === 0 ? (
          <div className="mx-1 my-4 p-4 rounded-xl border border-dashed border-[rgba(15,23,42,0.10)] text-center space-y-2">
            <div className="w-8 h-8 rounded-lg bg-[#EEF1F5] flex items-center justify-center mx-auto text-[#64748B]">
              <ListTree className="w-4 h-4" strokeWidth={1.5} />
            </div>
            <p className="text-xs font-medium text-[#0F172A]">
              暂无章节大纲节点
            </p>
            <p className="text-[11px] text-[#64748B] leading-relaxed">
              添加主标题、章节标题 (H1–H4)、目录或分节符后，将自动在此生成导航大纲。
            </p>
          </div>
        ) : (
          entries.map((entry) => {
            const isSelected = selectedBlockIds.includes(entry.id);

            if (entry.kind === "title") {
              return (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => handleJump(entry.id)}
                  title={entry.text}
                  className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left transition-colors duration-150 cursor-pointer ${
                    isSelected
                      ? "bg-[#EEF1F5] text-[#0F172A] font-semibold"
                      : "text-[#0F172A] hover:bg-[#EEF1F5]/70 font-medium"
                  }`}
                >
                  <Heading
                    className={`w-3.5 h-3.5 shrink-0 ${
                      isSelected ? "text-[#2563EB]" : "text-[#64748B]"
                    }`}
                    strokeWidth={1.5}
                  />
                  <span className="text-xs truncate flex-1">{entry.text}</span>
                </button>
              );
            }

            if (entry.kind === "subtitle") {
              return (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => handleJump(entry.id)}
                  title={entry.text}
                  className={`w-full flex items-center gap-2 pl-4 pr-2 py-1 rounded-lg text-left transition-colors duration-150 cursor-pointer ${
                    isSelected
                      ? "bg-[#EEF1F5] text-[#0F172A] font-medium"
                      : "text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5]/70"
                  }`}
                >
                  <span className="text-[9.5px] font-medium px-1 py-[1px] rounded bg-[#F1F5F9] text-[#64748B] shrink-0">
                    副
                  </span>
                  <span className="text-[11.5px] truncate flex-1">
                    {entry.text}
                  </span>
                </button>
              );
            }

            if (entry.kind === "toc") {
              return (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => handleJump(entry.id)}
                  title={`${entry.text} (1–${entry.maxLevel} 级)`}
                  className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left transition-colors duration-150 cursor-pointer ${
                    isSelected
                      ? "bg-[#EEF1F5] text-[#0F172A] font-semibold"
                      : "text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5]/70"
                  }`}
                >
                  <span className="flex items-center gap-1.5 min-w-0">
                    <BookOpen
                      className={`w-3.5 h-3.5 shrink-0 ${
                        isSelected ? "text-[#2563EB]" : "text-[#64748B]"
                      }`}
                      strokeWidth={1.5}
                    />
                    <span className="text-xs font-medium truncate">
                      {entry.text}
                    </span>
                  </span>
                  <span className="text-[10px] font-mono px-1.5 py-[1px] rounded bg-[#EFF6FF] text-[#2563EB] shrink-0">
                    TOC
                  </span>
                </button>
              );
            }

            if (entry.kind === "section_break") {
              return (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => handleJump(entry.id)}
                  title={`${entry.label}${
                    entry.badges.length > 0
                      ? ` · ${entry.badges.join(" / ")}`
                      : ""
                  }`}
                  className={`w-full my-1 px-2 py-1.5 rounded-lg text-left transition-colors duration-150 cursor-pointer ${
                    isSelected
                      ? "bg-[#EEF1F5] text-[#0F172A]"
                      : "bg-white/75 text-[#475569] hover:text-[#0F172A] hover:bg-white"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="flex items-center gap-1.5 min-w-0">
                      <SeparatorHorizontal
                        className="w-3 h-3 text-[#64748B] shrink-0"
                        strokeWidth={1.5}
                      />
                      <span className="text-[11px] font-medium truncate">
                        {entry.label}
                      </span>
                    </span>
                    <span className="text-[10px] text-[#94A3B8] shrink-0">
                      分节
                    </span>
                  </div>
                  {entry.badges.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {entry.badges.map((badge) => (
                        <span
                          key={badge}
                          className="text-[9.5px] px-1.5 py-[1px] rounded bg-[#F1F5F9] text-[#475569]"
                        >
                          {badge}
                        </span>
                      ))}
                    </div>
                  )}
                </button>
              );
            }

            return (
              <button
                key={entry.id}
                type="button"
                onClick={() => handleJump(entry.id)}
                title={`${entry.prefix}${entry.text}`}
                className={`w-full flex items-center gap-1.5 pr-2 py-1.5 rounded-lg text-left transition-colors duration-150 cursor-pointer ${
                  INDENT_CLS[entry.level]
                } ${
                  isSelected
                    ? "bg-[#EEF1F5] text-[#0F172A] font-semibold"
                    : "text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5]/70"
                }`}
              >
                {entry.prefix ? (
                  <span
                    className={`font-mono text-[11px] tabular-nums shrink-0 ${
                      isSelected ? "text-[#0F172A]" : "text-[#64748B]"
                    }`}
                  >
                    {entry.prefix.trimEnd()}
                  </span>
                ) : (
                  <span
                    className={`text-[9.5px] font-mono font-semibold px-1 py-[1px] rounded leading-none shrink-0 ${
                      LEVEL_BADGE_CLS[entry.level]
                    }`}
                  >
                    H{entry.level}
                  </span>
                )}
                <span
                  className={`text-xs truncate flex-1 ${
                    entry.level === 1 && !isSelected
                      ? "font-medium text-[#0F172A]"
                      : ""
                  }`}
                >
                  {entry.text}
                </span>
              </button>
            );
          })
        )}
      </div>

      {/* Quiet Outline Footer */}
      <div className="px-3 py-2 border-t border-[var(--border-hairline)] text-[11px] text-[#94A3B8] flex items-center justify-between gap-1.5 shrink-0">
        <span className="inline-flex items-center gap-1.5 truncate">
          <ListTree className="w-3 h-3 shrink-0" strokeWidth={1.5} />
          <span className="truncate">点击大纲节点定位区块</span>
        </span>
        <span className="font-mono text-[10.5px] tabular-nums shrink-0">
          {headingCount} 标题 · {sectionCount} 节
        </span>
      </div>
    </div>
  );
}
