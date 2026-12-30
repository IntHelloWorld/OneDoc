import { useMemo, useRef, useState } from "react";
import { listDocuments, openDocument, readImage, saveDocument, type Workspace } from "../desktop";
import { reasonText, useConfirmation } from "../dialogs";
import { nameSchema, type DocBlock, type Document, type Template } from "../model";
import { numberBlocks } from "../numbering";
import {
  begin, change, draftError, emptyBlock, move, nextBlockId, nextDocumentId, range, step,
  type InsertRole, type Selection,
} from "./changes";

function blank(workspace: Workspace, names: string[]): Document {
  const base = workspace.document.name;
  const used = new Set(names);
  let suffix = 2;
  let name = base;
  while (used.has(name)) name = base + " " + suffix++;
  return { ...workspace.document, id: nextDocumentId(), name };
}

export function useWriter(workspace: Workspace) {
  const [library, setLibrary] = useState(workspace.documents);
  const [history, setHistory] = useState(() => begin(blank(workspace, library.entries.map(e => e.name))));
  const doc = history.current;
  const [saved, setSaved] = useState(doc);
  const [revision, setRevision] = useState<string>();
  const [activeId, activate] = useState<string>();
  const [selection, updateSelection] = useState<Selection>();
  const [selectionVersion, setSelectionVersion] = useState(0);
  function setSelection(value: Selection | undefined) {
    updateSelection(value);
    setSelectionVersion(version => version + 1);
  }
  const [focus, setFocus] = useState<{ id: string }>();
  const [problem, setProblem] = useState("");
  const [copyName, setCopyName] = useState<string>();
  const [paste, setPaste] = useState<string>();
  const [operation, setOperation] = useState("");
  const { request, dialog } = useConfirmation();
  const locked = useRef(false);
  const active = doc.blocks.findIndex(b => b.id === activeId);
  const selected = range(doc.blocks, selection);
  const insertion = active < 0 ? doc.blocks.length : active + 1;
  const labels = useMemo(() => numberBlocks(doc.blocks, doc.template.numbering), [doc.blocks, doc.template.numbering]);
  const dirty = saved !== doc;
  const busy = !!operation;

  async function run(label: string, task: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setOperation(label);
    setProblem("");
    try {
      await task();
    } catch (error) {
      setProblem(reasonText(error));
    } finally {
      locked.current = false;
      setOperation("");
    }
  }

  function jump(id: string) {
    activate(id);
    setFocus({ id });
  }

  function reset(document: Document, stored?: string) {
    setHistory(h => begin(document, h.serial + 1));
    setRevision(stored);
    setSaved(document);
    setSelection(undefined);
    setFocus(undefined);
    activate(undefined);
    setProblem("");
  }

  function replace(action: () => void) {
    if (locked.current) return;
    if (!dirty) return action();
    request({
      title: "放弃文档修改？", detail: "当前文档尚未保存，继续将丢失这些修改。",
      accept: "放弃修改", proceed: action,
    });
  }

  function open(id: string) {
    replace(() => void run("正在打开文档", async () => {
      const result = await openDocument(id);
      reset(result.document, result.revision);
      setLibrary(current => ({
        ...current,
        entries: current.entries.map(e => e.id === id ? { id, name: result.document.name, revision: result.revision } : e),
      }));
    }));
  }

  function save(copy?: string) {
    return run("正在保存", async () => {
      const target = copy === undefined ? doc : { ...doc, id: nextDocumentId(), name: copy };
      const invalid = draftError(target);
      if (invalid) throw new Error(invalid);
      if (library.entries.some(e => e.id !== target.id && e.name.toLowerCase() === target.name.toLowerCase())) {
        throw new Error("已有同名文档，请换一个名称。");
      }
      const stored = await saveDocument(target, copy === undefined ? revision : undefined);
      setLibrary(current => ({
        ...current, entries: [stored, ...current.entries.filter(e => e.id !== stored.id)],
      }));
      if (copy !== undefined) {
        setCopyName(undefined);
        reset(target, stored.revision);
      } else {
        setRevision(stored.revision);
        setSaved(doc);
        setHistory(h => ({ ...h, typing: undefined }));
      }
    });
  }

  function commit(next: Document, field?: string) {
    if (locked.current) return;
    setProblem("");
    const now = Date.now();
    setHistory(h => change(h, next, field, now));
  }

  function edit(block: DocBlock, field?: string) {
    const index = doc.blocks.findIndex(b => b.id === block.id);
    if (index < 0) throw new Error("编辑位置不存在。");
    if (block.type === "title" && doc.blocks.some(b => b.type === "title" && b.id !== block.id)) {
      setProblem("文档已有标题，请先修改原有标题的类型。");
      return;
    }
    const blocks = doc.blocks.slice();
    blocks[index] = block;
    commit({ ...doc, blocks }, field && block.id + "/" + field);
  }

  function splice(first: number, count: number, items: DocBlock[]) {
    if (first < 0 || count < 0 || first + count > doc.blocks.length) throw new Error("内容位置不再有效。");
    const blocks = doc.blocks.slice();
    blocks.splice(first, count, ...items);
    const next = { ...doc, blocks };
    const invalid = draftError({ ...next, name: saved.name });
    if (invalid) {
      setProblem(invalid);
      return false;
    }
    setProblem("");
    setHistory(h => change(h, next));
    setSelection(undefined);
    const target = blocks[first] ?? blocks.at(-1);
    if (target) jump(target.id);
    else activate(undefined);
    return true;
  }

  // An Agent review can span many disjoint locations. Only this transition
  // may publish it, without a typing key or an intermediate range replacement.
  function applyCandidate(
    batch: { after: Document; permits: (current: Document) => boolean },
    authorized: () => boolean,
  ) {
    if (locked.current || !authorized() || !batch.permits(doc)) return false;
    setHistory(h => {
      if (h.serial !== history.serial || h.current !== doc || !authorized() ||
        !batch.permits(h.current)) return h;
      return change(h, batch.after);
    });
    setProblem("");
    setSelection(undefined);
    activate(undefined);
    setFocus(undefined);
    return true;
  }

  function insert(role: InsertRole, atEnd = false) {
    if (!locked.current) splice(atEnd ? doc.blocks.length : insertion, 0, [emptyBlock(role)]);
  }

  function split(id: string, start: number, end: number) {
    if (locked.current) return;
    const index = doc.blocks.findIndex(b => b.id === id);
    const block = doc.blocks[index];
    if (!block || !("text" in block)) throw new Error("只有文本段落可以拆分。");
    // Textarea selection offsets count CRLF as a single character.
    const value = block.text.replace(/\r\n?/g, "\n");
    const before = { ...block, text: value.slice(0, start) };
    const after = { id: nextBlockId(), type: "paragraph" as const, text: value.slice(end) };
    if (splice(index, 1, [before, after])) jump(after.id);
  }

  function pasteBlocks(blocks: DocBlock[]) {
    if (!locked.current && blocks.length && splice(insertion, 0, blocks)) {
      jump(blocks.at(-1)!.id);
      setPaste(undefined);
    }
  }

  function image(file: File, replaceId?: string) {
    return run("正在检查图片", async () => {
      const asset = await readImage(file);
      if (!replaceId) {
        splice(insertion, 0, [{ ...asset, type: "image", id: nextBlockId(), caption: "" }]);
        return;
      }
      const index = doc.blocks.findIndex(b => b.id === replaceId);
      const prior = doc.blocks[index];
      if (prior?.type !== "image") throw new Error("要替换的图片不存在。");
      splice(index, 1, [{ ...prior, ...asset }]);
    });
  }

  function travel(direction: "undo" | "redo") {
    if (locked.current) return;
    setHistory(h => step(h, direction));
    setSelection(undefined);
    setProblem("");
  }

  function reorder(id: string, direction: 1 | -1) {
    if (locked.current) return;
    commit({ ...doc, blocks: move(doc.blocks, id, direction) });
    setSelection(undefined);
    jump(id);
  }

  function select(id: string) {
    if (locked.current) return;
    if (!selection || !selected) setSelection({ anchor: id, end: id });
    else if (selection.end === id && selection.anchor === id) setSelection(undefined);
    else setSelection({ anchor: selection.anchor, end: id });
  }

  function applyTemplate(template: Template) {
    if (template !== doc.template) commit({ ...doc, template });
  }

  function remove(id: string) {
    if (locked.current) return;
    const index = doc.blocks.findIndex(b => b.id === id);
    splice(index, 1, []);
  }

  return {
    doc, dirty, revision, history, labels, library, operation, busy, active, focus, selected, selectionVersion,
    problem, setProblem, dialog, copyName, setCopyName, paste, setPaste, insertion,
    jump, activate, edit, insert, split, pasteBlocks, image, reorder, remove, select, applyTemplate, applyCandidate,
    applyReviewed: (at: number, count: number, changes: DocBlock[]) =>
      !locked.current && splice(at, count, changes),
    clearSelection: () => setSelection(undefined),
    nameValid: nameSchema.safeParse(doc.name).success,
    rename: (name: string) => commit({ ...doc, name }, "name"),
    undo: () => travel("undo"), redo: () => travel("redo"),
    create: () => replace(() => reset(blank(workspace, library.entries.map(e => e.name)))),
    open, save, reload: () => run("正在刷新列表", async () => setLibrary(await listDocuments())),
  };
}

export type Writer = ReturnType<typeof useWriter>;
