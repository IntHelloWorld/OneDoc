import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  FileOutput,
  FileText,
  Paperclip,
  Search,
  X,
} from "lucide-react";
import {
  normalizeBlocksAgainstProfile,
  serializeBlocksWithLineMap,
} from "../lib/odXmlCodec";
import { isTauriRuntime, writeOdFile } from "../lib/tauriBridge";
import { useAppStore } from "../store/useAppStore";
import type { DocBlock, DocDocument } from "../types/document";

interface PdfPreviewPaneProps {
  filePath: string;
  fileName: string;
}

interface PdfPageSection {
  pageNum: number;
  text: string;
}

const PAGE_MARKER_RE = /^---\s*第\s*(\d+)\s*页\s*---\s*$/;

function parsePdfPages(rawText: string): PdfPageSection[] {
  const normalized = rawText.replace(/\r\n/g, "\n");
  if (!normalized.trim()) return [];

  const lines = normalized.split("\n");
  const pages: PdfPageSection[] = [];
  let currentPageNum = 1;
  let buffer: string[] = [];
  let sawMarker = false;

  for (const line of lines) {
    const m = line.trim().match(PAGE_MARKER_RE);
    if (m) {
      if (sawMarker || buffer.some((l) => l.trim().length > 0)) {
        pages.push({
          pageNum: currentPageNum,
          text: buffer.join("\n").trim(),
        });
      }
      sawMarker = true;
      currentPageNum = Number(m[1]) || pages.length + 1;
      buffer = [];
    } else {
      buffer.push(line);
    }
  }

  if (sawMarker || buffer.some((l) => l.trim().length > 0)) {
    pages.push({
      pageNum: currentPageNum,
      text: buffer.join("\n").trim(),
    });
  }

  return pages;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function pdfTextToDocument(
  rawText: string,
  fileName: string,
  styleProfileId: string
): DocDocument {
  const baseName = fileName.replace(/\.pdf$/i, "") || "导入PDF文档";
  const pages = parsePdfPages(rawText);
  const blocks: DocBlock[] = [
    {
      type: "title",
      id: `pdf-title-${Date.now().toString(36)}`,
      text: baseName,
    },
  ];

  let pSeq = 0;
  for (const page of pages) {
    const rawParas = page.text
      .split(/\n{2,}/)
      .map((chunk) => chunk.replace(/\s*\n\s*/g, " ").trim())
      .filter((chunk) => chunk.length > 0);

    const paragraphs =
      rawParas.length > 0
        ? rawParas
        : page.text
            .split("\n")
            .map((l) => l.trim())
            .filter(Boolean);

    for (const para of paragraphs) {
      pSeq += 1;
      blocks.push({
        type: "paragraph",
        id: `pdf-p-${pSeq}`,
        runs: [{ text: para }],
      });
    }
  }

  if (blocks.length === 1) {
    blocks.push({
      type: "paragraph",
      id: "pdf-p-empty",
      runs: [{ text: rawText.trim() || "（未能从 PDF 提取到文本段落）" }],
    });
  }

  return {
    id: `doc-pdf-${Date.now().toString(36)}`,
    title: baseName,
    styleProfileId,
    updatedAt: new Date().toISOString(),
    blocks,
  };
}

export function PdfPreviewPane({ filePath, fileName }: PdfPreviewPaneProps) {
  const rawText = useAppStore((s) => s.rawText);
  const attachedFiles = useAppStore((s) => s.attachedFiles);
  const attachContextFile = useAppStore((s) => s.attachContextFile);
  const detachContextFile = useAppStore((s) => s.detachContextFile);
  const workspacePath = useAppStore((s) => s.workspacePath);
  const updateDocument = useAppStore((s) => s.updateDocument);
  const refreshFileTree = useAppStore((s) => s.refreshFileTree);
  const openFileNode = useAppStore((s) => s.openFileNode);
  const showToast = useAppStore((s) => s.showToast);

  const [query, setQuery] = useState("");
  const [onlyMatchedPages, setOnlyMatchedPages] = useState(false);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [importing, setImporting] = useState(false);

  const pageCardRefs = useRef<Record<number, HTMLDivElement | null>>({});

  const pages = useMemo(() => parsePdfPages(rawText), [rawText]);
  const isAttached = attachedFiles.some((f) => f.path === filePath);

  const trimmedQuery = query.trim();
  const pageMatches = useMemo(() => {
    if (!trimmedQuery) return new Map<number, number>();
    const re = new RegExp(escapeRegExp(trimmedQuery), "gi");
    const map = new Map<number, number>();
    for (const p of pages) {
      const hits = p.text.match(re);
      if (hits && hits.length > 0) {
        map.set(p.pageNum, hits.length);
      }
    }
    return map;
  }, [pages, trimmedQuery]);

  const matchedPageNums = useMemo(
    () => pages.filter((p) => pageMatches.has(p.pageNum)).map((p) => p.pageNum),
    [pages, pageMatches]
  );

  const totalMatchHits = useMemo(() => {
    let sum = 0;
    pageMatches.forEach((v) => {
      sum += v;
    });
    return sum;
  }, [pageMatches]);

  useEffect(() => {
    setQuery("");
    setOnlyMatchedPages(false);
    setActiveMatchIdx(0);
  }, [filePath]);

  useEffect(() => {
    setActiveMatchIdx(0);
  }, [trimmedQuery]);

  const visiblePages = useMemo(() => {
    if (!trimmedQuery || !onlyMatchedPages) return pages;
    return pages.filter((p) => pageMatches.has(p.pageNum));
  }, [pages, trimmedQuery, onlyMatchedPages, pageMatches]);

  const activeMatchedPageNum =
    matchedPageNums.length > 0
      ? matchedPageNums[
          ((activeMatchIdx % matchedPageNums.length) + matchedPageNums.length) %
            matchedPageNums.length
        ]
      : null;

  const jumpMatchedPage = (delta: number) => {
    if (matchedPageNums.length === 0) return;
    const nextIdx =
      (((activeMatchIdx + delta) % matchedPageNums.length) +
        matchedPageNums.length) %
      matchedPageNums.length;
    setActiveMatchIdx(nextIdx);
    const targetPage = matchedPageNums[nextIdx];
    pageCardRefs.current[targetPage]?.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });
  };

  const handleToggleAttach = () => {
    if (isAttached) {
      detachContextFile(filePath);
      showToast("info", `已取消引用「${fileName}」`);
    } else {
      attachContextFile({ path: filePath, name: fileName, kind: "pdf" });
      showToast("success", `已将「${fileName}」引用为 AI 参考资料`);
    }
  };

  const handleImportEditable = async () => {
    setImporting(true);
    try {
      const store = useAppStore.getState();
      const activeStyle = store.getActiveStyle();
      const rawDoc = pdfTextToDocument(rawText, fileName, activeStyle.id);
      const norm = normalizeBlocksAgainstProfile(rawDoc.blocks, activeStyle, {
        migrateLegacyNum: true,
      });
      const nextDoc: DocDocument = {
        ...rawDoc,
        blocks: norm.blocks,
      };
      const baseName = fileName.replace(/\.pdf$/i, "") || "导入PDF文档";
      const targetName = `${baseName}_导入.od`;

      const parentIdx = Math.max(
        filePath.lastIndexOf("\\"),
        filePath.lastIndexOf("/")
      );
      const parentDir = parentIdx >= 0 ? filePath.slice(0, parentIdx) : "";
      const baseDir = workspacePath || parentDir;

      if (baseDir && isTauriRuntime()) {
        const sep =
          baseDir.includes("/") && !baseDir.includes("\\") ? "/" : "\\";
        const targetPath = `${baseDir.replace(/[\\/]+$/, "")}${sep}${targetName}`;
        const saved = await writeOdFile(
          targetPath,
          nextDoc,
          store.templateSnapshot,
          store.docOverrides,
          workspacePath,
          null
        );
        await refreshFileTree();
        const outIdx = Math.max(
          saved.path.lastIndexOf("\\"),
          saved.path.lastIndexOf("/")
        );
        const outName =
          outIdx >= 0 ? saved.path.slice(outIdx + 1) : targetName;
        await openFileNode({
          name: outName,
          path: saved.path,
          relativePath: outName,
          isDir: false,
          kind: "od",
        });
        showToast("success", `已导入 PDF 为可编辑文档 ${outName}`);
      } else {
        const canonicalXml = serializeBlocksWithLineMap(nextDoc.blocks, {
          profile: activeStyle,
        }).xml;
        useAppStore.setState({
          activeFilePath: null,
          activeFileName: targetName,
          activeFileKind: "od",
          activeFileDeletedOnDisk: false,
          odManifest: null,
          odDocXml: canonicalXml,
          odAssets: {},
          odCorruptError: null,
          pendingDiff: null,
        });
        updateDocument(nextDoc, true);
        showToast("success", "已将 PDF 文本转换为可编辑文档");
      }
    } catch (e) {
      showToast("error", `导入 PDF 失败: ${String(e)}`);
    } finally {
      setImporting(false);
    }
  };

  const renderHighlightedParagraph = (text: string) => {
    if (!trimmedQuery) return text;
    const splitRe = new RegExp(`(${escapeRegExp(trimmedQuery)})`, "gi");
    const exactRe = new RegExp(`^${escapeRegExp(trimmedQuery)}$`, "i");
    const parts = text.split(splitRe);
    return parts.map((part, idx) =>
      exactRe.test(part) ? (
        <mark
          key={idx}
          className="bg-amber-200/85 text-zinc-900 rounded-[2px] px-0.5"
        >
          {part}
        </mark>
      ) : (
        <span key={idx}>{part}</span>
      )
    );
  };

  return (
    <main className="flex-1 min-w-0 h-full flex flex-col overflow-hidden bg-[#F2F3F5]">
      {/* Top toolbar */}
      <div className="no-print @container w-full h-11 shrink-0 bg-white/95 backdrop-blur-xs border-b border-zinc-200/75 px-3.5 flex items-center justify-between gap-2.5 overflow-hidden">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md bg-rose-50/80 text-rose-700 border border-rose-200/70 shrink-0">
            <FileText className="w-3 h-3" />
            <span>
              PDF<span className="hidden @min-[740px]:inline"> 阅读</span>
            </span>
          </span>
          <span
            className="text-xs font-medium text-zinc-900 truncate min-w-0"
            title={fileName}
          >
            {fileName}
          </span>
          <span className="text-[11px] font-medium text-zinc-500 tabular-nums bg-zinc-100/80 border border-zinc-200/60 rounded-md px-2 py-0.5 shrink-0">
            共 {pages.length} 页
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Quick search inside PDF */}
          <div className="flex items-center gap-1 bg-[#FAFAFB] border border-zinc-200/85 rounded-lg px-2 py-1 focus-within:bg-white focus-within:border-indigo-400 transition-all w-44 @min-[820px]:w-56">
            <Search className="w-3 h-3 text-zinc-400 shrink-0" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  jumpMatchedPage(e.shiftKey ? -1 : 1);
                } else if (e.key === "Escape") {
                  setQuery("");
                }
              }}
              placeholder="搜索 PDF 内容..."
              className="flex-1 min-w-0 bg-transparent text-[11px] text-zinc-900 placeholder:text-zinc-400 outline-none"
            />
            {trimmedQuery && (
              <>
                <span className="text-[10px] text-zinc-500 tabular-nums shrink-0">
                  {totalMatchHits} 处
                </span>
                <button
                  type="button"
                  onClick={() => jumpMatchedPage(-1)}
                  disabled={matchedPageNums.length === 0}
                  title="上一匹配页"
                  className="p-0.5 text-zinc-400 hover:text-zinc-800 disabled:opacity-35 cursor-pointer"
                >
                  <ChevronUp className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => jumpMatchedPage(1)}
                  disabled={matchedPageNums.length === 0}
                  title="下一匹配页"
                  className="p-0.5 text-zinc-400 hover:text-zinc-800 disabled:opacity-35 cursor-pointer"
                >
                  <ChevronDown className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  title="清除搜索"
                  className="p-0.5 text-zinc-400 hover:text-zinc-800 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </>
            )}
          </div>

          {trimmedQuery && (
            <button
              type="button"
              onClick={() => setOnlyMatchedPages((v) => !v)}
              className={`px-2 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer shrink-0 ${
                onlyMatchedPages
                  ? "bg-indigo-50 border-indigo-200 text-indigo-700"
                  : "bg-white border-zinc-200/80 text-zinc-600 hover:text-zinc-900"
              }`}
            >
              仅匹配页
            </button>
          )}

          <button
            type="button"
            onClick={handleToggleAttach}
            title="将此 PDF 引用为右侧 AI Agent 的参考资料"
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer shrink-0 ${
              isAttached
                ? "bg-emerald-50/85 border-emerald-200 text-emerald-700 hover:bg-emerald-100/70"
                : "bg-indigo-50/80 hover:bg-indigo-100/80 text-indigo-700 border-indigo-200/70"
            }`}
          >
            {isAttached ? (
              <Check className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <Paperclip className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="hidden @min-[780px]:inline">
              {isAttached ? "已引用为参考资料" : "@引用为参考资料"}
            </span>
            <span className="@min-[780px]:hidden">
              {isAttached ? "已引用" : "@引用"}
            </span>
          </button>

          <button
            type="button"
            disabled={importing}
            onClick={() => void handleImportEditable()}
            title="将 PDF 提取文本导入为可编辑的 OneDoc 文档"
            className="flex items-center gap-1.5 px-2.5 @min-[740px]:px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 disabled:opacity-50 text-white shadow-xs transition-colors cursor-pointer shrink-0"
          >
            <FileOutput className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden @min-[740px]:inline">导入为可编辑文档</span>
            <span className="@min-[740px]:hidden">导入编辑</span>
          </button>
        </div>
      </div>

      {/* Scrollable PDF page cards */}
      <div className="flex-1 min-h-0 overflow-auto py-8 px-6">
        <div className="max-w-[780px] mx-auto space-y-6">
          {visiblePages.length === 0 ? (
            <div className="bg-white rounded-[2px] shadow-[0_1px_3px_rgba(15,23,42,0.06),0_12px_32px_-8px_rgba(15,23,42,0.08)] ring-1 ring-zinc-900/[0.04] p-12 text-center text-sm text-zinc-400">
              {trimmedQuery
                ? `未在「${fileName}」中找到“${trimmedQuery}”`
                : "未从该 PDF 文件中提取到可读文本内容。"}
            </div>
          ) : (
            visiblePages.map((page) => {
              const hitCount = pageMatches.get(page.pageNum) ?? 0;
              const isFocusedMatch = activeMatchedPageNum === page.pageNum;
              const paragraphs = page.text
                .split(/\n{2,}/)
                .map((p) => p.trim())
                .filter(Boolean);

              return (
                <article
                  key={page.pageNum}
                  ref={(el) => {
                    pageCardRefs.current[page.pageNum] = el as HTMLDivElement | null;
                  }}
                  className={`bg-white rounded-[2px] shadow-[0_1px_3px_rgba(15,23,42,0.06),0_12px_32px_-8px_rgba(15,23,42,0.08)] ring-1 transition-all px-10 py-8 sm:px-14 sm:py-11 select-text ${
                    isFocusedMatch
                      ? "ring-indigo-400/80 shadow-[0_0_0_3px_rgba(99,102,241,0.09)]"
                      : "ring-zinc-900/[0.04]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 pb-3 mb-5 border-b border-zinc-100 select-none">
                    <span className="text-[11px] font-medium text-zinc-400 tabular-nums">
                      第 {page.pageNum} 页
                    </span>
                    <div className="flex items-center gap-2">
                      {hitCount > 0 && (
                        <span className="text-[10.5px] font-medium px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200/70 tabular-nums">
                          {hitCount} 处匹配
                        </span>
                      )}
                      <span className="text-[11px] text-zinc-300 tabular-nums">
                        {page.text.length} 字
                      </span>
                    </div>
                  </div>

                  {paragraphs.length > 0 ? (
                    <div className="space-y-3 text-[13.5px] leading-[1.8] text-zinc-800 whitespace-pre-wrap break-words">
                      {paragraphs.map((para, idx) => (
                        <p key={idx}>{renderHighlightedParagraph(para)}</p>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs italic text-zinc-400">（空白页）</p>
                  )}
                </article>
              );
            })
          )}
        </div>
      </div>
    </main>
  );
}
