import { useCallback, useEffect, useState } from "react";
import { deepEqual } from "../../lib/style/pointer";
import { PictureLayoutError } from "../../lib/odxml/pictureLayout";
import { isSafeImageSrc } from "../../lib/imagePolicy";
import { STALE_WRITING_ERROR, writingRevision } from "../../lib/writingPolicy";
import { artworkIssue } from "../../lib/artwork/document";
import { isHeadingLevelManaged } from "../../lib/numbering";
import { resolveParagraphLayout } from "../../lib/style/paragraphLayouts";
import { readLocalImageDataUri } from "../../lib/tauri/documentApi";
import { isTauriRuntime, pickImageFile } from "../../lib/tauri/runtime";
import { useAppStore } from "../../store/useAppStore";
import {
  applyInlineEditToDocument,
  isHeadingExcludedByDefaultTitle,
  isHeadingExcludedFromNumbering,
  uid,
  type HeadingBlock,
  type InlineEditPayload,
  type SectionBreakBlock,
} from "./previewHelpers";

export function usePreviewBlockActions() {
  const docId = useAppStore((s) => s.document.id);
  const form = useAppStore((s) => s.activeFileKind === "od" ? s.activeNativeTemplate?.writingPolicy?.form : undefined);
  const workspacePath = useAppStore((s) => s.workspacePath);
  const updateDocument = useAppStore((s) => s.updateDocument);
  const insertBlockAfterSelected = useAppStore(
    (s) => s.insertBlockAfterSelected
  );
  const showToast = useAppStore((s) => s.showToast);

  const [editingTarget, setEditingTarget] = useState<{
    docId: string;
    blockId: string;
    writingRevision?: string;
    form?: typeof form;
  } | null>(null);
  const [manualImageOpen, setManualImageOpen] = useState(false);
  const [manualImageSrc, setManualImageSrc] = useState("");
  const [headingContextMenu, setHeadingContextMenu] = useState<{
    blockId: string;
    x: number;
    y: number;
  } | null>(null);

  const editingId =
    editingTarget && editingTarget.docId === docId && deepEqual(editingTarget.form, form)
      ? editingTarget.blockId
      : null;

  useEffect(() => {
    setEditingTarget(null);
    setManualImageOpen(false);
    setManualImageSrc("");
    setHeadingContextMenu(null);
  }, [docId]);

  useEffect(() => {
    if (!headingContextMenu) return;
    const closeMenu = () => setHeadingContextMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setHeadingContextMenu(null);
    };
    window.addEventListener("click", closeMenu);
    window.addEventListener("contextmenu", closeMenu);
    window.addEventListener("scroll", closeMenu, true);
    window.addEventListener("resize", closeMenu);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("click", closeMenu);
      window.removeEventListener("contextmenu", closeMenu);
      window.removeEventListener("scroll", closeMenu, true);
      window.removeEventListener("resize", closeMenu);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [headingContextMenu]);

  const toggleHeadingNumbered = useCallback(
    (blockId: string) => {
      const state = useAppStore.getState();
      if (state.pendingDiff) return;
      const numbering = state.effectiveStyle.numbering;
      let nextExcluded = false;
      const nextBlocks = state.document.blocks.map((item) => {
        if (item.id !== blockId || item.type !== "heading") return item;
        const currentlyExcluded = isHeadingExcludedFromNumbering(
          item,
          numbering
        );
        nextExcluded = !currentlyExcluded;
        const nextHeading: HeadingBlock = { ...item };
        if (currentlyExcluded) {
          if (
            numbering.enabled &&
            isHeadingExcludedByDefaultTitle(item, numbering)
          ) {
            nextHeading.numbered = true;
          } else {
            delete nextHeading.numbered;
          }
          if (numbering.enabled && isHeadingLevelManaged(item.level, numbering)) {
            delete nextHeading.numPrefix;
          }
        } else {
          nextHeading.numbered = false;
          delete nextHeading.numPrefix;
        }
        return nextHeading;
      });
      if (!updateDocument({ ...state.document, blocks: nextBlocks }, true)) return;
      setHeadingContextMenu(null);
      showToast(
        "info",
        nextExcluded ? "已将该标题设为不参与编号" : "已恢复该标题参与自动编号"
      );
    },
    [updateDocument, showToast]
  );

  const handleBeginEdit = useCallback((blockId: string) => {
    const state = useAppStore.getState();
    const policy = state.activeFileKind === "od" ? state.activeNativeTemplate?.writingPolicy : undefined;
    if (policy && (policy.prefixIds.includes(blockId) || policy.suffixIds.includes(blockId))) {
      state.showToast("info", "此处为固定内容，请在正文或指定填写项中编辑。");
      return;
    }
    setEditingTarget({
      docId: state.document.id,
      writingRevision: writingRevision(state),
      form: policy?.form,
      blockId,
    });
  }, []);

  const handleCancelEdit = useCallback(() => {
    setEditingTarget(null);
  }, []);

  const handleCommitEdit = useCallback(
    (blockId: string, payload: InlineEditPayload) => {
      const state = useAppStore.getState();
      if (writingRevision(state) !== editingTarget?.writingRevision ||
          (editingTarget?.writingRevision && (editingTarget.blockId !== blockId || state.pendingDiff))) {
        showToast("error", STALE_WRITING_ERROR);
        return;
      }
      if ("picturePlacementEdit" in payload) {
        const { original, style } = payload.picturePlacementEdit;
        if (state.activeFileKind !== "od" || state.document.id !== docId || state.pendingDiff ||
            editingTarget?.blockId !== blockId || state.effectiveStyle !== style ||
            state.document.blocks.find(block => block.id === blockId) !== original) {
          showToast("error", "图片或模板版式已变更，请重新打开编辑。");
          return;
        }
      }
      if ("pageBreakEdit" in payload) {
        const { original, layoutRef } = payload.pageBreakEdit;
        if (state.activeFileKind !== "od" || state.document.id !== docId || state.pendingDiff ||
            state.document.blocks.find(block => block.id === blockId) !== original ||
            (layoutRef && !resolveParagraphLayout(layoutRef, state.effectiveStyle.paragraphLayouts))) {
          showToast("error", "分页符或版式已变更，请重新打开编辑。");
          return;
        }
      }
      let nextDoc: typeof state.document;
      try {
        nextDoc = applyInlineEditToDocument(
          state.document,
          blockId,
          payload,
          state.effectiveStyle.numbering,
          state.odAssets
        );
      } catch (error) {
        if (!(error instanceof PictureLayoutError)) throw error;
        showToast("error", error.message);
        return;
      }
      if ("runRows" in payload && payload.artworkEdit) {
        const issue = artworkIssue(state.activeFileKind, nextDoc.blocks);
        if (issue) {
          showToast("error", issue);
          return;
        }
      }
      if (!updateDocument(nextDoc, true)) return;
      setEditingTarget(null);
    },
    [docId, editingTarget, updateDocument, showToast]
  );

  const handleOpenHeadingContextMenu = useCallback(
    (blockId: string, x: number, y: number) => {
      setHeadingContextMenu({ blockId, x, y });
    },
    []
  );

  const moveBlock = useCallback(
    (id: string, delta: -1 | 1) => {
      const curDoc = useAppStore.getState().document;
      const idx = curDoc.blocks.findIndex((b) => b.id === id);
      const target = idx + delta;
      if (idx < 0 || target < 0 || target >= curDoc.blocks.length) return;
      const copy = [...curDoc.blocks];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      updateDocument({ ...curDoc, blocks: copy }, true);
    },
    [updateDocument]
  );

  const deleteBlock = useCallback(
    (id: string) => {
      const curDoc = useAppStore.getState().document;
      updateDocument(
        { ...curDoc, blocks: curDoc.blocks.filter((b) => b.id !== id) },
        true
      );
    },
    [updateDocument]
  );

  const toggleSectionOrientation = useCallback(
    (sb: SectionBreakBlock) => {
      const curDoc = useAppStore.getState().document;
      const nextOrientation: "portrait" | "landscape" =
        sb.orientation === "landscape" ? "portrait" : "landscape";
      const nextBlocks = curDoc.blocks.map((item) =>
        item.id === sb.id && item.type === "section_break"
          ? { ...item, orientation: nextOrientation }
          : item
      );
      updateDocument({ ...curDoc, blocks: nextBlocks }, true);
    },
    [updateDocument]
  );

  const handleInsertParagraph = () => {
    insertBlockAfterSelected({
      type: "paragraph",
      id: uid("p"),
      runs: [{ text: "在此输入新段落内容..." }],
    });
  };

  const handleInsertImage = async () => {
    if (isTauriRuntime()) {
      const initial = useAppStore.getState();
      const revision = writingRevision(initial);
      const picked = await pickImageFile();
      if (!picked) return;
      try {
        const dataUri = await readLocalImageDataUri(picked, workspacePath);
        const latest = useAppStore.getState();
        if (revision !== writingRevision(latest) || (revision && latest.selectedBlockIds !== initial.selectedBlockIds)) {
          showToast("error", STALE_WRITING_ERROR);
          return;
        }
        const fileName = picked.split(/[\\/]/).pop() ?? "图片";
        insertBlockAfterSelected({
          type: "image",
          id: uid("img"),
          src: dataUri,
          alt: fileName,
          caption: fileName.replace(/\.[^.]+$/, ""),
          widthMm: 120,
          align: "center",
        });
      } catch (e) {
        showToast("error", `读取所选图片失败: ${String(e)}`);
      }
      return;
    }
    setManualImageOpen((v) => !v);
  };

  const handleConfirmManualImage = () => {
    const src = manualImageSrc.trim();
    if (!src) {
      showToast("info", "请输入图片 URL 或 data:image/...;base64,...");
      return;
    }
    if (!isSafeImageSrc(src)) {
      showToast(
        "error",
        "仅支持 https:// 图片链接、光栅 data:image/... 或 assets/ 内嵌资产，禁止写入本机路径"
      );
      return;
    }
    insertBlockAfterSelected({
      type: "image",
      id: uid("img"),
      src,
      alt: "插图",
      widthMm: 120,
      align: "center",
    });
    setManualImageSrc("");
    setManualImageOpen(false);
  };

  const handleInsertToc = () => {
    insertBlockAfterSelected({
      type: "toc",
      id: uid("toc"),
      title: "目录",
      maxLevel: 3,
    });
  };

  const handleInsertSectionBreak = (orientation: "portrait" | "landscape") => {
    insertBlockAfterSelected({
      type: "section_break",
      id: uid("sec"),
      breakType: "nextPage",
      orientation,
      pageNumberStyle: "decimal",
      label: orientation === "landscape" ? "横向宽表节" : "新分节",
    });
  };

  return {
    editingId,
    manualImageOpen,
    setManualImageOpen,
    manualImageSrc,
    setManualImageSrc,
    headingContextMenu,
    toggleHeadingNumbered,
    handleBeginEdit,
    handleCancelEdit,
    handleCommitEdit,
    handleOpenHeadingContextMenu,
    moveBlock,
    deleteBlock,
    toggleSectionOrientation,
    handleInsertParagraph,
    handleInsertImage,
    handleConfirmManualImage,
    handleInsertToc,
    handleInsertSectionBreak,
  };
}
