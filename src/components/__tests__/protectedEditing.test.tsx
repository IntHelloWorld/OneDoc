// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DotxTemplateEntry } from "../../types/style";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import { FIXED_FORMAT } from "../../lib/writingPolicy";
import { executeTool } from "../../lib/agent/toolRegistry";
import { useAppStore } from "../../store/useAppStore";
import type { DocDocument } from "../../types/document";
import { PagedPreview } from "../preview/PagedPreview";
import { DocumentFieldsForm } from "../canvas/DocumentFieldsForm";
import { CodeEditor } from "../CodeEditor";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("protected source editing", () => {
  it("keeps refused paste out of the DOM, selection, CodeMirror undo and delayed source callbacks", () => {
    const onChange = vi.fn();
    const commit = vi.fn((next: string) => next.startsWith("Fixed\n"));
    const { container, rerender } = render(
      <CodeEditor value={"Fixed\nBody"} language="xml" onChange={onChange} commitChange={commit} />
    );
    const view = EditorView.findFromDOM(container.querySelector(".cm-content")!)!;
    act(() => view.dispatch({ changes: { from: 0, to: 10, insert: "Mixed paste" }, userEvent: "input.paste" }));
    expect(commit).toHaveBeenCalledWith("Mixed paste", "Fixed\nBody");
    expect(view.state.doc.toString()).toBe("Fixed\nBody");
    expect(view.state.selection.main.head).toBe(0);
    expect(undo(view)).toBe(false);
    act(() => view.dispatch({ changes: { from: 6, to: 10, insert: "New" }, userEvent: "input.paste" }));
    expect(commit).toHaveBeenCalledWith("Fixed\nNew", "Fixed\nBody");
    expect(view.state.doc.toString()).toBe("Fixed\nNew");
    act(() => { undo(view); });
    expect(view.state.doc.toString()).toBe("Fixed\nBody");
    act(() => view.dispatch({ changes: { from: 0, to: 5, insert: "Deleted" }, userEvent: "input.paste" }));
    expect(view.state.doc.toString()).toBe("Fixed\nBody");
    const count = commit.mock.calls.length;
    rerender(<CodeEditor value={"Fixed\nSaved"} language="xml" onChange={onChange} commitChange={commit} />);
    expect(view.state.doc.toString()).toBe("Fixed\nSaved");
    expect(commit).toHaveBeenCalledTimes(count);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("presents only the declared value inputs, including a key with no saved value", () => {
    const onChangeField = vi.fn();
    const profile = BUILTIN_STYLE_PRESETS[0];
    const nativeTemplate: DotxTemplateEntry = {
      id: profile.id, profile, name: profile.name, category: profile.category, description: "",
      sourceKind: "protected_writing", templateRevision: "tpl", shellHash: "shell",
      roleMap: { body: "Normal" }, fonts: [], warnings: [],
      writingPolicy: { version: 1, docId: "doc", prefixIds: ["first"], suffixIds: [], editableFieldKeys: ["client"] },
      fields: [{ key: "legacy", label: "Other key", required: true, sourceKind: "manual", locations: ["prefixBody"] }],
    };
    const doc = { id: "doc", title: "Example", updatedAt: "", styleProfileId: profile.id, blocks: [] };
    const { rerender } = render(<DocumentFieldsForm doc={doc} nativeTemplate={nativeTemplate} onChangeField={onChangeField} />);
    expect(screen.queryByText("Other key")).toBeNull();
    const input = screen.getByRole("textbox", { name: "client" });
    fireEvent.change(input, { target: { value: "Guest" } });
    expect(onChangeField).toHaveBeenCalledWith("client", "Guest");
    rerender(<DocumentFieldsForm doc={doc} nativeTemplate={nativeTemplate} onChangeField={onChangeField}
      readOnly proposedFields={{ client: "Suggested" }} />);
    expect(screen.getByText("AI 建议改为「Suggested」")).toBeTruthy();
    expect(input.hasAttribute("disabled")).toBe(true);
  });
});

describe("inline field form and page editing", () => {
  const initial = useAppStore.getState();
  const state = useAppStore.getState;
  const key = "f_" + "a".repeat(32);
  const other = "f_" + "b".repeat(32);
  const [first, second, third] = ["a", "b", "c"].map(n => "o_" + n.repeat(32));
  const profile = BUILTIN_STYLE_PRESETS[0];
  const nativeTemplate: DotxTemplateEntry = {
    id: profile.id, profile, name: profile.name, category: profile.category, description: "",
    sourceKind: "protected_writing", templateRevision: "tpl", shellHash: "shell",
    roleMap: { body: "Normal" }, fonts: [], warnings: [],
    writingPolicy: {
      version: 1, docId: "doc", prefixIds: ["cover"], suffixIds: [], editableFieldKeys: [key, other],
      form: {
        definitions: [{ key, label: "姓名" }, { key: other, label: "姓名" }],
        occurrences: [
          { key, occurrenceId: first, blockId: "cover" },
          { key, occurrenceId: second, blockId: "table", cell: { row: 0, col: 0 } },
          { key: other, occurrenceId: third, blockId: "body" },
        ],
      },
    },
  };
  const marker = { text: "\ufffc", fieldRef: third, italic: true };
  const document: DocDocument = {
    id: "doc", title: "Writing", styleProfileId: profile.id, updatedAt: "", fields: { [other]: "Body" },
    blocks: [
      { type: "paragraph", id: "cover", runs: [{ text: "Name " }, { text: "\ufffc", fieldRef: first, bold: true }] },
      { type: "table", id: "table", grid: {}, headers: ["\ufffc"], rows: [], headerRuns: [[{ text: "\ufffc", fieldRef: second }]] },
      { type: "paragraph", id: "body", runs: [{ text: "Left", bold: true }, marker, { text: "Right" }] },
    ],
  };
  function FormAndPreview() {
    const doc = useAppStore(s => s.document);
    const pending = useAppStore(s => s.pendingDiff);
    return <PagedPreview topSlot={<DocumentFieldsForm doc={doc} nativeTemplate={nativeTemplate}
      readOnly={Boolean(pending)} proposedFields={pending?.proposedFields} onChangeField={state().updateDocumentField} />} />;
  }
  function setup() {
    useAppStore.setState({
      document, activeFileName: "file.od", activeFileKind: "od", odDiskRevision: "disk",
      activeNativeTemplate: nativeTemplate, templateSnapshot: profile, effectiveStyle: profile, docOverrides: {},
      odManifest: {
        format: FIXED_FORMAT, schemaVersion: 1, requiredCapabilities: ["fixed-edges-v1", "inline-fields-v1"],
        docId: document.id, title: document.title, updatedAt: "", templateId: profile.id,
        templateName: profile.name, templateHash: "profile",
      },
      selectedBlockIds: [], pendingDiff: null, undoStack: [], redoStack: [],
    });
    const { container } = render(<FormAndPreview />);
    return (id: string) => container.querySelector<HTMLElement>('[data-block-id="' + id + '"]')!;
  }
  afterEach(() => {
    cleanup();
    useAppStore.setState(initial, true);
  });

  it("shows duplicate labels without raw keys and fills only linked locations, including an empty header", () => {
    const card = setup();
    expect(screen.getByText("2 处联动")).toBeTruthy();
    expect(screen.getByTestId("document-fields-form").textContent).not.toContain(key);
    const name = screen.getByRole("textbox", { name: "姓名（1）" });
    const body = screen.getByRole("textbox", { name: "姓名（2）" });
    expect(card("cover").textContent).toContain("〔姓名（1）〕");
    fireEvent.change(name, { target: { value: "Longer name" } });
    expect(card("cover").textContent).toContain("Longer name");
    expect(card("table").textContent).toContain("Longer name");
    expect(card("body").textContent).toContain("Body");
    expect(card("body").textContent).not.toContain("Longer name");
    fireEvent.change(body, { target: { value: "{{room}}" } });
    expect(card("body").textContent).toContain("{{room}}");
    expect(state().document.blocks).toEqual(document.blocks);
    expect(state().document.fields).toEqual({ [key]: "Longer name", [other]: "{{room}}" });
    expect(state().odDocXml).toContain('<od-ref id="' + second + '"/>');
    fireEvent.doubleClick(card("cover"));
    expect(within(card("cover")).queryByRole("textbox")).toBeNull();
  });

  it("wraps long typed values in fixed cells and blocks spreadsheet or cross-paragraph paste before dispatch", () => {
    const writable = { ...nativeTemplate,writingPolicy:{ ...nativeTemplate.writingPolicy!,prefixIds:["cover","table"] } };
    const onChangeField = vi.fn();
    render(<DocumentFieldsForm doc={document} nativeTemplate={writable} onChangeField={onChangeField} />);
    const input = screen.getByRole("textbox",{ name:"姓名（1）" });
    expect(input.tagName).toBe("TEXTAREA");
    expect(input.hasAttribute("data-cell-field")).toBe(true);
    for (const [plain,html] of [
      ["X\tY",""], ["X\r\nY",""], ["Sanitized","<table><tr><td>X</td><td>Y</td></tr></table>"],
    ]) {
      const getData = (format: string) => format === "text/html" ? html : plain;
      expect(fireEvent.paste(input,{ clipboardData:{ getData } })).toBe(false);
      expect(screen.getByRole("alert").textContent).toContain("跨格");
    }
    fireEvent.change(input,{ target:{ value:"x\ny" } });
    fireEvent.change(input,{ target:{ value:"A".repeat(4097) } });
    expect(onChangeField).not.toHaveBeenCalled();
    const valid = "项目".repeat(2048);
    fireEvent.change(input,{ target:{ value:valid } });
    expect(onChangeField).toHaveBeenCalledExactlyOnceWith(key,valid);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps field markers outside text inputs while editing the paragraph and the cell on both sides", () => {
    const card = setup();
    function edit(id: string, first: string, second: string) {
      fireEvent.doubleClick(card(id));
      const ui = within(card(id));
      const inputs = ui.getAllByRole("textbox") as HTMLTextAreaElement[];
      expect(inputs).toHaveLength(2);
      expect(inputs.map(i => i.value).join("")).not.toContain("\ufffc");
      fireEvent.change(inputs[0], { target: { value: first } });
      fireEvent.change(inputs[1], { target: { value: second } });
      fireEvent.click(ui.getByRole("button", { name: "完成编辑" }));
    }
    edit("body", "Before", "After");
    expect(state().document.blocks[2]).toMatchObject({
      runs: [{ text: "Before", bold: true }, marker, { text: "After" }],
    });
    edit("table", "L", "R");
    expect(state().document.blocks[1]).toMatchObject({
      headers: ["L\ufffcR"], headerRuns: [[{ text: "L" }, { text: "\ufffc", fieldRef: second }, { text: "R" }]],
    });
    act(() => state().undo());
    expect(state().document.blocks[1]).toEqual(document.blocks[1]);
  });

  it("retires a stale editor when reloading another binding with the same document and block IDs", () => {
    const card = setup();
    fireEvent.doubleClick(card("body"));
    const edit = within(card("body")).getByRole("textbox", { name: "正文 · 文字 1" });
    fireEvent.change(edit, { target: { value: "Stale draft" } });
    const replaced = "o_" + "d".repeat(32);
    const policy = nativeTemplate.writingPolicy!;
    const form = policy.form!;
    const updated = { ...form, occurrences: form.occurrences.map(o => o.occurrenceId === third
      ? { ...o, occurrenceId: replaced } : o) };
    const blocks = [...document.blocks];
    blocks[2] = { type: "paragraph", id: "body", runs: [{ text: "Fresh" }, { ...marker, fieldRef: replaced }] };
    act(() => useAppStore.setState({
      activeNativeTemplate: { ...nativeTemplate, writingPolicy: { ...policy, form: updated } },
      document: { ...document, blocks },
      odDiskRevision: "fresh",
    }));
    expect(within(card("body")).queryByRole("textbox")).toBeNull();
    expect(card("body").textContent).toContain("Fresh");
    expect(state().document.blocks).toEqual(blocks);
  });


  function repeatWriter() {
    const form = {
      definitions: nativeTemplate.writingPolicy!.form!.definitions,
      occurrences:[first,second,third].map((occurrenceId,i) => ({
        key:i === 2 ? other : key, occurrenceId,blockId:"table",cell:{ row:1,col:[1,3,4][i] },
      })),
      repeatRows:[{ blockId:"table", patternRow:1,beforeRow:2,occurrenceIds:[first,second,third] }],
    };
    const native = { ...nativeTemplate,writingPolicy:{ ...nativeTemplate.writingPolicy!,prefixIds:["table"],form } };
    const ref = (fieldRef:string) => [{ text:"\ufffc",fieldRef,bold:true }];
    const doc: DocDocument = {
      ...document,fields:{ [key]:"Original",[other]:"Example" },
      blocks:[
        { id:"table",type:"table",headers:["Item","Entry","Unit","Copy","Price"],colWidths:[2,3,1,2,2],
          rows:[["Fixed","\ufffc","","\ufffc","\ufffc"],["Subtotal","","","",""],["Total","","","",""]],
          grid:{ cells:[{ row:1,col:1,colSpan:2 },{ row:2,col:0,colSpan:5 },{ row:3,col:0,colSpan:5 }] },
          rowRuns:[
            [[{ text:"Fixed" }],ref(first),[],ref(second),ref(third)],
            [[{ text:"Subtotal" }],[],[],[],[]],[[{ text:"Total" }],[],[],[],[]],
          ] },
        { id:"body",type:"paragraph",runs:[{ text:"Body" }] },
      ],
    };
    useAppStore.setState({
      document:doc,activeFileName:"file.od",activeFileKind:"od",odDiskRevision:"disk",
      activeNativeTemplate:native,templateSnapshot:profile,effectiveStyle:profile,docOverrides:{},
      odManifest:{
        format:FIXED_FORMAT,schemaVersion:1,requiredCapabilities:["fixed-edges-v1","inline-fields-v1","repeat-rows-v1"],
        docId:doc.id,title:doc.title,updatedAt:"",templateId:profile.id,templateName:profile.name,templateHash:"profile",
      },
      selectedBlockIds:[],pendingDiff:null,undoStack:[],redoStack:[],
    });
    function Writer({ stale }: { stale?: boolean }) {
      const live = useAppStore(s => s.document);
      return <PagedPreview topSlot={<DocumentFieldsForm doc={stale ? doc : live} nativeTemplate={native}
        onChangeField={state().updateDocumentField} />} />;
    }
    const { container,rerender } = render(<Writer />);
    return { container,doc,showStale:() => rerender(<Writer stale />) };
  }

  it("shows independent new row values in the canvas and requires one decision for the entire proposal", async () => {
    const { container,doc } = repeatWriter();
    async function propose() {
      const tree = JSON.parse((await executeTool("od_tree","{}")).result);
      const result = await executeTool("od_edit",JSON.stringify({
        expectedRevision:tree.writing.revision,summary:"One decision",edits:[
          {action:"field",fieldKey:key,newText:"Linked"},
          {action:"appendRow",blockId:"table",values:[{fieldKey:key,newText:"Independent"}]},
        ],
      }));
      expect(result.isError,result.result).toBe(false);
    }
    await act(propose);
    expect(state().document).toBe(doc);
    expect(container.querySelector("[data-repeat-instance]")?.textContent).toContain("IndependentIndependent");
    expect(screen.queryByTitle("接受此修订 (Enter)")).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"全部拒绝"}));
    expect(state().document).toBe(doc);
    expect(container.querySelector("[data-repeat-instance]")).toBeNull();
    await act(propose);
    fireEvent.click(screen.getByRole("button",{name:"全部接受"}));
    expect(state().document.fields?.[key]).toBe("Linked");
    expect(screen.getAllByTestId<HTMLTextAreaElement>("document-repeat-value")[0].value).toBe("Independent");
    act(() => { state().undo(); });
    expect(state().document.blocks).toEqual(doc.blocks);
    expect(state().document.fields).toEqual(doc.fields);
  });

  it("adds independent merged rows before two totals with linked values scoped to each row", () => {
    const {container,doc,showStale} = repeatWriter();
    const add = () => fireEvent.click(screen.getByTestId("document-repeat-add"));
    const rows = () => screen.getAllByTestId("document-repeat-row");
    const inputs = (i:number) => within(rows()[i]).getAllByTestId("document-repeat-value") as HTMLTextAreaElement[];
    const fill = (i:number,col:number,value:string) => fireEvent.change(inputs(i)[col],{ target:{ value } });
    const printed = () => Array.from(container.querySelectorAll<HTMLTableRowElement>('[data-block-id="table"] tbody tr'));
    add();
    expect(inputs(0).map(el => el.value)).toEqual(["",""]);
    expect(rows()[0].textContent).toContain("姓名（1）");
    expect(rows()[0].textContent).toContain("姓名（2）");
    fill(0,0,"Alpha");
    fill(0,1,"100");
    add();
    expect(inputs(1).map(el => el.value)).toEqual(["",""]);
    fill(1,0,"Beta");
    fill(1,1,"200");
    const output = printed();
    expect(output.map(row => row.textContent)).toEqual([
      "FixedOriginalOriginalExample","FixedAlphaAlpha100","FixedBetaBeta200","Subtotal","Total",
    ]);
    expect(output[1].dataset.repeatInstance).toBe(rows()[0].dataset.rowId);
    expect(output[1].cells[1].colSpan).toBe(2);
    expect(output[3].cells[0].colSpan).toBe(5);
    expect(state().document.fields).toEqual(doc.fields);
    expect(state().odDocXml).not.toContain("FixedAlpha");
    for (let i = 0; i < 5; i++) add();
    expect(rows()).toHaveLength(1);
    expect(inputs(0).map(el => el.value)).toEqual(["",""]);
    fireEvent.click(screen.getByRole("button",{ name:"上一组" }));
    expect(rows()).toHaveLength(6);
    expect(inputs(0)[0].value).toBe("Alpha");
    expect(inputs(1)[0].value).toBe("Beta");
    showStale();
    expect(screen.getByTestId("document-repeat-add").hasAttribute("disabled")).toBe(true);
  });

  it("renders original and proposed values separately before review and clears the suggestion on rejection", () => {
    const card = setup();
    act(() => {
      const proposal = [...document.blocks];
      proposal[2] = { type: "paragraph", id: "body", runs: [{ text: "Updated" }, marker] };
      expect(state().applyAgentProposal("Revise", proposal, document.title, { [other]: "Proposed" })).toBeNull();
    });
    expect(card("body").textContent).toContain("Body");
    expect(card("body").textContent).toContain("Proposed");
    expect(screen.getByRole("textbox", { name: "姓名（2）" }).hasAttribute("disabled")).toBe(true);
    expect(state().document).toEqual(document);
    act(() => state().rejectAllDiffs());
    expect(card("body").textContent).toContain("Body");
    expect(card("body").textContent).not.toContain("Proposed");
  });
});
