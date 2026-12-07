import { useEffect, useState } from "react";
import {
  ExternalLink,
  FilePlus2,
  ListPlus,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Trash2,
} from "lucide-react";
import {
  MAX_TEMPLATE_SNIPPETS,
  cloneBlocksWithFreshIds,
  extractHeadingOnlySkeleton,
  validateBlocksForTemplatePayload,
} from "../../lib/templatePayload";
import { useAppStore } from "../../store/useAppStore";
import type { DocBlock } from "../../types/document";
import type { DotxTemplateEntry, TemplateSnippet } from "../../types/style";
import {
  UI_BTN_COBALT_CLS,
  UI_BTN_GHOST_CLS,
  UI_BTN_SECONDARY_CLS,
  UI_INPUT_CLS,
  UI_SELECT_CLS,
} from "../common/FormControls";

export interface TemplateContentTabProps {
  matchedNativeTemplate: DotxTemplateEntry | null;
  onCloseStudio: () => void;
  skeletonBlocks?: DocBlock[];
  onChangeSkeletonBlocks?: (next: DocBlock[]) => void;
  snippets?: TemplateSnippet[];
  onChangeSnippets?: (next: TemplateSnippet[]) => void;
  onRequestSaveAsTemplate?: () => void;
}

function summarizeBlocksText(blocks: readonly DocBlock[]): string {
  return blocks
    .map((b) => {
      if ("text" in b && typeof b.text === "string") return b.text;
      if (b.type === "paragraph") return b.runs.map((r) => r.text).join("");
      if (b.type === "table") return `表格(${b.headers.length}列)`;
      if (b.type === "toc") return "目录";
      return b.type;
    })
    .filter(Boolean)
    .join(" / ")
    .slice(0, 64);
}

export function TemplateContentTab({
  matchedNativeTemplate,
  onCloseStudio,
  skeletonBlocks: controlledSkeletonBlocks,
  onChangeSkeletonBlocks,
  snippets: controlledSnippets,
  onChangeSnippets,
  onRequestSaveAsTemplate,
}: TemplateContentTabProps) {
  const activeDoc = useAppStore((s) => s.document);
  const selectedBlockIds = useAppStore((s) => s.selectedBlockIds);
  const activeEditCopySession = useAppStore((s) => s.activeEditCopySession);
  const startEditDotxInWord = useAppStore((s) => s.startEditDotxInWord);
  const reloadDotxEditCopySession = useAppStore(
    (s) => s.reloadDotxEditCopySession
  );
  const cancelActiveEditCopySession = useAppStore(
    (s) => s.cancelActiveEditCopySession
  );
  const updateDotxPayload = useAppStore((s) => s.updateDotxPayload);
  const createNewDocumentFile = useAppStore((s) => s.createNewDocumentFile);
  const insertTemplateSnippet = useAppStore((s) => s.insertTemplateSnippet);
  const setSaveAsTemplateModalOpen = useAppStore(
    (s) => s.setSaveAsTemplateModalOpen
  );
  const showToast = useAppStore((s) => s.showToast);

  const isControlledSkeleton =
    controlledSkeletonBlocks !== undefined &&
    onChangeSkeletonBlocks !== undefined;
  const isControlledSnippets =
    controlledSnippets !== undefined && onChangeSnippets !== undefined;

  const [localSkeletonBlocks, setLocalSkeletonBlocks] = useState<DocBlock[]>(
    () => matchedNativeTemplate?.skeleton?.blocks ?? []
  );
  const [localSnippets, setLocalSnippets] = useState<TemplateSnippet[]>(
    () => matchedNativeTemplate?.snippets ?? []
  );
  const [newHeadingLevel, setNewHeadingLevel] = useState<1 | 2 | 3 | 4>(1);
  const [newHeadingText, setNewHeadingText] = useState("");
  const [newSnippetTitle, setNewSnippetTitle] = useState("");
  const [newSnippetText, setNewSnippetText] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isControlledSkeleton) {
      setLocalSkeletonBlocks(matchedNativeTemplate?.skeleton?.blocks ?? []);
    }
    if (!isControlledSnippets) {
      setLocalSnippets(matchedNativeTemplate?.snippets ?? []);
    }
  }, [
    isControlledSkeleton,
    isControlledSnippets,
    matchedNativeTemplate?.id,
    matchedNativeTemplate?.shellHash,
    matchedNativeTemplate?.skeleton,
    matchedNativeTemplate?.snippets,
  ]);

  const skeletonBlocks = isControlledSkeleton
    ? controlledSkeletonBlocks
    : localSkeletonBlocks;
  const snippets = isControlledSnippets ? controlledSnippets : localSnippets;

  const updateSkeletonBlocks = (
    updater: DocBlock[] | ((prev: DocBlock[]) => DocBlock[])
  ) => {
    if (isControlledSkeleton) {
      const next =
        typeof updater === "function" ? updater(skeletonBlocks) : updater;
      onChangeSkeletonBlocks(next);
    } else {
      setLocalSkeletonBlocks(updater);
    }
  };

  const updateSnippets = (
    updater:
      | TemplateSnippet[]
      | ((prev: TemplateSnippet[]) => TemplateSnippet[])
  ) => {
    if (isControlledSnippets) {
      const next = typeof updater === "function" ? updater(snippets) : updater;
      onChangeSnippets(next);
    } else {
      setLocalSnippets(updater);
    }
  };

  if (!matchedNativeTemplate && !isControlledSkeleton) {
    return (
      <div className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-[#FAFBFC] p-5 text-xs text-[#475569] space-y-3">
        <div className="font-semibold text-[#0F172A]">
          当前选中的是纯样式配置，暂不支持直接保存扩展内容
        </div>
        <p className="leading-relaxed text-[#64748B]">
          只有本机模板库中的 Word 原生母版（.dotx）可以配置「新建时的初始大纲」和「常用内容」，或在 Word 中编辑「Word 原生固定区」。
        </p>
        <button
          type="button"
          onClick={() =>
            onRequestSaveAsTemplate
              ? onRequestSaveAsTemplate()
              : setSaveAsTemplateModalOpen(true)
          }
          className={`${UI_BTN_COBALT_CLS} px-3.5`}
        >
          另存为模板以启用初始大纲与常用内容
        </button>
      </div>
    );
  }

  const sessionForThisTemplate =
    matchedNativeTemplate &&
    activeEditCopySession &&
    activeEditCopySession.templateId === matchedNativeTemplate.id
      ? activeEditCopySession
      : null;

  const handleExtractOutline = () => {
    const next = extractHeadingOnlySkeleton(activeDoc.blocks, "skel");
    updateSkeletonBlocks(next);
    if (next.length === 0) {
      showToast("info", "当前文档中未检测到可提取的 1–4 级标题");
    }
  };

  const handleAddHeading = () => {
    const text = newHeadingText.trim();
    if (!text) return;
    const block: DocBlock = {
      type: "heading",
      id: `skel_h_${Date.now().toString(36)}_${skeletonBlocks.length}`,
      level: newHeadingLevel,
      text,
    };
    updateSkeletonBlocks((prev) => [...prev, block]);
    setNewHeadingText("");
  };

  const handleAddCustomSnippet = () => {
    const title = newSnippetTitle.trim();
    const text = newSnippetText.trim();
    if (!title || !text) return;
    if (snippets.length >= MAX_TEMPLATE_SNIPPETS) {
      showToast("error", `常用内容最多支持 ${MAX_TEMPLATE_SNIPPETS} 条`);
      return;
    }
    const block: DocBlock = {
      type: "paragraph",
      id: `snip_${Date.now().toString(36)}`,
      runs: [{ text }],
    };
    const next: TemplateSnippet = {
      id: `snippet-${Date.now().toString(36)}`,
      title,
      blocks: [block],
    };
    updateSnippets((prev) => [...prev, next]);
    setNewSnippetTitle("");
    setNewSnippetText("");
  };

  const handleCaptureSelectedBlocksAsSnippet = () => {
    const title = newSnippetTitle.trim() || "常用段落";
    const selected = activeDoc.blocks.filter((b) =>
      selectedBlockIds.includes(b.id)
    );
    const source = selected.length > 0 ? selected : activeDoc.blocks.slice(0, 3);
    const err = validateBlocksForTemplatePayload(source, "常用内容");
    if (err) {
      showToast("error", err);
      return;
    }
    const cloned = cloneBlocksWithFreshIds(source, "snip");
    if (cloned.length === 0) return;
    if (snippets.length >= MAX_TEMPLATE_SNIPPETS) {
      showToast("error", `常用内容最多支持 ${MAX_TEMPLATE_SNIPPETS} 条`);
      return;
    }
    updateSnippets((prev) => [
      ...prev,
      {
        id: `snippet-${Date.now().toString(36)}`,
        title,
        blocks: cloned,
      },
    ]);
    setNewSnippetTitle("");
  };

  const handleSavePayload = async () => {
    if (saving || !matchedNativeTemplate) return;
    setSaving(true);
    try {
      await updateDotxPayload({
        templateId: matchedNativeTemplate.id,
        ...(skeletonBlocks.length > 0
          ? { skeleton: { version: 1, blocks: skeletonBlocks } }
          : { clearSkeleton: true }),
        ...(snippets.length > 0
          ? { snippets }
          : { clearSnippets: true }),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleCreateFromThisTemplate = async () => {
    if (!matchedNativeTemplate) return;
    await createNewDocumentFile(`新_${matchedNativeTemplate.name}`, "od", {
      templateId: matchedNativeTemplate.id,
    });
    onCloseStudio();
  };

  return (
    <div className="space-y-4 text-xs text-[#0F172A]">
      {/* Native .dotx edit-copy & new-from-template action strip */}
      {matchedNativeTemplate ? (
        <div className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-[#FAFBFC] p-3.5 space-y-2.5">
          <div>
            <div className="font-semibold text-[#0F172A]">
              Word 原生固定区 与模板复用操作
            </div>
            <p className="text-[11px] text-[#64748B] mt-0.5 leading-relaxed">
              模板内容均存储在单个托管元数据节点中，不会改动客户已填文档或图片资产。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCreateFromThisTemplate()}
              className={`${UI_BTN_SECONDARY_CLS} px-2.5 py-1.5`}
            >
              <FilePlus2 className="w-3.5 h-3.5 text-[#2563EB]" strokeWidth={1.5} />
              <span>基于此模板新建文档</span>
            </button>
            <button
              type="button"
              onClick={() => void startEditDotxInWord(matchedNativeTemplate.id)}
              className={`${UI_BTN_SECONDARY_CLS} px-2.5 py-1.5`}
            >
              <ExternalLink className="w-3.5 h-3.5 text-[#475569]" strokeWidth={1.5} />
              <span>在 Word 中编辑固定区</span>
            </button>
            {sessionForThisTemplate && (
              <>
                <button
                  type="button"
                  onClick={() => void reloadDotxEditCopySession()}
                  className={`${UI_BTN_COBALT_CLS} px-3 py-1.5`}
                >
                  <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.6} />
                  <span>重新读取</span>
                </button>
                <button
                  type="button"
                  onClick={() => void cancelActiveEditCopySession()}
                  className={UI_BTN_GHOST_CLS}
                >
                  放弃编辑副本
                </button>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-[#BFDBFE] bg-[#EFF6FF]/60 p-3.5 text-[11px] text-[#1E40AF] leading-relaxed">
          当前草稿尚未绑定本机模板库条目，可在下方预编辑初始标题大纲与常用内容，完成后点击顶部保存按钮入库。
        </div>
      )}

      {/* Section A: New-document heading-only initial outline */}
      <div className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-white p-3.5 space-y-3">
        <div className="space-y-2">
          <div>
            <h3 className="text-xs font-semibold text-[#0F172A]">
              新建时的初始大纲（仅支持标题）
            </h3>
            <p className="text-[11px] text-[#64748B] mt-0.5 leading-relaxed">
              仅支持配置 1–4 级章节标题，用于在新建文档时生成章节大纲；正文段落与固定内容请使用下方「常用内容」。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={handleExtractOutline}
              className={`${UI_BTN_SECONDARY_CLS} px-2.5 py-1`}
            >
              提取当前章节大纲
            </button>
            {skeletonBlocks.length > 0 && (
              <button
                type="button"
                onClick={() => updateSkeletonBlocks([])}
                className={`${UI_BTN_GHOST_CLS} px-2 py-1 text-[#C2253A]`}
              >
                清空
              </button>
            )}
          </div>
        </div>

        {skeletonBlocks.length > 0 ? (
          <ul className="space-y-1.5 max-h-48 overflow-y-auto rounded-lg bg-[#FAFBFC] p-2 border border-[rgba(15,23,42,0.06)]">
            {skeletonBlocks.map((b, idx) => (
              <li
                key={b.id}
                className="flex items-center gap-1.5 text-[11px] text-[#334155]"
              >
                {b.type === "heading" ? (
                  <>
                    <select
                      aria-label={`第 ${idx + 1} 项标题级别`}
                      value={b.level}
                      onChange={(e) => {
                        const nextLevel = Number(e.target.value) as
                          | 1
                          | 2
                          | 3
                          | 4;
                        updateSkeletonBlocks((prev) =>
                          prev.map((item) =>
                            item.id === b.id && item.type === "heading"
                              ? { ...item, level: nextLevel }
                              : item
                          )
                        );
                      }}
                      style={{ paddingRight: "2rem" }}
                      className={`${UI_SELECT_CLS} w-20 shrink-0 text-[11px] py-1`}
                    >
                      <option value={1}>H1</option>
                      <option value={2}>H2</option>
                      <option value={3}>H3</option>
                      <option value={4}>H4</option>
                    </select>
                    <input
                      type="text"
                      aria-label={`第 ${idx + 1} 项标题文本`}
                      value={b.text}
                      onChange={(e) => {
                        const nextText = e.target.value;
                        updateSkeletonBlocks((prev) =>
                          prev.map((item) =>
                            item.id === b.id && item.type === "heading"
                              ? { ...item, text: nextText }
                              : item
                          )
                        );
                      }}
                      className={`${UI_INPUT_CLS} flex-1 min-w-0 py-1 text-[11px]`}
                    />
                  </>
                ) : (
                  <span className="flex-1 truncate text-[#B45309]">
                    {idx + 1}. {summarizeBlocksText([b]) || b.type}（非标题，保存前请移除）
                  </span>
                )}
                <button
                  type="button"
                  onClick={() =>
                    updateSkeletonBlocks((prev) =>
                      prev.filter((x) => x.id !== b.id)
                    )
                  }
                  aria-label="移除该初始区块"
                  className="p-1 text-[#94A3B8] hover:text-[#C2253A] cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <div className="rounded-lg bg-[#FAFBFC] border border-dashed border-[rgba(15,23,42,0.10)] px-3 py-3 text-[11px] text-[#94A3B8]">
            暂未设置新建时的初始大纲，新建文档将使用默认空白标题与段落。
          </div>
        )}

        <div className="flex items-center gap-1.5 pt-1 border-t border-[rgba(15,23,42,0.06)]">
          <select
            aria-label="新增初始标题级别"
            value={newHeadingLevel}
            onChange={(e) =>
              setNewHeadingLevel(Number(e.target.value) as 1 | 2 | 3 | 4)
            }
            style={{ paddingRight: "2rem" }}
            className={`${UI_SELECT_CLS} w-20 shrink-0 text-[11px]`}
          >
            <option value={1}>H1</option>
            <option value={2}>H2</option>
            <option value={3}>H3</option>
            <option value={4}>H4</option>
          </select>
          <input
            type="text"
            value={newHeadingText}
            onChange={(e) => setNewHeadingText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleAddHeading();
              }
            }}
            placeholder="输入章节标题，如：一、项目背景"
            className={`${UI_INPUT_CLS} flex-1 min-w-0`}
          />
          <button
            type="button"
            disabled={!newHeadingText.trim()}
            onClick={handleAddHeading}
            className={`${UI_BTN_SECONDARY_CLS} px-2.5 py-1.5 shrink-0`}
          >
            <Plus className="w-3 h-3" strokeWidth={1.5} />
            <span>添加标题</span>
          </button>
        </div>
      </div>

      {/* Section B: Reusable pure text/table snippets */}
      <div className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-white p-4 space-y-3">
        <div>
          <h3 className="text-xs font-semibold text-[#0F172A]">
            常用内容（{snippets.length} / {MAX_TEMPLATE_SNIPPETS}）
          </h3>
          <p className="text-[11px] text-[#64748B] mt-0.5">
            支持保存标准声明、常用表格或审批意见模板，在正文底部插入工具栏一键插入并支持撤销（暂不支持图片）。
          </p>
        </div>

        {snippets.length > 0 && (
          <div className="space-y-1.5 max-h-44 overflow-y-auto">
            {snippets.map((snip) => (
              <div
                key={snip.id}
                className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#FAFBFC] border border-[rgba(15,23,42,0.06)]"
              >
                <div className="min-w-0">
                  <div className="font-medium text-[#0F172A] truncate">
                    {snip.title}
                  </div>
                  <div className="text-[10.5px] text-[#64748B] truncate">
                    {summarizeBlocksText(snip.blocks)}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {!isControlledSkeleton && (
                    <button
                      type="button"
                      onClick={() => insertTemplateSnippet(snip)}
                      className={`${UI_BTN_GHOST_CLS} px-2 py-1 text-[11px] text-[#1D4ED8]`}
                    >
                      <ListPlus className="w-3 h-3" strokeWidth={1.5} />
                      <span>插入文档</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      updateSnippets((prev) =>
                        prev.filter((s) => s.id !== snip.id)
                      )
                    }
                    aria-label={`删除常用内容 ${snip.title}`}
                    className="p-1 rounded text-[#94A3B8] hover:text-[#C2253A] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="pt-2 border-t border-[rgba(15,23,42,0.06)] space-y-2">
          <div className="grid grid-cols-1 gap-2">
            <input
              type="text"
              value={newSnippetTitle}
              onChange={(e) => setNewSnippetTitle(e.target.value)}
              placeholder="常用内容名称（如：标准签批声明）"
              className={UI_INPUT_CLS}
            />
            <input
              type="text"
              value={newSnippetText}
              onChange={(e) => setNewSnippetText(e.target.value)}
              placeholder="段落文本内容（留空可从当前文档提取）"
              className={UI_INPUT_CLS}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!newSnippetTitle.trim() || !newSnippetText.trim()}
              onClick={handleAddCustomSnippet}
              className={`${UI_BTN_SECONDARY_CLS} px-2.5 py-1`}
            >
              <Plus className="w-3 h-3" strokeWidth={1.5} />
              <span>添加文本常用内容</span>
            </button>
            <button
              type="button"
              onClick={handleCaptureSelectedBlocksAsSnippet}
              className={`${UI_BTN_SECONDARY_CLS} px-2.5 py-1`}
            >
              从当前文档选中区块添加
            </button>
          </div>
        </div>
      </div>

      {matchedNativeTemplate && !isControlledSkeleton && (
        <div className="flex justify-end">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSavePayload()}
            className={`${UI_BTN_COBALT_CLS} px-4`}
          >
            {saving ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
            ) : (
              <Save className="w-3.5 h-3.5" strokeWidth={1.5} />
            )}
            <span>保存初始内容与常用内容</span>
          </button>
        </div>
      )}
    </div>
  );
}
