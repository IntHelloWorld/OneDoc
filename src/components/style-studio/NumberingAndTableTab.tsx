import { useEffect, useState } from "react";
import { Eye, LayoutGrid, Plus, RotateCcw, X } from "lucide-react";
import { ColorPickerField } from "../common/ColorPickerField";
import { UI_INPUT_CLS, UI_SELECT_CLS } from "../common/FormControls";
import { DEFAULT_UNNUMBERED_TITLES } from "../../presets/stylePresets";
import {
  NUMBERING_PRESET_SCHEMES,
  isHeadingLevelManaged,
  parseUnnumberedTitlesText,
  resolveNumberingSchemeId,
} from "../../lib/numbering";
import type {
  HeadingNumbering,
  HeadingNumberingSchemeId,
  StyleProfile,
} from "../../types/style";
import { NumberingConfigCard } from "./NumberingConfigCard";
import {
  SAMPLE_OUTLINE_BLOCKS,
  areStringArraysEqual,
  type MigrationPromptMeta,
  type NumberingLevelMeta,
} from "./styleStudioHelpers";

export interface NumberingAndTableTabProps {
  draft: StyleProfile;
  draftResetSeq: number;
  templateColors: string[];
  sampleOutlineNumbers: Map<string, string>;
  migrationPromptMeta: MigrationPromptMeta | null;
  headingMigrationChoice: "apply" | "skip" | null;
  onHeadingMigrationChoiceChange: (choice: "apply" | "skip") => void;
  onChangeDraft: (next: StyleProfile) => void;
  onUpdateNumbering: (
    updater: (prev: HeadingNumbering) => HeadingNumbering
  ) => void;
  onToggleNumberingEnabled: (enabled: boolean) => void;
  onSelectNumberingScheme: (schemeId: HeadingNumberingSchemeId) => void;
  onToggleLevelParticipate: (
    meta: NumberingLevelMeta,
    participate: boolean
  ) => void;
  onAddUnnumberedTitles: (rawText: string) => void;
  onRemoveUnnumberedTitle: (idx: number) => void;
  onResetUnnumberedTitles: () => void;
}

export function NumberingAndTableTab({
  draft,
  draftResetSeq,
  templateColors,
  sampleOutlineNumbers,
  migrationPromptMeta,
  headingMigrationChoice,
  onHeadingMigrationChoiceChange,
  onChangeDraft,
  onUpdateNumbering,
  onToggleNumberingEnabled,
  onSelectNumberingScheme,
  onToggleLevelParticipate,
  onAddUnnumberedTitles,
  onRemoveUnnumberedTitle,
  onResetUnnumberedTitles,
}: NumberingAndTableTabProps) {
  const [unnumberedInput, setUnnumberedInput] = useState("");
  const [unnumberedBatchMode, setUnnumberedBatchMode] = useState(false);
  const [unnumberedBatchText, setUnnumberedBatchText] = useState("");

  useEffect(() => {
    setUnnumberedBatchMode(false);
    setUnnumberedInput("");
  }, [draftResetSeq]);

  const activeSchemeId = resolveNumberingSchemeId(draft.numbering);
  const activeUnnumberedTitles =
    draft.numbering.unnumberedTitles ?? DEFAULT_UNNUMBERED_TITLES;
  const isDefaultUnnumberedList = areStringArraysEqual(
    activeUnnumberedTitles,
    DEFAULT_UNNUMBERED_TITLES
  );

  const handleAdd = (rawText: string) => {
    if (parseUnnumberedTitlesText(rawText).length === 0) return;
    onAddUnnumberedTitles(rawText);
    setUnnumberedInput("");
  };

  const handleReset = () => {
    onResetUnnumberedTitles();
    if (unnumberedBatchMode) {
      setUnnumberedBatchText(DEFAULT_UNNUMBERED_TITLES.join("\n"));
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left: Numbering Scheme, Level Controls & Unnumbered Titles */}
        <div className="lg:col-span-7 space-y-4">
          <NumberingConfigCard
            numbering={draft.numbering}
            migrationPromptMeta={migrationPromptMeta}
            headingMigrationChoice={headingMigrationChoice}
            onHeadingMigrationChoiceChange={onHeadingMigrationChoiceChange}
            onToggleEnabled={onToggleNumberingEnabled}
            onSelectScheme={onSelectNumberingScheme}
            onToggleLevelParticipate={onToggleLevelParticipate}
            onUpdateNumbering={onUpdateNumbering}
          />

          {/* Unnumbered H1 Titles Allowlist */}
          <div className="p-4 rounded-xl border border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <div className="text-xs font-semibold text-[#0F172A]">
                  自动不编号标题名单
                </div>
                <div className="text-[11px] text-[#64748B] mt-0.5">
                  匹配的一级标题及其下级子标题自动跳过编号（如摘要、参考文献）
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    if (!unnumberedBatchMode) {
                      setUnnumberedBatchText(activeUnnumberedTitles.join("\n"));
                    }
                    setUnnumberedBatchMode((prev) => !prev);
                  }}
                  className="px-2 py-1 rounded-lg text-[11px] font-medium bg-white hover:bg-[#EEF1F5] text-[#475569] hover:text-[#0F172A] border border-[rgba(15,23,42,0.08)] transition-colors duration-150 cursor-pointer"
                >
                  {unnumberedBatchMode ? "标签模式" : "逗号/换行编辑"}
                </button>
                <button
                  type="button"
                  disabled={isDefaultUnnumberedList}
                  onClick={handleReset}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-white hover:bg-[#EEF1F5] text-[#475569] hover:text-[#0F172A] border border-[rgba(15,23,42,0.08)] disabled:opacity-45 disabled:pointer-events-none transition-colors duration-150 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                  <span>恢复默认</span>
                </button>
              </div>
            </div>

            {unnumberedBatchMode ? (
              <div className="space-y-1.5">
                <textarea
                  rows={3}
                  value={unnumberedBatchText}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setUnnumberedBatchText(raw);
                    onUpdateNumbering((prev) => ({
                      ...prev,
                      unnumberedTitles: parseUnnumberedTitlesText(raw),
                    }));
                  }}
                  placeholder="每行或用逗号分隔一个标题名称，如：摘要、目录、参考文献"
                  className={`${UI_INPUT_CLS} font-mono leading-relaxed`}
                />
                <p className="text-[11px] text-[#64748B]">
                  支持使用中文/英文逗号、分号或换行分隔，当前共{" "}
                  {activeUnnumberedTitles.length} 项。
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="flex flex-wrap gap-1.5">
                  {activeUnnumberedTitles.length > 0 ? (
                    activeUnnumberedTitles.map((title, idx) => (
                      <span
                        key={`${title}-${idx}`}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white border border-[rgba(15,23,42,0.08)] text-[11.5px] text-[#0F172A]"
                      >
                        <span>{title}</span>
                        <button
                          type="button"
                          title={`移除「${title}」`}
                          onClick={() => onRemoveUnnumberedTitle(idx)}
                          className="text-[#94A3B8] hover:text-[#C2253A] transition-colors cursor-pointer"
                        >
                          <X className="w-3 h-3" strokeWidth={1.5} />
                        </button>
                      </span>
                    ))
                  ) : (
                    <span className="text-[11px] text-[#94A3B8]">
                      名单为空（所有一级标题均参与自动编号）
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={unnumberedInput}
                    onChange={(e) => setUnnumberedInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAdd(unnumberedInput);
                      }
                    }}
                    onPaste={(e) => {
                      const pasted = e.clipboardData.getData("text");
                      if (/[,，;；\r\n]/.test(pasted)) {
                        e.preventDefault();
                        handleAdd(`${unnumberedInput},${pasted}`);
                      }
                    }}
                    placeholder="输入标题（支持逗号分隔多条），回车添加"
                    className={UI_INPUT_CLS}
                  />
                  <button
                    type="button"
                    disabled={!unnumberedInput.trim()}
                    onClick={() => handleAdd(unnumberedInput)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white hover:bg-[#EEF1F5] text-[#0F172A] border border-[rgba(15,23,42,0.10)] disabled:opacity-45 disabled:pointer-events-none transition-colors duration-150 cursor-pointer shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>添加</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right: Live Hierarchical Outline Preview */}
        <div className="lg:col-span-5 rounded-xl border border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#0F172A]">
              <Eye className="w-3.5 h-3.5 text-[#2563EB]" strokeWidth={1.5} />
              <span>实时层级大纲预览</span>
            </div>
            <span
              className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium border ${
                draft.numbering.enabled
                  ? "bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]"
                  : "bg-[#EEF1F5] text-[#64748B] border-[rgba(15,23,42,0.08)]"
              }`}
            >
              {draft.numbering.enabled
                ? NUMBERING_PRESET_SCHEMES.find((s) => s.id === activeSchemeId)
                    ?.label ?? "已启用"
                : "未启用编号"}
            </span>
          </div>

          <p className="text-[11px] text-[#64748B] leading-relaxed">
            基于示例 H1→H2→H3→H4 与排除标题实时调用{" "}
            <code className="font-mono text-[10.5px] text-[#475569]">
              computeHeadingNumbers
            </code>{" "}
            渲染结果。
          </p>

          <div className="p-3 rounded-xl bg-white border border-[rgba(15,23,42,0.06)] space-y-1">
            {SAMPLE_OUTLINE_BLOCKS.map((b) => {
              if (b.type !== "heading") return null;
              const prefix = sampleOutlineNumbers.get(b.id) ?? "";
              const managed = isHeadingLevelManaged(b.level, draft.numbering);
              const isExcluded =
                draft.numbering.enabled && b.level === 1 && managed && !prefix;
              const indentClass =
                b.level === 1
                  ? "pl-2"
                  : b.level === 2
                  ? "pl-4"
                  : b.level === 3
                  ? "pl-7"
                  : "pl-10";
              return (
                <div
                  key={b.id}
                  className={`flex items-center justify-between gap-2 py-1 pr-2 rounded-lg ${indentClass} ${
                    b.level === 1
                      ? "bg-[#EEF1F5]/75 font-medium text-[#0F172A]"
                      : "text-[#475569]"
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[10px] font-mono px-1 py-px rounded bg-[#EEF1F5] text-[#64748B] shrink-0">
                      H{b.level}
                    </span>
                    <span className="text-xs truncate">
                      {prefix && (
                        <span className="text-[#2563EB] font-semibold whitespace-pre">
                          {prefix}
                        </span>
                      )}
                      <span>{b.text}</span>
                    </span>
                  </div>
                  {isExcluded && (
                    <span className="px-1.5 py-px rounded-full text-[10px] bg-[#EEF1F5] text-[#64748B] shrink-0">
                      免编号
                    </span>
                  )}
                  {draft.numbering.enabled && !managed && (
                    <span className="px-1.5 py-px rounded-full text-[10px] bg-[#EEF1F5] text-[#94A3B8] shrink-0">
                      未参与
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Table Style Card */}
      <div className="p-4 rounded-xl border border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] space-y-3.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-[#0F172A]">
          <LayoutGrid className="w-3.5 h-3.5 text-[#2563EB]" strokeWidth={1.5} />
          <span>表格排版样式</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-[#475569] mb-1">
              表格边框风格
            </label>
            <select
              value={draft.table.style}
              onChange={(e) =>
                onChangeDraft({
                  ...draft,
                  table: { ...draft.table, style: e.target.value },
                })
              }
              style={{ paddingRight: "2rem" }}
              className={UI_SELECT_CLS}
            >
              <option value="three_line">标准学术三线表</option>
              <option value="zebra">现代商务斑马纹</option>
              <option value="grid">全边框标准网格</option>
            </select>
          </div>
          <div>
            <ColorPickerField
              label="表头底色 (斑马纹 / 网格)"
              value={draft.table.headerBg}
              templateColors={templateColors}
              allowTransparent
              onChange={(c) =>
                onChangeDraft({
                  ...draft,
                  table: { ...draft.table, headerBg: c },
                })
              }
            />
          </div>
          <div className="flex items-end pb-1">
            <label className="flex items-center gap-2 text-xs text-[#475569] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={draft.table.repeatHeader}
                onChange={(e) =>
                  onChangeDraft({
                    ...draft,
                    table: {
                      ...draft.table,
                      repeatHeader: e.target.checked,
                    },
                  })
                }
                className="rounded accent-[#2563EB] cursor-pointer"
              />
              <span>跨页自动重复表头</span>
            </label>
          </div>
        </div>
      </div>
    </div>
  );
}
