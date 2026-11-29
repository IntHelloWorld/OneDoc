import { MessageSquarePlus, Plus } from "lucide-react";
import type { DocxPatchOpKind } from "./DocxParagraphList";

const INPUT_CLS =
  "w-full px-2.5 py-1.5 text-xs bg-white border border-zinc-200/90 rounded-lg text-zinc-900 placeholder:text-zinc-400 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/10 transition-all";

export interface DocxPatchOpFormProps {
  opKind: DocxPatchOpKind;
  selectedIndex: number;
  newText: string;
  findText: string;
  replaceText: string;
  occurrence: string;
  targetText: string;
  commentText: string;
  insertStyleId: string;
  asTrackChange: boolean;
  onOpKindChange: (kind: DocxPatchOpKind) => void;
  onSelectedIndexChange: (index: number) => void;
  onNewTextChange: (val: string) => void;
  onFindTextChange: (val: string) => void;
  onReplaceTextChange: (val: string) => void;
  onOccurrenceChange: (val: string) => void;
  onTargetTextChange: (val: string) => void;
  onCommentTextChange: (val: string) => void;
  onInsertStyleIdChange: (val: string) => void;
  onAsTrackChangeChange: (checked: boolean) => void;
  onAddOperation: () => void;
}

const OP_KIND_TABS: [DocxPatchOpKind, string][] = [
  ["replace_paragraph", "段落修订"],
  ["find_replace", "查找替换"],
  ["add_comment", "添加批注"],
  ["insert_after", "后插段落"],
  ["delete_paragraph", "删除段落"],
];

export function DocxPatchOpForm({
  opKind,
  selectedIndex,
  newText,
  findText,
  replaceText,
  occurrence,
  targetText,
  commentText,
  insertStyleId,
  asTrackChange,
  onOpKindChange,
  onSelectedIndexChange,
  onNewTextChange,
  onFindTextChange,
  onReplaceTextChange,
  onOccurrenceChange,
  onTargetTextChange,
  onCommentTextChange,
  onInsertStyleIdChange,
  onAsTrackChangeChange,
  onAddOperation,
}: DocxPatchOpFormProps) {
  return (
    <div className="p-3.5 rounded-xl border border-zinc-200/85 bg-[#FAFAFB] space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-zinc-900">
          配置修订 / 批注操作
        </span>
        <div className="flex items-center gap-1 flex-wrap">
          {OP_KIND_TABS.map(([kind, label]) => (
            <button
              key={kind}
              type="button"
              onClick={() => onOpKindChange(kind)}
              className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                opKind === kind
                  ? "bg-zinc-900 text-white"
                  : "bg-white border border-zinc-200/80 text-zinc-600 hover:text-zinc-900"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {opKind !== "find_replace" && (
        <div className="flex items-center gap-2">
          <label className="text-[11px] font-medium text-zinc-600 shrink-0">
            目标段落编号
          </label>
          <input
            type="number"
            min={0}
            value={selectedIndex}
            onChange={(e) => onSelectedIndexChange(Number(e.target.value) || 0)}
            className="w-24 px-2 py-1 text-xs bg-white border border-zinc-200/90 rounded-lg tabular-nums outline-none focus:border-indigo-400"
          />
        </div>
      )}

      {opKind === "replace_paragraph" && (
        <div className="space-y-1.5">
          <label className="block text-[11px] font-medium text-zinc-600">
            修改后文本
          </label>
          <textarea
            rows={3}
            value={newText}
            onChange={(e) => onNewTextChange(e.target.value)}
            placeholder="输入该段落修订后的内容..."
            className={`${INPUT_CLS} resize-y`}
          />
        </div>
      )}

      {opKind === "find_replace" && (
        <div className="grid grid-cols-2 gap-2.5">
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-zinc-600">
              查找文本
            </label>
            <input
              type="text"
              value={findText}
              onChange={(e) => onFindTextChange(e.target.value)}
              placeholder="原文关键词"
              className={INPUT_CLS}
            />
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-zinc-600">
              替换为
            </label>
            <input
              type="text"
              value={replaceText}
              onChange={(e) => onReplaceTextChange(e.target.value)}
              placeholder="修订后文本"
              className={INPUT_CLS}
            />
          </div>
          <div className="col-span-2 space-y-1">
            <label className="block text-[11px] font-medium text-zinc-600">
              仅替换第 N 次出现（留空表示全部）
            </label>
            <input
              type="number"
              min={1}
              value={occurrence}
              onChange={(e) => onOccurrenceChange(e.target.value)}
              placeholder="全部匹配"
              className={INPUT_CLS}
            />
          </div>
        </div>
      )}

      {opKind === "add_comment" && (
        <div className="space-y-2">
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-zinc-600">
              锚定片段（可选，留空则批注整段）
            </label>
            <input
              type="text"
              value={targetText}
              onChange={(e) => onTargetTextChange(e.target.value)}
              placeholder="需要重点批注的段落内词句"
              className={INPUT_CLS}
            />
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-zinc-600">
              批注意见
            </label>
            <textarea
              rows={2}
              value={commentText}
              onChange={(e) => onCommentTextChange(e.target.value)}
              placeholder="输入审校批注内容..."
              className={`${INPUT_CLS} resize-y`}
            />
          </div>
        </div>
      )}

      {opKind === "insert_after" && (
        <div className="space-y-2">
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-zinc-600">
              插入段落文本
            </label>
            <textarea
              rows={2}
              value={newText}
              onChange={(e) => onNewTextChange(e.target.value)}
              placeholder="输入在目标段落后新增的内容..."
              className={`${INPUT_CLS} resize-y`}
            />
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-zinc-600">
              段落样式 ID（可选，如 Normal / Heading2）
            </label>
            <input
              type="text"
              value={insertStyleId}
              onChange={(e) => onInsertStyleIdChange(e.target.value)}
              placeholder="留空沿用默认正文样式"
              className={INPUT_CLS}
            />
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 pt-1">
        {opKind !== "add_comment" ? (
          <label className="inline-flex items-center gap-1.5 text-xs text-zinc-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={asTrackChange}
              onChange={(e) => onAsTrackChangeChange(e.target.checked)}
              className="rounded border-zinc-300 text-indigo-600 focus:ring-indigo-500"
            />
            <span>作为 Word 修订痕迹 (Track Changes) 写入</span>
          </label>
        ) : (
          <span className="inline-flex items-center gap-1 text-[11px] text-amber-700">
            <MessageSquarePlus className="w-3.5 h-3.5" />
            将写入 word/comments.xml
          </span>
        )}

        <button
          type="button"
          onClick={onAddOperation}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-700 text-white shadow-2xs transition-colors cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>加入操作队列</span>
        </button>
      </div>
    </div>
  );
}
