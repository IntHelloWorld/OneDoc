import { useRef, useState } from "react";
import { BookOpen, Heading, Layers, LayoutTemplate } from "lucide-react";
import type { DocBlock } from "../../types/document";
import type { HeadingNumbering, StyleProfile } from "../../types/style";
import type { StudioDirectContent, StudioDirectOperation } from "../../types/studioPageMap";
import {
  applySolidifiedHeadingNumbers, applyStrippedHeadingPrefixes, detectManualHeadingPrefixes,
  planSolidifyHeadingNumbers, resolveNumberingSchemeId, sanitizeNumberingPatternsOnCommit,
} from "../../lib/numbering";
import { validateStyleProfile } from "../../lib/style";
import { UI_BTN_COBALT_CLS, UI_BTN_SECONDARY_CLS } from "../common/FormControls";
import { ModalDialog } from "../common/ModalDialog";
import { DirectContents, contentsRows } from "./DirectContents";
import { DirectStructure, stageMarker, type LayoutDraft, type StageMarker } from "./DirectStructure";
import { NumberingConfigCard } from "./NumberingConfigCard";
import { PageAndHeaderTab } from "./PageAndHeaderTab";
import { useStudioConfirmationFocus } from "./StudioUnsavedExitDialog";
import { buildToggleLevelParticipate } from "./studioDraftInit";
import {
  buildMigrationPromptMeta, buildSelectNumberingScheme, buildToggleNumberingEnabled, type LevelPatternKey,
} from "./styleStudioHelpers";

interface Props {
  content: StudioDirectContent;
  profile: StyleProfile;
  library?: { blocks: DocBlock[]; profile: StyleProfile };
  onApply(profile: StyleProfile, operations: StudioDirectOperation[]): void;
  onCancel(): void;
}

const tabs = [
  ["整份模板", LayoutTemplate], ["分节与分页", Layers], ["标题编号", Heading], ["目录", BookOpen],
] as const;

function numberingPlan(
  blocks: DocBlock[], current: HeadingNumbering, target: HeadingNumbering,
  include: boolean, choice: "apply" | "skip" | null, nativeLevels?: number[],
) {
  const operations: StudioDirectOperation[] = [];
  const selected: DocBlock[] = blocks.map(block => {
    if (target.enabled && include && block.type === "heading" && block.numbered === false) {
      const { numbered: _wasLiteral, ...automatic } = block;
      return automatic;
    }
    return block;
  });
  const solidify = planSolidifyHeadingNumbers(blocks, current);
  // Native lists keep their Word counters when OneDoc numbering is disabled.
  // Never solidify a second prefix into the underlying text of such a level.
  if (nativeLevels) {
    for (const block of blocks) {
      if (block.type === "heading" && nativeLevels.includes(block.level)) solidify.displayMap.delete(block.id);
    }
    solidify.samples = solidify.samples.filter(row => solidify.displayMap.has(row.id));
    solidify.count = [...solidify.displayMap.values()].filter(row => row.prefix).length;
  }
  const strip = detectManualHeadingPrefixes(selected, target);
  const direction = !target.enabled && current.enabled ? "disable" :
    target.enabled && (include || !current.enabled) ? "enable" : null;
  const prompt = buildMigrationPromptMeta(direction, solidify, strip);
  if (prompt) prompt.inlineDesc = prompt.inlineDesc.replace("当前 .od 文档", "当前模板");
  let projected = selected;
  if (prompt && choice === "apply") {
    projected = direction === "disable" ? applySolidifiedHeadingNumbers(blocks, solidify.displayMap).blocks
      : applyStrippedHeadingPrefixes(selected, strip.hitsById).blocks;
  }
  const result = projected.map((next, index) => {
    const old = blocks[index];
    if (next.type !== "heading" || old.type !== "heading") return next;
    if (choice === "skip" && direction === "enable" && strip.hitsById.has(next.id)) {
      if (old.numbered !== false) operations.push({ type: "numberHeading", index, id: old.id, enabled: false });
      return { ...old, numbered: false };
    }
    if (old.text !== next.text || old.numPrefix !== next.numPrefix) {
      const title = direction === "disable" ? solidify.displayMap.get(old.id)!.text : strip.hitsById.get(old.id)!.cleanText;
      operations.push({ type: "numberHeading", index, id: old.id, enabled: true, migration: {
        before: old.text.slice(0, old.text.length - title.length),
        after: next.text.slice(0, next.text.length - title.length),
      } });
    } else if (old.numbered !== next.numbered) {
      operations.push({ type: "numberHeading", index, id: old.id, enabled: true });
    }
    return next;
  });
  return { prompt, operations, blocks: result };
}

function sectionIssue(blocks: DocBlock[], profile: StyleProfile) {
  const page = profile.page;
  for (const [i, block] of blocks.entries()) {
    if (block.type === "toc" && block.title !== undefined && !block.title.trim()) return "请输入目录标题或留空。";
    if (block.type !== "section_break") continue;
    if (!i && block.breakType) return "请先移除分节符，或在分节符前保留内容。";
    const start = block.pageNumberStart;
    if (start !== undefined && (!Number.isInteger(start) || start < 1 || start > 32767)) {
      return "起始页码须为 1 至 32767 的整数。";
    }
    if (i + 1 === blocks.length || blocks[i + 1].type === "section_break") return "每节至少需要一段内容。";
    if (!block.orientation) continue;
    const short = Math.min(page.widthMm, page.heightMm);
    const long = Math.max(page.widthMm, page.heightMm);
    const [widthMm, heightMm] = block.orientation === "landscape" ? [long, short] : [short, long];
    const problem = validateStyleProfile({ ...profile, page: { ...page, widthMm, heightMm } });
    if (problem) return "请检查分节纸张方向和页边距。" + problem;
  }
}

export function DirectPageSettings({ content, profile, library, onApply, onCancel }: Props) {
  const settings = content.settings!;
  const [tab, setTab] = useState(0);
  const [draft, setDraft] = useState(() => ({ ...profile, page: settings.page, headerFooter: settings.headerFooter }));
  const [layout, setLayout] = useState<LayoutDraft>(() => ({ blocks: content.blocks, operations: [] }));
  const [include, setInclude] = useState(false);
  const [choice, setChoice] = useState<"apply" | "skip" | null>(null);
  const [error, setError] = useState("");
  const cancel = useStudioConfirmationFocus(true);
  const lastScheme = useRef(resolveNumberingSchemeId(profile.numbering));
  const patterns = useRef<Partial<Record<LevelPatternKey, string>>>({});
  const stage: StageMarker = (id, insert, next) => {
    setError("");
    setLayout(previous => stageMarker(previous, id, insert, next));
  };
  const updateNumbering = (numbering: HeadingNumbering) => {
    setError("");
    setChoice(null);
    const scheme = resolveNumberingSchemeId(numbering);
    if (scheme !== "none") lastScheme.current = scheme;
    setDraft({ ...draft, numbering });
  };
  const toggle = (enabled: boolean) => {
    const { next, nextLastActiveScheme } = buildToggleNumberingEnabled(draft.numbering, enabled, lastScheme.current);
    lastScheme.current = nextLastActiveScheme;
    updateNumbering(next);
  };
  const numbering = draft.numbering === profile.numbering ? draft.numbering : sanitizeNumberingPatternsOnCommit(draft.numbering);
  const next = { ...draft, numbering };
  const plan = numberingPlan(layout.blocks, profile.numbering, numbering, include, choice, settings.nativeLevels);
  const review = settings.nativeLevels && plan.operations.length
    ? { ...content, settings: { ...settings, nativePrefixes: {} } } : content;
  const rows = contentsRows(plan.blocks, numbering, 4, review.settings);
  const operations: StudioDirectOperation[] = [...layout.operations, ...plan.operations];
  if (JSON.stringify([settings.page, settings.headerFooter]) !== JSON.stringify([draft.page, draft.headerFooter])) {
    operations.push({ type: "setPage", page: draft.page, headerFooter: draft.headerFooter });
  }
  const changed = !!operations.length || JSON.stringify(numbering) !== JSON.stringify(profile.numbering);
  const locked = new Set(content.form?.occurrences.map(item => item.blockId));
  const issue = validateStyleProfile(next) ?? sectionIssue(layout.blocks, next)
    ?? (plan.operations.some(op => "id" in op && locked.has(op.id)) ? "标题含有填写项，请先解除绑定再修改编号。" : undefined)
    ?? (plan.prompt && !choice ? "请在「标题编号」中确认编号文字的处理方式。" : undefined);

  return <ModalDialog open onClose={onCancel} layer="stacked" size="lg" ariaLabel="页面与目录"
    panelClassName="flex h-[min(80vh,760px)] flex-col" closeOnBackdropClick={false}>
    <div className="border-b border-slate-200 px-5 pt-4">
      <h2 className="text-base font-semibold text-slate-900">页面与目录</h2>
      <div className="mt-3 flex gap-2 overflow-x-auto">
        {tabs.map(([label, Icon], index) => <button key={label} type="button" aria-pressed={index === tab}
          className="flex shrink-0 items-center gap-1.5 border-b-2 border-transparent px-2 py-2.5 text-xs font-medium text-slate-600 hover:text-blue-700 aria-pressed:border-blue-600 aria-pressed:text-blue-700"
          onClick={() => setTab(index)}><Icon size={15} aria-hidden />{label}</button>)}
      </div>
    </div>
    <div key={tab} className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-slate-800">
      {tab === 0 && <>
        <p className="mb-3 text-xs leading-5 text-slate-600">纸张和页边距适用于整份模板。各节明确设置的方向、页眉和页脚优先。原稿中独立的偶数页页脚会保留。</p>
        <PageAndHeaderTab draft={draft} onChangeDraft={setDraft} headerFooterLock={settings.headerFooterLock} />
      </>}
      {tab === 1 && <DirectStructure content={content} blocks={layout.blocks} stage={stage} />}
      {tab === 2 && <div className="space-y-4 text-xs">
        {settings.nativeLevels && <p className="rounded-lg bg-blue-50 p-3 leading-5 text-blue-800">
          第 {settings.nativeLevels.join("、")} 级标题由 Word 列表编号。下方方案仅用于 OneDoc 编号，Word 编号以应用后重新排版的目录为准。
        </p>}
        <NumberingConfigCard numbering={draft.numbering} migrationPromptMeta={plan.prompt}
          headingMigrationChoice={choice} onHeadingMigrationChoiceChange={setChoice}
          onToggleEnabled={toggle} onSelectScheme={scheme => scheme === "none" ? toggle(false)
            : updateNumbering(buildSelectNumberingScheme(draft.numbering, scheme))}
          onToggleLevelParticipate={(level, enabled) => updateNumbering(
            buildToggleLevelParticipate(draft.numbering, level, enabled, patterns.current))}
          onUpdateNumbering={fn => updateNumbering(fn(draft.numbering))} />
        {draft.numbering.enabled && layout.blocks.some(b => b.type === "heading" && b.numbered === false) &&
          <label className="flex items-center gap-2 rounded-lg border border-slate-200 p-3 text-xs">
            <input type="checkbox" aria-label="编号现有标题" checked={include} onChange={e => {
              setInclude(e.target.checked);
              setChoice(null);
            }} />
            编号现有标题<span className="text-slate-500">将保留原文的标题纳入自动编号规则</span>
          </label>}
        <h3 className="font-semibold">模板标题预览</h3>
        {!rows.length && <p className="text-slate-600">当前模板中还没有标题。</p>}
        {rows.map(row => <p key={row.id} style={{ paddingLeft: (row.level - 1) * 14 }} className="whitespace-pre-wrap break-words">
          <span className="text-blue-700">{row.prefix}</span>{row.text}
        </p>)}
      </div>}
      {tab === 3 && <DirectContents content={review} blocks={plan.blocks} numbering={numbering}
        library={library} stage={stage} layoutChanged={changed} />}
    </div>
    <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">
      {issue || error ? <p role="alert" className="mr-auto text-xs text-amber-800">{issue ?? error}</p>
        : <p className="mr-auto text-xs text-slate-500">应用后更新 Word 排版，可一次撤销。</p>}
      <button type="button" ref={cancel} className={UI_BTN_SECONDARY_CLS} onClick={onCancel}>取消</button>
      <button type="button" className={UI_BTN_COBALT_CLS} data-testid="studio-page-apply"
        disabled={!changed || !!issue} onClick={() => {
          try { onApply(next, operations); } catch (cause) { setError(String(cause)); }
        }}>应用设置</button>
    </div>
  </ModalDialog>;
}
