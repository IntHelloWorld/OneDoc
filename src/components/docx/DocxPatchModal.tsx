import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FilePenLine,
  FolderOpen,
  Loader2,
  MessageSquarePlus,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  inspectDocxParagraphs,
  isTauriRuntime,
  patchDocx,
  pickSaveDocxPath,
} from "../../lib/tauriBridge";
import { useAppStore } from "../../store/useAppStore";
import type {
  DocxParagraphInfo,
  DocxPatchOperation,
  DocxPatchResult,
} from "../../types/document";

interface DocxPatchModalProps {
  open: boolean;
  filePath: string;
  fileName: string;
  onClose: () => void;
  onPatched?: (outputPath: string) => void;
}

type OpKind = DocxPatchOperation["op"];

function buildDefaultPatchedPath(sourcePath: string): string {
  if (/\.docx$/i.test(sourcePath)) {
    return sourcePath.replace(/\.docx$/i, "_修订版.docx");
  }
  return `${sourcePath}_修订版.docx`;
}

function describeOperation(op: DocxPatchOperation): string {
  switch (op.op) {
    case "replace_paragraph":
      return `替换第 #${op.paragraphIndex} 段${op.asTrackChange !== false ? "（修订痕迹）" : ""}：${op.newText.slice(0, 42)}`;
    case "find_replace":
      return `查找替换「${op.find}」→「${op.replace}」${op.occurrence ? `（第 ${op.occurrence} 次）` : "（全部）"}${op.asTrackChange !== false ? " [修订]" : ""}`;
    case "add_comment":
      return `第 #${op.paragraphIndex} 段批注${op.targetText ? ` [${op.targetText}]` : ""}：${op.comment.slice(0, 40)}`;
    case "insert_after":
      return `第 #${op.paragraphIndex} 段后插入${op.asTrackChange !== false ? "（修订）" : ""}：${op.text.slice(0, 40)}`;
    case "delete_paragraph":
      return `删除第 #${op.paragraphIndex} 段${op.asTrackChange !== false ? "（修订删除）" : ""}`;
  }
}

const INPUT_CLS =
  "w-full px-2.5 py-1.5 text-xs text-zinc-900 placeholder:text-zinc-400 bg-white border border-zinc-200/90 rounded-lg outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/10 transition-all select-text";

export function DocxPatchModal({
  open,
  filePath,
  fileName,
  onClose,
  onPatched,
}: DocxPatchModalProps) {
  const refreshFileTree = useAppStore((s) => s.refreshFileTree);
  const openFileNode = useAppStore((s) => s.openFileNode);
  const showToast = useAppStore((s) => s.showToast);

  const [loadingParagraphs, setLoadingParagraphs] = useState(false);
  const [paragraphs, setParagraphs] = useState<DocxParagraphInfo[]>([]);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [paraSearch, setParaSearch] = useState("");

  const [selectedIndex, setSelectedIndex] = useState<number>(0);
  const [opKind, setOpKind] = useState<OpKind>("replace_paragraph");
  const [asTrackChange, setAsTrackChange] = useState(true);

  // Fields for composer
  const [newText, setNewText] = useState("");
  const [findText, setFindText] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [occurrence, setOccurrence] = useState("");
  const [commentText, setCommentText] = useState("");
  const [targetText, setTargetText] = useState("");
  const [insertStyleId, setInsertStyleId] = useState("");

  const [author, setAuthor] = useState("OneDoc 审校");
  const [outputPath, setOutputPath] = useState(() =>
    buildDefaultPatchedPath(filePath)
  );
  const [operations, setOperations] = useState<DocxPatchOperation[]>([]);

  const [executing, setExecuting] = useState(false);
  const [patchResult, setPatchResult] = useState<DocxPatchResult | null>(null);
  const [patchError, setPatchError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setOutputPath(buildDefaultPatchedPath(filePath));
    setOperations([]);
    setPatchResult(null);
    setPatchError(null);
    setInspectError(null);

    if (!isTauriRuntime()) {
      setParagraphs([]);
      setInspectError("请在 Tauri 桌面端中执行无损 DOCX 段落检视与修订。");
      return;
    }

    let cancelled = false;
    setLoadingParagraphs(true);
    inspectDocxParagraphs(filePath)
      .then((list) => {
        if (cancelled) return;
        setParagraphs(list);
        if (list.length > 0) {
          setSelectedIndex(list[0].index);
          setNewText(list[0].text);
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setInspectError(`解析 DOCX 段落失败: ${String(e)}`);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingParagraphs(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, filePath]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !executing) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, executing, onClose]);

  const filteredParagraphs = useMemo(() => {
    const q = paraSearch.trim().toLowerCase();
    if (!q) return paragraphs;
    return paragraphs.filter(
      (p) =>
        p.text.toLowerCase().includes(q) ||
        (p.styleId ?? "").toLowerCase().includes(q) ||
        String(p.index).includes(q)
    );
  }, [paragraphs, paraSearch]);

  if (!open) return null;

  const selectParagraphForOp = (p: DocxParagraphInfo, nextOp: OpKind) => {
    setSelectedIndex(p.index);
    setOpKind(nextOp);
    if (nextOp === "replace_paragraph") {
      setNewText(p.text);
    } else if (nextOp === "insert_after") {
      setNewText("");
    }
  };

  const handleAddOperation = () => {
    let op: DocxPatchOperation | null = null;
    if (opKind === "replace_paragraph") {
      op = {
        op: "replace_paragraph",
        paragraphIndex: selectedIndex,
        newText,
        asTrackChange,
      };
    } else if (opKind === "find_replace") {
      if (!findText) {
        showToast("info", "请先输入要查找的文本");
        return;
      }
      const occNum = occurrence.trim() ? Number(occurrence.trim()) : undefined;
      op = {
        op: "find_replace",
        find: findText,
        replace: replaceText,
        ...(occNum && Number.isFinite(occNum) && occNum > 0
          ? { occurrence: Math.floor(occNum) }
          : {}),
        asTrackChange,
      };
    } else if (opKind === "add_comment") {
      if (!commentText.trim()) {
        showToast("info", "请先输入批注内容");
        return;
      }
      op = {
        op: "add_comment",
        paragraphIndex: selectedIndex,
        ...(targetText.trim() ? { targetText: targetText.trim() } : {}),
        comment: commentText.trim(),
        ...(author.trim() ? { author: author.trim() } : {}),
      };
    } else if (opKind === "insert_after") {
      if (!newText.trim()) {
        showToast("info", "请输入要插入的段落内容");
        return;
      }
      op = {
        op: "insert_after",
        paragraphIndex: selectedIndex,
        text: newText,
        ...(insertStyleId.trim() ? { styleId: insertStyleId.trim() } : {}),
        asTrackChange,
      };
    } else if (opKind === "delete_paragraph") {
      op = {
        op: "delete_paragraph",
        paragraphIndex: selectedIndex,
        asTrackChange,
      };
    }

    if (op) {
      setOperations((prev) => [...prev, op!]);
      setPatchResult(null);
      setPatchError(null);
    }
  };

  const handlePickOutput = async () => {
    const picked = await pickSaveDocxPath(outputPath);
    if (picked) setOutputPath(picked);
  };

  const handleExecutePatch = async () => {
    if (!isTauriRuntime()) return;
    if (operations.length === 0) {
      showToast("info", "请先向操作队列添加至少一项修订或批注操作");
      return;
    }
    if (!outputPath.trim()) {
      showToast("info", "请指定输出文件路径");
      return;
    }

    setExecuting(true);
    setPatchError(null);
    setPatchResult(null);
    try {
      const res = await patchDocx(
        filePath,
        outputPath.trim(),
        operations,
        author.trim() || "OneDoc 审校"
      );
      setPatchResult(res);
      await refreshFileTree();
      onPatched?.(res.outputPath);
      showToast(
        "success",
        `无损修订完成：应用 ${res.appliedCount} 项，修订痕迹 ${res.trackChangesCount} 处，批注 ${res.commentsAdded} 条`
      );
    } catch (e) {
      const msg = String(e);
      setPatchError(msg);
      showToast("error", `执行无损修订失败: ${msg}`);
    } finally {
      setExecuting(false);
    }
  };

  const handleOpenPatchedDocx = async () => {
    if (!patchResult?.outputPath) return;
    const outPath = patchResult.outputPath;
    const name = outPath.split(/[\\/]/).pop() || fileName;
    await openFileNode({
      name,
      path: outPath,
      relativePath: name,
      isDir: false,
      kind: "docx",
    });
    onClose();
  };

  return (
    <div
      className="no-print fixed inset-0 z-50 bg-zinc-950/40 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={() => !executing && onClose()}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-5xl h-[84vh] bg-white rounded-2xl border border-zinc-200/90 shadow-[0_24px_64px_-16px_rgba(15,23,42,0.28)] flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="h-13 shrink-0 px-5 border-b border-zinc-200/80 flex items-center justify-between gap-3 bg-[#FAFAFB]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-indigo-50 border border-indigo-200/70 flex items-center justify-center text-indigo-600 shrink-0">
              <FilePenLine className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-zinc-900 truncate">
                无损 DOCX 修订与批注 · {fileName}
              </h2>
              <p className="text-[11px] text-zinc-500 truncate">
                直接保留原文档样式、页眉页脚、图片与主题资源，精确写入 OOXML 修订痕迹与批注
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={executing}
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-800 hover:bg-zinc-200/60 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Main 2-column body */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left: Paragraph inspector */}
          <div className="w-1/2 border-r border-zinc-200/80 flex flex-col min-w-0 bg-[#FAFAFB]/50">
            <div className="p-3 border-b border-zinc-200/70 flex items-center gap-2">
              <div className="flex-1 flex items-center gap-1.5 bg-white border border-zinc-200/90 rounded-lg px-2.5 py-1.5 focus-within:border-indigo-400">
                <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <input
                  type="text"
                  value={paraSearch}
                  onChange={(e) => setParaSearch(e.target.value)}
                  placeholder="筛选段落文本、样式名或段落编号..."
                  className="flex-1 min-w-0 bg-transparent text-xs text-zinc-900 placeholder:text-zinc-400 outline-none"
                />
              </div>
              <span className="text-[11px] text-zinc-500 tabular-nums shrink-0">
                {filteredParagraphs.length} / {paragraphs.length} 段
              </span>
            </div>

            <div className="flex-1 min-h-0 overflow-auto p-3 space-y-2">
              {loadingParagraphs ? (
                <div className="py-16 flex items-center justify-center gap-2 text-xs text-zinc-500">
                  <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
                  <span>正在解析 word/document.xml 段落索引...</span>
                </div>
              ) : inspectError ? (
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 leading-relaxed">
                  {inspectError}
                </div>
              ) : filteredParagraphs.length === 0 ? (
                <div className="py-12 text-center text-xs text-zinc-400">
                  没有匹配的段落
                </div>
              ) : (
                filteredParagraphs.map((p) => {
                  const isSel = selectedIndex === p.index;
                  return (
                    <div
                      key={p.index}
                      onClick={() => selectParagraphForOp(p, opKind)}
                      className={`p-2.5 rounded-xl border transition-all cursor-pointer ${
                        isSel
                          ? "bg-indigo-50/60 border-indigo-300 ring-1 ring-indigo-500/15"
                          : "bg-white border-zinc-200/80 hover:border-zinc-300"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[10.5px] font-semibold px-1.5 py-0.5 rounded bg-zinc-100 text-zinc-700 tabular-nums">
                            #{p.index}
                          </span>
                          {p.styleId && (
                            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200/60">
                              {p.styleId}
                            </span>
                          )}
                          {p.inTable && (
                            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200/60">
                              表格内
                            </span>
                          )}
                          {p.hasDrawing && (
                            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200/60">
                              含图片
                            </span>
                          )}
                        </div>

                        <div
                          className="flex items-center gap-1 shrink-0"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              selectParagraphForOp(p, "replace_paragraph")
                            }
                            className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-zinc-100 hover:bg-indigo-100 text-zinc-700 hover:text-indigo-700 transition-colors cursor-pointer"
                          >
                            修订
                          </button>
                          <button
                            type="button"
                            onClick={() => selectParagraphForOp(p, "add_comment")}
                            className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-zinc-100 hover:bg-amber-100 text-zinc-700 hover:text-amber-800 transition-colors cursor-pointer"
                          >
                            批注
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              selectParagraphForOp(p, "insert_after")
                            }
                            className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-zinc-100 hover:bg-emerald-100 text-zinc-700 hover:text-emerald-800 transition-colors cursor-pointer"
                          >
                            后插
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              selectParagraphForOp(p, "delete_paragraph")
                            }
                            className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-zinc-100 hover:bg-rose-100 text-zinc-700 hover:text-rose-700 transition-colors cursor-pointer"
                          >
                            删除
                          </button>
                        </div>
                      </div>

                      <p className="text-xs text-zinc-800 leading-relaxed break-words line-clamp-3">
                        {p.text.trim() ? (
                          p.text
                        ) : (
                          <span className="text-zinc-400 italic">（空段落）</span>
                        )}
                      </p>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Right: Composer + Queue + Execution */}
          <div className="w-1/2 flex flex-col min-w-0 bg-white">
            <div className="flex-1 min-h-0 overflow-auto p-4 space-y-4">
              {/* Operation composer */}
              <div className="p-3.5 rounded-xl border border-zinc-200/85 bg-[#FAFAFB] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-900">
                    配置修订 / 批注操作
                  </span>
                  <div className="flex items-center gap-1 flex-wrap">
                    {(
                      [
                        ["replace_paragraph", "段落修订"],
                        ["find_replace", "查找替换"],
                        ["add_comment", "添加批注"],
                        ["insert_after", "后插段落"],
                        ["delete_paragraph", "删除段落"],
                      ] as [OpKind, string][]
                    ).map(([kind, label]) => (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => setOpKind(kind)}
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
                      onChange={(e) => setSelectedIndex(Number(e.target.value) || 0)}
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
                      onChange={(e) => setNewText(e.target.value)}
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
                        onChange={(e) => setFindText(e.target.value)}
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
                        onChange={(e) => setReplaceText(e.target.value)}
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
                        onChange={(e) => setOccurrence(e.target.value)}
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
                        onChange={(e) => setTargetText(e.target.value)}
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
                        onChange={(e) => setCommentText(e.target.value)}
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
                        onChange={(e) => setNewText(e.target.value)}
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
                        onChange={(e) => setInsertStyleId(e.target.value)}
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
                        onChange={(e) => setAsTrackChange(e.target.checked)}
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
                    onClick={handleAddOperation}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-700 text-white shadow-2xs transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>加入操作队列</span>
                  </button>
                </div>
              </div>

              {/* Queued operations */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-zinc-800">
                    待执行队列 ({operations.length})
                  </span>
                  {operations.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setOperations([])}
                      className="text-[11px] text-zinc-400 hover:text-rose-600 transition-colors cursor-pointer"
                    >
                      清空队列
                    </button>
                  )}
                </div>

                {operations.length === 0 ? (
                  <div className="p-4 rounded-xl border border-dashed border-zinc-200 text-center text-xs text-zinc-400">
                    在左侧选择段落或上方配置操作后，点击「加入操作队列」
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {operations.map((op, idx) => (
                      <div
                        key={idx}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-zinc-200/85 bg-white text-xs text-zinc-700"
                      >
                        <span className="truncate">
                          <strong className="text-zinc-400 mr-1.5 tabular-nums">
                            {idx + 1}.
                          </strong>
                          {describeOperation(op)}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setOperations((prev) =>
                              prev.filter((_, i) => i !== idx)
                            )
                          }
                          className="p-1 rounded text-zinc-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Author + Output path */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-zinc-600">
                    修订/批注作者
                  </label>
                  <input
                    type="text"
                    value={author}
                    onChange={(e) => setAuthor(e.target.value)}
                    className={INPUT_CLS}
                  />
                </div>
                <div className="sm:col-span-2 space-y-1">
                  <label className="block text-[11px] font-medium text-zinc-600">
                    输出 .docx 路径
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={outputPath}
                      onChange={(e) => setOutputPath(e.target.value)}
                      className={INPUT_CLS}
                    />
                    <button
                      type="button"
                      onClick={() => void handlePickOutput()}
                      className="px-2.5 py-1.5 rounded-lg border border-zinc-200/90 bg-zinc-50 hover:bg-zinc-100 text-xs text-zinc-700 shrink-0 cursor-pointer flex items-center gap-1"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>浏览</span>
                    </button>
                  </div>
                </div>
              </div>

              {patchError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span className="break-all">{patchError}</span>
                </div>
              )}

              {patchResult && (
                <div className="p-3.5 rounded-xl bg-emerald-50/75 border border-emerald-200/90 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      <span>无损修订已生成</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleOpenPatchedDocx()}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-emerald-600 hover:bg-emerald-700 text-white transition-colors cursor-pointer"
                    >
                      打开修订后文档
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-[11px] text-emerald-900 tabular-nums">
                    <div className="bg-white/80 rounded-lg px-2.5 py-1.5 border border-emerald-200/60">
                      已应用操作：<strong>{patchResult.appliedCount}</strong>
                    </div>
                    <div className="bg-white/80 rounded-lg px-2.5 py-1.5 border border-emerald-200/60">
                      修订痕迹：<strong>{patchResult.trackChangesCount}</strong>
                    </div>
                    <div className="bg-white/80 rounded-lg px-2.5 py-1.5 border border-emerald-200/60">
                      新增批注：<strong>{patchResult.commentsAdded}</strong>
                    </div>
                  </div>
                  <p className="text-[11px] text-emerald-800/80 break-all">
                    输出路径：{patchResult.outputPath}
                  </p>
                  {patchResult.warnings.length > 0 && (
                    <ul className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200/80 rounded-lg p-2 space-y-0.5">
                      {patchResult.warnings.map((w, i) => (
                        <li key={i}>• {w}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="h-14 shrink-0 px-4 border-t border-zinc-200/80 bg-[#FAFAFB] flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={executing}
                onClick={onClose}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-200/60 transition-colors cursor-pointer"
              >
                关闭
              </button>
              <button
                type="button"
                disabled={executing || operations.length === 0}
                onClick={() => void handleExecutePatch()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 disabled:opacity-45 disabled:pointer-events-none text-white shadow-xs transition-colors cursor-pointer"
              >
                {executing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <FilePenLine className="w-3.5 h-3.5" />
                )}
                <span>执行无损修订 ({operations.length})</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
