import { useMemo, useState } from "react";
import { BookmarkPlus, Loader2, ShieldCheck, X } from "lucide-react";
import { assertNever } from "../../lib/assertNever";
import { extractStructureOnlySkeleton } from "../../lib/templatePayload";
import { useAppStore } from "../../store/useAppStore";
import type { DocBlock } from "../../types/document";
import { UI_BTN_COBALT_CLS, UI_BTN_GHOST_CLS, UI_INPUT_CLS } from "../common/FormControls";
import { ModalDialog } from "../common/ModalDialog";

function describeBlockOutline(block: DocBlock): string {
  switch (block.type) {
    case "title":
      return `主标题：${block.text || "（空）"}`;
    case "subtitle":
      return `副标题：${block.text || "（空）"}`;
    case "heading":
      return `${"  ".repeat(Math.max(0, block.level - 1))}H${block.level}：${block.text}`;
    case "toc":
      return `目录（${block.title || "目录"}）`;
    case "section_break":
      return `分节符（${block.label || block.orientation || "默认"}）`;
    case "divider":
      return "分割线";
    case "page_break":
      return "分页符";
    case "paragraph": {
      const text = block.runs.map((r) => r.text).join("").trim();
      return `段落：${text.slice(0, 28)}${text.length > 28 ? "…" : ""}`;
    }
    case "list":
      return `列表（${block.items.length} 项）`;
    case "quote":
      return `引用：${(block.text || "").slice(0, 24)}`;
    case "code_block":
      return `代码块（${block.language || "文本"}）`;
    case "table":
      return `表格（${block.headers.length} 列 × ${block.rows.length} 行）`;
    case "image":
      return "图片（自动过滤）";
    default:
      return assertNever(block, "describeBlockOutline");
  }
}

/**
 * Mount-gated stacked dialog saving the active document's reusable structure/shell
 * into the local template library while stripping all customer field values and
 * omitting sensitive prose & images by default.
 */
export function SaveAsTemplateModal() {
  const open = useAppStore((s) => s.saveAsTemplateModalOpen);
  if (!open) return null;
  return <SaveAsTemplateModalBody />;
}

function SaveAsTemplateModalBody() {
  const doc = useAppStore((s) => s.document);
  const activeStyle = useAppStore((s) => s.effectiveStyle);
  const templateSnapshot = useAppStore((s) => s.templateSnapshot);
  const activeNativeTemplate = useAppStore((s) => s.activeNativeTemplate);
  const activeFilePath = useAppStore((s) => s.activeFilePath);
  const activeFileKind = useAppStore((s) => s.activeFileKind);
  const setSaveAsTemplateModalOpen = useAppStore(
    (s) => s.setSaveAsTemplateModalOpen
  );
  const saveCurrentDocAsDotxTemplate = useAppStore(
    (s) => s.saveCurrentDocAsDotxTemplate
  );

  const [name, setName] = useState(() => `${doc.title || templateSnapshot.name}（模板）`);
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState(
    () => templateSnapshot.category || "custom"
  );
  const [initialMode, setInitialMode] = useState<"none" | "outline" | "pure_text">(
    "outline"
  );
  const [inheritSnippets, setInheritSnippets] = useState(true);
  const [saving, setSaving] = useState(false);

  const imageCount = useMemo(
    () => doc.blocks.filter((b) => b.type === "image").length,
    [doc.blocks]
  );
  const filledFieldCount = useMemo(
    () =>
      Object.values(doc.fields ?? {}).filter((v) => v.trim().length > 0).length,
    [doc.fields]
  );

  const previewBlocks = useMemo(() => {
    if (initialMode === "none") return [];
    return extractStructureOnlySkeleton(doc.blocks, {
      includeProseAndTables: initialMode === "pure_text",
      seedPrefix: "tplskel",
    });
  }, [doc.blocks, initialMode]);

  const matchedNative =
    activeNativeTemplate && activeNativeTemplate.id === activeStyle.id
      ? activeNativeTemplate
      : null;

  const handleSave = async () => {
    if (saving || !name.trim()) return;
    setSaving(true);
    try {
      await saveCurrentDocAsDotxTemplate({
        name: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        category,
        styleProfile: activeStyle,
        ...(activeFileKind === "od" && activeFilePath
          ? { sourceOdPath: activeFilePath }
          : {}),
        ...(matchedNative
          ? {
              sourceNativeTemplateId: matchedNative.id,
              sourceNativeShellHash: matchedNative.shellHash,
            }
          : {}),
        ...(previewBlocks.length > 0
          ? { includeSkeletonBlocks: previewBlocks }
          : {}),
        ...(inheritSnippets && matchedNative?.snippets?.length
          ? { includeSnippets: matchedNative.snippets }
          : {}),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalDialog
      open
      onClose={() => {
        if (!saving) setSaveAsTemplateModalOpen(false);
      }}
      layer="stacked"
      size="md"
      closeDisabled={saving}
      ariaLabelledBy="save-as-template-title"
      panelClassName="flex flex-col max-h-[85vh] onedoc-modal-shadow"
    >
      <div
        data-testid="save-as-template-modal"
        className="flex flex-col flex-1 min-h-0"
      >
        <div className="px-5 py-3.5 border-b border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <BookmarkPlus className="w-4 h-4 text-[#2563EB]" strokeWidth={1.6} />
            <h2
              id="save-as-template-title"
              className="text-sm font-semibold text-[#0F172A]"
            >
              另存为可复用文档模板
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setSaveAsTemplateModalOpen(false)}
            disabled={saving}
            aria-label="关闭另存为模板弹窗"
            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4 text-xs text-[#0F172A]">
          <div className="rounded-lg border border-[#A7F3D0] bg-[#ECFDF5]/80 px-3 py-2 flex items-start gap-2 text-[11.5px] text-[#065F46]">
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-[#059669]" strokeWidth={1.6} />
            <div>
              已启用安全结构剥离：将<strong>自动清空全部「文档字段」客户填写值</strong>
              {filledFieldCount > 0 ? `（已剥离 ${filledFieldCount} 项已填字段值）` : ""}
              {imageCount > 0 ? ` · 自动跳过 ${imageCount} 个图片区块` : ""}
              ，仅保存版式规范与 Word 原生固定区壳体。
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-[11px] font-medium text-[#475569] mb-1">
                模板名称
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="输入新模板名称..."
                className={UI_INPUT_CLS}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-[#475569] mb-1">
                  模板分类
                </label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className={UI_INPUT_CLS}
                >
                  <option value="gov">公文规范</option>
                  <option value="academic">学术论文</option>
                  <option value="business">商务报告</option>
                  <option value="custom">自定义模板</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[#475569] mb-1">
                  用途说明（可选）
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="例如：部门月度汇报通用母版"
                  className={UI_INPUT_CLS}
                />
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-[11px] font-medium text-[#475569]">
              新建时的初始内容（纯文本与表格）
            </div>
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="radio"
                name="save-as-initial-mode"
                checked={initialMode === "outline"}
                onChange={() => setInitialMode("outline")}
                className="mt-0.5"
              />
              <span>
                仅保留标题与结构纲要（默认脱敏，不包含段落正文、表格和图片）
              </span>
            </label>
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="radio"
                name="save-as-initial-mode"
                checked={initialMode === "pure_text"}
                onChange={() => setInitialMode("pure_text")}
                className="mt-0.5"
              />
              <span>
                附带正文纯文本与表格作为「新建时的初始内容」（仍过滤全部图片与字段值）
              </span>
            </label>
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="radio"
                name="save-as-initial-mode"
                checked={initialMode === "none"}
                onChange={() => setInitialMode("none")}
                className="mt-0.5"
              />
              <span>不包含初始正文内容（新建时生成空白示例结构）</span>
            </label>
          </div>

          {matchedNative?.snippets && matchedNative.snippets.length > 0 && (
            <label className="flex items-center gap-2 cursor-pointer text-[11.5px] text-[#334155]">
              <input
                type="checkbox"
                checked={inheritSnippets}
                onChange={(e) => setInheritSnippets(e.target.checked)}
              />
              <span>
                继承当前模板的常用内容（共 {matchedNative.snippets.length} 项）
              </span>
            </label>
          )}

          {/* Pre-export structure preview */}
          <div className="rounded-xl border border-[rgba(15,23,42,0.08)] bg-[#FAFBFC] p-3 space-y-1.5">
            <div className="text-[11px] font-medium text-[#475569]">
              导出前结构预览（{previewBlocks.length} 个区块）
            </div>
            {previewBlocks.length > 0 ? (
              <ul className="max-h-36 overflow-y-auto space-y-1 text-[11px] text-[#334155]">
                {previewBlocks.map((b) => (
                  <li key={b.id} className="truncate">
                    • {describeBlockOutline(b)}
                  </li>
                ))}
              </ul>
            ) : (
              <div className="text-[11px] text-[#94A3B8]">
                不附带初始正文区块，仅保存样式规范与 Word 原生固定区。
              </div>
            )}
          </div>
        </div>

        <div className="px-5 py-3 border-t border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            disabled={saving}
            onClick={() => setSaveAsTemplateModalOpen(false)}
            className={UI_BTN_GHOST_CLS}
          >
            取消
          </button>
          <button
            type="button"
            disabled={saving || !name.trim()}
            onClick={() => void handleSave()}
            className={`${UI_BTN_COBALT_CLS} px-4`}
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />}
            <span>保存为模板</span>
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}
