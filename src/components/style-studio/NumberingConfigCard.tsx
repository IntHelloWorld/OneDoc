import { useRef } from "react";
import { AlertTriangle, Check, Hash, Info } from "lucide-react";
import { UI_INPUT_CLS } from "../common/FormControls";
import {
  NUMBERING_PRESET_SCHEMES,
  endsWithBareNumberToken,
  formatHeadingNumberByPattern,
  resolveNumberingSchemeId,
  resolveNumberingSuffix,
  sanitizeBareNumberPattern,
} from "../../lib/numbering";
import type {
  HeadingNumbering,
  HeadingNumberingSchemeId,
} from "../../types/style";
import {
  NUMBERING_LEVEL_META,
  type LevelPatternKey,
  type MigrationPromptMeta,
  type NumberingLevelMeta,
} from "./styleStudioHelpers";

export interface NumberingConfigCardProps {
  numbering: HeadingNumbering;
  migrationPromptMeta: MigrationPromptMeta | null;
  headingMigrationChoice: "apply" | "skip" | null;
  onHeadingMigrationChoiceChange: (choice: "apply" | "skip") => void;
  onToggleEnabled: (enabled: boolean) => void;
  onSelectScheme: (schemeId: HeadingNumberingSchemeId) => void;
  onToggleLevelParticipate: (
    meta: NumberingLevelMeta,
    participate: boolean
  ) => void;
  onUpdateNumbering: (
    updater: (prev: HeadingNumbering) => HeadingNumbering
  ) => void;
}

export function NumberingConfigCard({
  numbering,
  migrationPromptMeta,
  headingMigrationChoice,
  onHeadingMigrationChoiceChange,
  onToggleEnabled,
  onSelectScheme,
  onToggleLevelParticipate,
  onUpdateNumbering,
}: NumberingConfigCardProps) {
  const patternInputRefs = useRef<
    Partial<Record<LevelPatternKey, HTMLInputElement | null>>
  >({});

  const activeSchemeId = resolveNumberingSchemeId(numbering);
  const activeSuffix = resolveNumberingSuffix(numbering);

  const handleInsertLevelToken = (key: LevelPatternKey, token: string) => {
    const inputEl = patternInputRefs.current[key];
    const current = numbering[key];
    let nextVal = `${current}${token}`;
    let caretPos = nextVal.length;

    if (
      inputEl &&
      typeof inputEl.selectionStart === "number" &&
      typeof inputEl.selectionEnd === "number"
    ) {
      const start = inputEl.selectionStart;
      const end = inputEl.selectionEnd;
      nextVal = current.slice(0, start) + token + current.slice(end);
      caretPos = start + token.length;
    }

    onUpdateNumbering((prev) => ({
      ...prev,
      enabled: true,
      schemeId: "custom",
      [key]: nextVal,
    }));

    if (inputEl) {
      requestAnimationFrame(() => {
        inputEl.focus();
        inputEl.setSelectionRange(caretPos, caretPos);
      });
    }
  };

  return (
    <div className="p-4 rounded-xl border border-zinc-200/75 bg-[#FAFAFB] space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900">
          <Hash className="w-3.5 h-3.5 text-indigo-600" />
          <span>多级标题自动编号</span>
        </div>
        <label className="flex items-center gap-2 text-xs font-medium text-zinc-700 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={numbering.enabled}
            onChange={(e) => onToggleEnabled(e.target.checked)}
            className="rounded accent-zinc-900 cursor-pointer"
          />
          <span>启用自动编号</span>
        </label>
      </div>

      <div className="flex items-start gap-2 p-2.5 rounded-lg bg-indigo-50/70 border border-indigo-200/70 text-[11.5px] text-indigo-900 leading-relaxed">
        <Info className="w-3.5 h-3.5 text-indigo-600 shrink-0 mt-0.5" />
        <span>
          启用后由样式工作室统一自动计算标题编号，文档源码与 AI 均无需维护编号；关闭编号（或单级关闭参与）时对应标题保留字面文本。
        </span>
      </div>

      {/* Switch Transition Guidance Banner (.od documents) */}
      {migrationPromptMeta && (
        <div className="p-3 rounded-xl bg-amber-50/85 border border-amber-200/80 space-y-2.5">
          <div className="flex items-start gap-2 text-xs text-amber-950">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div className="space-y-1 min-w-0">
              <div className="font-semibold">{migrationPromptMeta.title}</div>
              <p className="text-[11px] text-amber-800 leading-relaxed">
                {migrationPromptMeta.inlineDesc}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 pl-6">
            <button
              type="button"
              onClick={() => onHeadingMigrationChoiceChange("apply")}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                headingMigrationChoice === "apply"
                  ? "bg-amber-600 text-white border-amber-600"
                  : "bg-white text-amber-900 border-amber-300 hover:bg-amber-100/70"
              }`}
            >
              {migrationPromptMeta.applyInlineLabel}
            </button>
            <button
              type="button"
              onClick={() => onHeadingMigrationChoiceChange("skip")}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                headingMigrationChoice === "skip"
                  ? "bg-zinc-800 text-white border-zinc-800"
                  : "bg-white text-zinc-700 border-zinc-300 hover:bg-zinc-100"
              }`}
            >
              {migrationPromptMeta.skipInlineLabel}
            </button>
          </div>
        </div>
      )}

      {/* One-Click Preset Scheme Selector */}
      <div className="space-y-1.5">
        <label className="block text-[11px] font-medium text-zinc-500">
          一键方案预设
        </label>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {NUMBERING_PRESET_SCHEMES.map((scheme) => {
            const selected = activeSchemeId === scheme.id;
            return (
              <button
                key={scheme.id}
                type="button"
                onClick={() => onSelectScheme(scheme.id)}
                className={`text-left px-2.5 py-2 rounded-lg border transition-all cursor-pointer ${
                  selected
                    ? "bg-white border-indigo-400 ring-2 ring-indigo-500/15 shadow-2xs"
                    : "bg-white/75 border-zinc-200/80 hover:bg-white hover:border-zinc-300"
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span
                    className={`text-xs font-semibold ${
                      selected ? "text-indigo-700" : "text-zinc-800"
                    }`}
                  >
                    {scheme.label}
                  </span>
                  {selected && (
                    <Check className="w-3 h-3 text-indigo-600 shrink-0" />
                  )}
                </div>
                <div className="text-[10.5px] text-zinc-400 truncate mt-0.5 font-mono">
                  {scheme.preview}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Suffix Spacing Selector */}
      <div className="flex items-center justify-between gap-3 pt-1 border-t border-zinc-200/70 flex-wrap">
        <div>
          <div className="text-[11px] font-medium text-zinc-600">
            编号与标题间隔
          </div>
          <div className="text-[10.5px] text-zinc-400">
            控制自动编号后缀与标题文字之间是否保留空格
          </div>
        </div>
        <div className="inline-flex rounded-lg border border-zinc-200/90 bg-white p-0.5">
          {(
            [
              { id: "none", label: "无间隔" },
              { id: "space", label: "空格" },
            ] as const
          ).map((opt) => {
            const active = activeSuffix === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={!numbering.enabled}
                onClick={() =>
                  onUpdateNumbering((prev) => ({
                    ...prev,
                    schemeId: "custom",
                    suffix: opt.id,
                  }))
                }
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  active
                    ? "bg-zinc-900 text-white"
                    : "text-zinc-600 hover:text-zinc-900"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Per-Level H1-H4 Controls */}
      <div className="space-y-2.5 pt-1 border-t border-zinc-200/70">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="text-[11px] font-medium text-zinc-600">
            H1–H4 分级格式配置
          </span>
          <span className="text-[10.5px] text-zinc-400">
            点击下方令牌按钮可插入当前级或父级编号
          </span>
        </div>

        <div className="space-y-2.5">
          {NUMBERING_LEVEL_META.map((meta) => {
            const patternVal = numbering[meta.key];
            const participates = patternVal.trim().length > 0;
            const levelActive = numbering.enabled && participates;
            const sample = levelActive
              ? formatHeadingNumberByPattern(meta.level, [1, 1, 1, 1], numbering)
              : "";
            return (
              <div
                key={meta.key}
                className={`p-2.5 rounded-lg border transition-colors space-y-2 ${
                  levelActive
                    ? "bg-white border-zinc-200/90"
                    : "bg-zinc-100/60 border-zinc-200/60 opacity-80"
                }`}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <label className="flex items-center gap-2 text-xs font-medium text-zinc-800 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      disabled={!numbering.enabled}
                      checked={participates}
                      onChange={(e) =>
                        onToggleLevelParticipate(meta, e.target.checked)
                      }
                      className="rounded accent-zinc-900 cursor-pointer disabled:cursor-not-allowed"
                    />
                    <span>{meta.label}</span>
                    <span className="text-[10.5px] font-normal text-zinc-400">
                      本级参与编号
                    </span>
                  </label>
                  <span className="text-[10.5px] font-mono text-zinc-500">
                    {!numbering.enabled
                      ? "已关闭自动编号"
                      : levelActive
                      ? `示例：${sample}标题`
                      : "本级不编号"}
                  </span>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <input
                      ref={(el) => {
                        patternInputRefs.current[meta.key] = el;
                      }}
                      type="text"
                      disabled={!levelActive}
                      value={patternVal}
                      placeholder={
                        numbering.enabled
                          ? "留空表示该级不编号"
                          : "启用自动编号后可编辑"
                      }
                      onChange={(e) =>
                        onUpdateNumbering((prev) => ({
                          ...prev,
                          schemeId: "custom",
                          [meta.key]: e.target.value,
                        }))
                      }
                      onBlur={() => {
                        const { value: nextVal, padded } =
                          sanitizeBareNumberPattern(numbering[meta.key]);
                        if (padded) {
                          const isSingleBare = /^\{(?:n|zh)[1-4]\}\s$/.test(
                            nextVal
                          );
                          onUpdateNumbering((prev) => ({
                            ...prev,
                            schemeId: "custom",
                            [meta.key]: nextVal,
                            ...(isSingleBare && prev.suffix === "none"
                              ? { suffix: "space" as const }
                              : {}),
                          }));
                        }
                      }}
                      className={`${UI_INPUT_CLS} font-mono disabled:bg-zinc-100/80 disabled:text-zinc-400 disabled:cursor-not-allowed ${
                        levelActive && endsWithBareNumberToken(patternVal)
                          ? "border-amber-400 focus:border-amber-500 focus:ring-amber-500/15"
                          : ""
                      }`}
                    />
                  </div>
                  {levelActive && endsWithBareNumberToken(patternVal) && (
                    <p className="text-[10.5px] text-amber-700 flex items-center gap-1">
                      <AlertTriangle className="w-3 h-3 shrink-0 text-amber-600" />
                      <span>
                        格式以裸编号令牌结尾且无分隔符/空格，失焦或应用时将自动补一个空格以防误判正文数字
                      </span>
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-1 flex-wrap">
                  <span className="text-[10px] text-zinc-400 mr-0.5">
                    快捷插入：
                  </span>
                  {meta.tokens.map((tok) => (
                    <button
                      key={tok}
                      type="button"
                      disabled={!levelActive}
                      onClick={() => handleInsertLevelToken(meta.key, tok)}
                      className="px-1.5 py-0.5 rounded bg-zinc-100 hover:bg-indigo-50 hover:text-indigo-700 border border-zinc-200/80 text-[10.5px] font-mono text-zinc-700 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      {tok}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
