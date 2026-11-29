import { useMemo } from "react";
import {
  BookOpen,
  Heading,
  ListTree,
  SeparatorHorizontal,
  Sparkles,
} from "lucide-react";
import { computeHeadingDisplay } from "../../lib/headingNumbering";
import {
  getHeadingDisplayPrefix,
  getHeadingDisplayText,
} from "../../lib/styleCssMapper";
import { useAppStore } from "../../store/useAppStore";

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
  1: "bg-zinc-900 text-white",
  2: "bg-zinc-200/90 text-zinc-700",
  3: "bg-zinc-100 text-zinc-600 border border-zinc-200/80",
  4: "bg-zinc-50 text-zinc-500 border border-zinc-200/70",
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
  const selectedBlockIds = useAppStore((s) => s.selectedBlockIds);
  const toggleBlockSelection = useAppStore((s) => s.toggleBlockSelection);
  const requestScrollToBlock = useAppStore((s) => s.requestScrollToBlock);
  const activeStyleId = useAppStore((s) => s.activeStyleId);
  const customStyles = useAppStore((s) => s.customStyles);
  const templateSnapshot = useAppStore((s) => s.templateSnapshot);
  const docOverrides = useAppStore((s) => s.docOverrides);
  const getActiveStyle = useAppStore((s) => s.getActiveStyle);

  const activeStyle = useMemo(
    () => {
      void activeStyleId;
      void customStyles;
      void templateSnapshot;
      void docOverrides;
      return getActiveStyle();
    },
    [getActiveStyle, activeStyleId, customStyles, templateSnapshot, docOverrides]
  );

  const headingDisplayMap = useMemo(
    () => computeHeadingDisplay(doc.blocks, activeStyle.numbering),
    [doc.blocks, activeStyle.numbering]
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
      <div className="flex-1 flex flex-col items-center justify-center px-4 text-center space-y-2.5">
        <div className="w-9 h-9 rounded-xl bg-zinc-100 border border-zinc-200/75 flex items-center justify-center text-zinc-400">
          <ListTree className="w-4 h-4" />
        </div>
        <p className="text-xs font-medium text-zinc-700">
          外部 {extLabel} 只读预览模式
        </p>
        <p className="text-[11px] text-zinc-400 leading-relaxed">
          {activeFileKind === "docx"
            ? "点击顶部的「转为 .od 文档」后即可查看完整章节大纲。"
            : "当前为外部 PDF 只读预览模式，不支持直接编辑与章节大纲跳转。"}
        </p>
      </div>
    );
  }

  const headingCount = entries.filter((e) => e.kind === "heading").length;
  const sectionCount =
    entries.filter((e) => e.kind === "section_break").length + 1;

  const handleJump = (id: string) => {
    if (!(selectedBlockIds.length === 1 && selectedBlockIds[0] === id)) {
      toggleBlockSelection(id, false);
    }
    requestScrollToBlock(id);
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-3 py-2 border-b border-zinc-200/70 flex items-center justify-between gap-2 shrink-0">
        <span className="text-[11px] font-medium text-zinc-500 truncate">
          文档结构大纲
        </span>
        <span className="text-[10.5px] text-zinc-400 tabular-nums shrink-0">
          {headingCount} 标题 · {sectionCount} 节
        </span>
      </div>

      <div className="flex-1 overflow-y-auto px-2 py-2 space-y-0.5">
        {entries.length === 0 ? (
          <div className="mx-1 my-4 p-4 rounded-xl border border-dashed border-zinc-200/90 text-center space-y-2">
            <div className="w-8 h-8 rounded-lg bg-zinc-100 flex items-center justify-center mx-auto text-zinc-400">
              <ListTree className="w-4 h-4" />
            </div>
            <p className="text-xs font-medium text-zinc-600">
              暂无章节大纲节点
            </p>
            <p className="text-[11px] text-zinc-400 leading-relaxed">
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
                  className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left transition-colors cursor-pointer border ${
                    isSelected
                      ? "bg-indigo-50/85 text-indigo-800 border-indigo-200/80"
                      : "text-zinc-900 hover:bg-zinc-200/45 border-transparent"
                  }`}
                >
                  <Heading className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  <span className="text-xs font-semibold truncate flex-1">
                    {entry.text}
                  </span>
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
                  className={`w-full flex items-center gap-2 pl-4 pr-2 py-1 rounded-lg text-left transition-colors cursor-pointer border ${
                    isSelected
                      ? "bg-indigo-50/85 text-indigo-700 border-indigo-200/80"
                      : "text-zinc-500 hover:text-zinc-800 hover:bg-zinc-200/45 border-transparent"
                  }`}
                >
                  <span className="text-[9.5px] font-medium px-1 py-[1px] rounded bg-zinc-100 text-zinc-500 border border-zinc-200/70 shrink-0">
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
                  className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left transition-colors cursor-pointer border ${
                    isSelected
                      ? "bg-indigo-50/85 text-indigo-700 border-indigo-200/80"
                      : "text-zinc-700 hover:bg-zinc-200/45 border-transparent"
                  }`}
                >
                  <span className="flex items-center gap-1.5 min-w-0">
                    <BookOpen className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                    <span className="text-[11.5px] font-medium truncate">
                      {entry.text}
                    </span>
                  </span>
                  <span className="text-[9.5px] font-mono px-1.5 py-[1px] rounded bg-indigo-50 text-indigo-600 border border-indigo-200/60 shrink-0">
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
                  className={`w-full my-1 px-2 py-1.5 rounded-lg text-left transition-colors cursor-pointer border border-dashed ${
                    isSelected
                      ? "bg-indigo-50/85 text-indigo-700 border-indigo-300"
                      : "bg-white/75 text-zinc-600 border-zinc-200/90 hover:border-zinc-300 hover:bg-white"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="flex items-center gap-1.5 min-w-0">
                      <SeparatorHorizontal className="w-3 h-3 text-zinc-400 shrink-0" />
                      <span className="text-[11px] font-medium truncate">
                        {entry.label}
                      </span>
                    </span>
                    <span className="text-[9.5px] text-zinc-400 shrink-0">
                      分节
                    </span>
                  </div>
                  {entry.badges.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {entry.badges.map((badge) => (
                        <span
                          key={badge}
                          className="text-[9.5px] px-1.5 py-[1px] rounded bg-zinc-100 text-zinc-600 border border-zinc-200/60"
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
                className={`w-full flex items-center gap-1.5 pr-2 py-1.5 rounded-lg text-left transition-colors cursor-pointer border ${
                  INDENT_CLS[entry.level]
                } ${
                  isSelected
                    ? "bg-indigo-50/85 text-indigo-700 border-indigo-200/80"
                    : "text-zinc-700 hover:text-zinc-950 hover:bg-zinc-200/45 border-transparent"
                }`}
              >
                <span
                  className={`text-[9px] font-mono font-semibold px-1 py-[1px] rounded leading-none shrink-0 ${
                    LEVEL_BADGE_CLS[entry.level]
                  }`}
                >
                  H{entry.level}
                </span>
                <span className="text-xs truncate flex-1">
                  {entry.prefix && (
                    <span className="text-zinc-400 font-medium mr-0.5">
                      {entry.prefix}
                    </span>
                  )}
                  <span className={entry.level === 1 ? "font-medium" : ""}>
                    {entry.text}
                  </span>
                </span>
              </button>
            );
          })
        )}
      </div>

      <div className="px-3 py-2 border-t border-zinc-200/75 text-[11px] text-zinc-400 flex items-center gap-1.5 shrink-0">
        <Sparkles className="w-3 h-3 shrink-0" />
        <span className="truncate">点击大纲节点定位并选中区块</span>
      </div>
    </div>
  );
}
