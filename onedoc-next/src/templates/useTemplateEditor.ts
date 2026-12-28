import { useMemo, useState } from "react";
import { listTemplates, saveTemplate, type StoredTemplate, type Workspace } from "../desktop";
import { reasonText, useConfirmation } from "../dialogs";
import { templateSchema, type Group, type Template } from "../model";
import { useWordPreview } from "../WordPreview";
import { progress, templateErrors, validateName, type Section } from "./style";
import brief from "../../resources/brief.json";

const briefTemplate = templateSchema.parse(brief);

type Editor = {
  draft: Template;
  original: Template;
  revision?: string;
};

function open(template: Template, revision?: string): Editor {
  return { original: template, draft: template, revision };
}

function stored(entry: StoredTemplate): Editor {
  return open(entry.template, entry.revision);
}

type Naming = { mode: "create" | "update"; name: string; error: string };

export function useTemplateEditor(workspace: Workspace) {
  const [catalog, setCatalog] = useState(workspace.catalog);
  const report = workspace.document.template;
  const presets = useMemo(() => [report, briefTemplate], [report]);
  const choices = useMemo(() => [...presets, ...catalog.entries.map(e => e.template)], [catalog, presets]);
  const [editor, setEditor] = useState(() => open(report));
  const { original, draft, revision } = editor;
  const [section, expand] = useState<Section>();
  const [naming, setNaming] = useState<Naming>();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [problem, setProblem] = useState("");
  const source = useMemo(() => ({ ...workspace.sample, template: draft }), [workspace.sample, draft]);
  const preview = useWordPreview(source);
  const errors = useMemo(() => templateErrors(draft), [draft]);
  const dirty = draft !== original && (errors.size > 0 || JSON.stringify(draft) !== JSON.stringify(original));
  const counts = progress(draft.review);
  const { request, dialog } = useConfirmation();
  const busy = loading || saving;

  function edit(template: Template) {
    setNotice("");
    setEditor({ ...editor, draft: template });
  }

  function changeGroup(role: Group, groups: Template["groups"]) {
    edit({ ...draft, groups, review: { ...draft.review, [role]: "pending" } });
  }

  function restore(role: Group) {
    const defaults = draft.base === "report" ? report : briefTemplate;
    changeGroup(role, { ...draft.groups, [role]: defaults.groups[role] });
  }

  function review(role: Group, value: Template["review"][Group]) {
    edit({ ...draft, review: { ...draft.review, [role]: value } });
  }

  function replace(next: Editor) {
    setEditor(next);
    setProblem("");
    setNotice("");
    expand(undefined);
  }

  function afterDiscard(proceed: () => void) {
    if (busy) return;
    if (!dirty) return proceed();
    request({
      title: "放弃模板修改？",
      detail: "“" + draft.name + "”的修改尚未保存。继续后会丢失这些修改。",
      accept: "放弃修改", proceed,
    });
  }

  function select(id: string) {
    if (id === draft.id) return;
    const preset = presets.find(p => p.id === id);
    if (preset) return afterDiscard(() => replace(open(preset)));
    const entry = catalog.entries.find(e => e.template.id === id);
    if (!entry) throw new Error("模板不存在。");
    afterDiscard(() => replace(stored(entry)));
  }

  async function reload() {
    setLoading(true);
    try {
      const fresh = await listTemplates();
      setCatalog(fresh);
      const item = fresh.entries.find(e => e.template.id === draft.id);
      if (item) replace(stored(item));
      else if (revision !== undefined) {
        replace(open(report));
        setProblem("此模板已不在库中，已打开研究报告。");
      } else replace(open(original));
    } catch (e) {
      setProblem(reasonText(e));
    } finally {
      setLoading(false);
    }
  }

  function beginSave(mode: Naming["mode"]) {
    if (busy || errors.size) return;
    const name = mode === "create" ? Array.from(draft.name).slice(0, 77).join("") + " 副本" : draft.name;
    setNaming({ name, mode, error: "" });
  }

  async function save() {
    if (!naming || busy || errors.size) return;
    const update = naming.mode === "update";
    if (update && !revision) throw new Error("无法修改内置模板。");
    const error = validateName(naming.name, choices, update ? draft.id : undefined);
    if (error) {
      setNaming({ ...naming, error });
      return;
    }
    setSaving(true);
    try {
      const next = {
        ...draft, name: naming.name,
        id: update ? draft.id : "tpl_" + crypto.randomUUID().replaceAll("-", ""),
      };
      const result = await saveTemplate(next, update ? revision : undefined);
      const entries = catalog.entries.filter(e => e.template.id !== result.template.id);
      entries.push(result);
      entries.sort((a, b) => a.template.name.localeCompare(b.template.name, "zh-CN"));
      setCatalog({ ...catalog, entries });
      setEditor(stored(result));
      setNotice(update ? "已更新" : "已保存");
      setProblem("");
      setNaming(undefined);
    } catch (e) {
      setNaming({ ...naming, error: reasonText(e) });
    } finally {
      setSaving(false);
    }
  }

  return {
    presets, choices, catalog, section, expand, select, draft, counts, preview, errors, busy, dirty,
    custom: revision !== undefined, naming, setNaming, saving, beginSave, save, notice, problem, dialog,
    edit, changeGroup, restore, review, reload: () => afterDiscard(() => void reload()),
  };
}

export type TemplateEditorState = ReturnType<typeof useTemplateEditor>;
