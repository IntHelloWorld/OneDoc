import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { createSidecarRuntime } from "../../agent-sidecar/dist/runtime.js";
import { bridgeState, BUILTIN_STYLE_PRESETS, makeFileNode, resetStoreHarness, useAppStore } from "./helpers/workspaceSyncHarness.mjs";

const { executeTool } = await import("../../src/lib/agent/toolRegistry.ts");
const { blocksToOdXml } = await import("../../src/lib/odxml/index.ts");
const { writingRevision } = await import("../../src/lib/writingPolicy.ts");
const state = useAppStore.getState;
const key = "f_" + "a".repeat(32);
const details = "f_" + "b".repeat(32);
const occurrence = i => "o_" + String(i).repeat(32);
const marker = i => ({ text:"\ufffc",fieldRef:occurrence(i) });
const path = "C:/writing/report.od";
const node = makeFileNode("report.od", path, "report.od", "od");
const privateText = "PRIVATE_PROOF";
const stale = "OD_REVISION_CONFLICT";
const blocked = "OD_PROTECTED";

function fixture() {
  const id = "doc";
  const profile = { ...BUILTIN_STYLE_PRESETS[0], id:"report", tableLayouts:[
    { id:"narrow",name:"Narrow",columnTwips:[800,1200],reuse:{columns:2,bodyRows:1} },
    { id:"wide",name:"Wide",widthTwips:0,reuse:{columns:2,bodyRows:1,runs:[{row:0,col:0,bold:true}]} },
    { id:"internal-format",name:privateText,widthTwips:0 },
  ] };
  const table = {
    id:"form",type:"table",headers:["Fixed","Details"],rows:[["\ufffc","Note\n\ufffc"],["Total",""]],
    rowRuns:[[[marker(1)],[{text:"Note\n"},marker(2)]],[[{text:"Total"}],[]]],
    grid:{cells:[{row:1,col:1,paragraphs:true},{row:2,col:0,colSpan:2}]},
  };
  const blocks = [table,{id:"body",type:"paragraph",runs:[{text:"Body"}]},
    {id:"tail",type:"paragraph",runs:[marker(3)]}];
  const policy = {
    version:1,docId:id,prefixIds:["form"],suffixIds:["tail"],editableFieldKeys:[key,details],
    form:{definitions:[{key,label:"Name"},{key:details,label:"Name"}],occurrences:[
      {key,blockId:"form",cell:{row:1,col:0},occurrenceId:occurrence(1)},
      {key:details,blockId:"form",cell:{row:1,col:1},occurrenceId:occurrence(2)},
      {key,blockId:"tail",occurrenceId:occurrence(3)},
    ],repeatRows:[{blockId:"form",patternRow:1,beforeRow:2,occurrenceIds:[occurrence(1),occurrence(2)]}]},
  };
  const document = { id,styleProfileId:profile.id,blocks,updatedAt:"2026-12-01T00:00:00Z",title:"Report",fields:{[key]:"Initial"} };
  return {
    path,document,docXml:blocksToOdXml(blocks,{fields:document.fields}),diskRevision:"disk",
    manifest:{format:"onedoc-protected-document",schemaVersion:1,docId:id,title:document.title,templateId:profile.id,
      templateName:profile.name,templateHash:"template",updatedAt:document.updatedAt,
      requiredCapabilities:["fixed-edges-v1","inline-fields-v1","repeat-rows-v1"]},
    nativeTemplate:{id:profile.id,profile,name:profile.name,sourceKind:"protected_writing",writingPolicy:policy,
      templateRevision:"template",shellHash:"shell",category:"custom",description:privateText,
      warnings:[privateText],roleMap:{},fonts:[]},
    templateSnapshot:profile,assets:{},warnings:[],docOverrides:{},
  };
}

beforeEach(async () => {
  resetStoreHarness();
  bridgeState.readOdFile = async () => fixture();
  await state().openFileNode(node);
  useAppStore.setState({autoSaveEnabled:false,selectedBlockIds:[privateText,"body"]});
  assert.equal(state().document.id,"doc");
});

async function call(name,args={},code) {
  const outcome = await executeTool(name,JSON.stringify(args));
  assert.ok(!outcome.result.includes(privateText));
  const result = JSON.parse(outcome.result);
  assert.equal(outcome.isError,!!code,JSON.stringify(result).slice(0,400));
  if (code) assert.equal(result.code,code);
  return result;
}
const field = (fieldKey,newText) => ({action:"field",fieldKey,newText});
const append = {action:"appendRow",blockId:"form",values:[{fieldKey:key,newText:"Fresh"}]};
const table = {action:"newTable",afterBlockId:"body",layoutId:"wide",
  headers:["A","B","C"],rows:[["X","Y","Z"]],caption:"Results"};
const request = (expectedRevision,edits) => ({summary:"Review together",expectedRevision,edits});
const current = async () => (await call("od_tree")).writing.revision;
const instances = () => state().document.blocks[0].grid.repeatRows;
const long = "字".repeat(4096);

test("Pi runtime and real frontend propose one atomic field, row and table review with no external provider", async () => {
  const before = state().document;
  const replies = [];
  let turn = 0;
  const runtime = createSidecarRuntime({
    streamFnFactory: () => () => {
      const action = turn === 0 ? ["od_tree",{}] : turn === 1 ? ["od_edit", request(replies[0].writing.revision,
        [field(key,"Linked"),field(details,long),append,{action:"appendRow",blockId:"form"},table])] : undefined;
      const message = {
        role:"assistant",timestamp:Date.now(),stopReason:action ? "toolUse" : "stop",
        content:action ? [{type:"toolCall",id:"step-"+turn,name:action[0],arguments:action[1]}] : [{type:"text",text:"Review"}],
      };
      turn++;
      return { async result(){return message;}, async *[Symbol.asyncIterator](){yield {type:"done",message};} };
    },
    emit(event) {
      if (event.type !== "tool_call_request") return;
      void executeTool(event.name,JSON.stringify(event.args)).then(outcome => {
        replies.push(JSON.parse(outcome.result));
        return runtime.dispatchRaw({type:"tool_call_result",callId:event.callId,...outcome});
      });
    },
  });
  await runtime.agent.prompt("Propose a form and a table");
  assert.equal(replies.length,2);
  assert.ok(!JSON.stringify(replies).includes(privateText));
  const view = replies[0].writing;
  assert.deepEqual(view.fields.map(f => f.label),["Name（1）","Name（2）"]);
  assert.equal(view.fields[0].occurrences.length,2);
  assert.deepEqual(view.targets.filter(t=>t.canInsertAfter).map(t=>t.blockId),["body"]);
  assert.deepEqual(view.tableLayouts.map(l=>l.layoutId),["narrow","wide"]);
  assert.deepEqual(view.rowPatterns[0].fieldKeys,[key,details]);
  assert.ok(view.builtInStyles.includes("h1"));
  assert.equal(replies[1].ok,true);
  assert.equal(state().document,before);
  const pending = state().pendingDiff;
  assert.equal(pending.writingBatch,true);
  const changed = pending.entries.find(e => e.kind === "modified");
  state().acceptDiffEntry(changed.key);
  state().rejectDiffEntry(changed.key);
  assert.equal(state().pendingDiff,pending);
  assert.equal(state().document,before);
  await call("od_write",{summary:"Overwrite",xml:"<p>Overwrite</p>",expectedRevision:replies[0].docRevision},stale);
  state().acceptAllDiffs();
  assert.equal(state().pendingDiff,null,state().toast?.text);
  const edited = state().document;
  assert.equal(edited.fields[key],"Linked");
  assert.equal(edited.fields[details],long);
  assert.deepEqual(instances().map(r=>r.values),[{[key]:"Fresh"},{}]);
  assert.equal(new Set(instances().map(r=>r.id)).size,2);
  assert.deepEqual(edited.blocks[0].rows,before.blocks[0].rows);
  assert.equal(edited.blocks[2].grid.layoutRef,"wide");
  assert.equal(edited.blocks[2].headerRuns[0][0].bold,true);
  assert.deepEqual(edited.blocks[3],before.blocks[2]);
  state().undo();
  assert.deepEqual(state().document.blocks,before.blocks);
  state().redo();
  assert.deepEqual(state().document.blocks,edited.blocks);
  const reopened = {...fixture(),document:structuredClone(edited),diskRevision:"saved",
    docXml:blocksToOdXml(edited.blocks,{fields:edited.fields})};
  bridgeState.writeOdFile = async (_path,doc) => {
    assert.deepEqual(doc.blocks,edited.blocks);
    return {...reopened,writingTemplate:reopened.nativeTemplate,assetsRemoved:0,assetsWritten:0};
  };
  assert.equal(await state().saveActiveFile(),true,state().toast?.text);
  assert.equal(state().odDiskRevision,"saved");
  bridgeState.readOdFile = async () => structuredClone(reopened);
  await state().openFileNode(node);
  assert.deepEqual(instances(),edited.blocks[0].grid.repeatRows);
  const { rowIds } = (await call("od_tree")).writing.rowPatterns[0];
  const row = {action:"rowValue",blockId:"form",rowId:rowIds[0],fieldKey:key,newText:"Changed"};
  await call("od_edit",request(await current(),[row]));
  state().acceptAllDiffs();
  assert.equal(instances()[0].values[key],"Changed");
  assert.deepEqual(instances()[1].values,{});
});

test("a native save that sorts row value keys preserves only the reviewed undo and redo", async () => {
  const before = state().document.blocks;
  const values = [{fieldKey:details,newText:"Details"},...append.values];
  await call("od_edit",request(await current(),[{...append,values}]));
  state().acceptAllDiffs();
  const accepted = structuredClone(state().document.blocks);
  assert.deepEqual(Object.keys(instances()[0].values),[details,key]);
  bridgeState.writeOdFile = async (_path,doc) => {
    // Native BTreeMap order differs from the input order. Disk XML omits
    // protected IDs so the Store installs the returned document on save.
    const document = structuredClone(doc);
    const row = document.blocks[0].grid.repeatRows[0];
    row.values = {[key]:row.values[key],[details]:row.values[details]};
    const saved = fixture();
    return {...saved,document,docXml:blocksToOdXml(document.blocks,{fields:document.fields}),
      diskRevision:"sorted",writingTemplate:saved.nativeTemplate,assetsRemoved:0,assetsWritten:0};
  };
  assert.equal(await state().saveActiveFile(),true,state().toast?.text);
  assert.deepEqual(Object.keys(instances()[0].values),[key,details]);
  state().undo();
  assert.deepEqual(state().document.blocks,before,state().toast?.text);
  state().redo();
  assert.deepEqual(state().document.blocks,accepted,state().toast?.text);
  state().undo();
  state().redoStack.at(-1).blocks[0].grid.repeatRows[0].values[details] = "Forged";
  state().redo();
  assert.deepEqual(state().document.blocks,before);
});

test("rejects ambiguous, stale, protected and mixed edits atomically without echoing identifiers", async () => {
  const revision = await current();
  const before = state().document;
  for (const bad of [
    field("Name","Wrong"),field(privateText,"Wrong"),field(key,"Duplicate"),field(details,"x\ny"),
    field(details,long+"x"),{...append,values:[{fieldKey:details,newText:null}]},
    {...append,values:[...append.values,...append.values]},{...append,rowId:privateText},
    {...append,blockId:"tail"},{...table,afterBlockId:"tail"},{...table,layoutId:"internal-format"},
    {...table,layoutId:"narrow"},{...table,rows:[["too short"]]},{...table,grid:{}},
    {action:"rowValue",blockId:"form",fieldKey:key,rowId:privateText,newText:"X"},
    {oldText:"Body",newText:"Prohibited mixed XML"},{...field(details,"X"),startLine:1},
  ]) {
    await call("od_edit",request(revision,[field(key,"Good"),bad]),blocked);
    assert.equal(state().pendingDiff,null);
    assert.equal(state().document,before);
  }
  await call("od_edit",request(revision,[append]));
  state().rejectAllDiffs();
  assert.equal(state().document,before);
  await call("od_edit",request(revision,[append]),stale);
  await call("od_edit",request(await current(),[append]));
  state().pendingDiff.proposedBlocks[0].grid.repeatRows[0].values[key] = "Forged";
  state().acceptAllDiffs();
  assert.equal(state().document,before);
  state().rejectAllDiffs();
  await call("od_edit",request(await current(),[table]));
  useAppStore.setState({styleVersion:state().styleVersion+1});
  state().acceptAllDiffs();
  assert.equal(state().document,before);
  state().rejectAllDiffs();
  assert.equal(state().undoStack.length,0);
  await call("inspect_style_profile");
  await call("od_read");
  await call("od_search",{query:"Total"});
});

test("keeps raw XML, generic proposals and review replays from acquiring row authority", async () => {
  assert.equal(state().editRepeatRow(writingRevision(state()),{type:"append",blockId:"form"}),true);
  const rowId = instances()[0].id;
  const {docRevision} = await call("od_tree");
  await call("od_edit",{summary:"Forge",edits:[{oldText:rowId,newText:"r_"+"b".repeat(32)}],
    expectedRevision:docRevision},blocked);
  await call("od_write",{summary:"Forge",xml:state().odDocXml.replace(rowId,"r_"+"c".repeat(32)),
    expectedRevision:docRevision},blocked);
  const changed = structuredClone(state().document.blocks);
  changed[0].grid.repeatRows[0].values[key] = "Forged";
  assert.match(state().applyAgentProposal("Raw",changed),/OD_PROTECTED/);
  assert.equal(state().pendingDiff,null);
  const before = state().document;
  await call("od_edit",request(await current(),[append]));
  useAppStore.setState({pendingDiff:structuredClone(state().pendingDiff)});
  state().acceptAllDiffs();
  assert.equal(state().document,before);
});

test("detached unprotected writing permits fresh tables but never imports a master or its fields", async () => {
  const source = fixture();
  const template = source.nativeTemplate;
  delete template.writingPolicy;
  const document = { ...source.document,blocks:[source.document.blocks[1]],fields:undefined };
  useAppStore.setState({document,activeNativeTemplate:{...template,sourceKind:"direct_writing"},
    odManifest:null,odDocXml:blocksToOdXml(document.blocks)});
  const view = (await call("od_tree")).writing;
  assert.deepEqual(view.fields,[]);
  assert.deepEqual(view.rowPatterns,[]);
  await call("od_edit",request(view.revision,[field(key,"No")]),blocked);
  await call("od_edit",request(view.revision,[table]));
  const proposed = state().pendingDiff.proposedBlocks;
  state().rejectAllDiffs();
  assert.equal(state().document,document);
  assert.match(state().applyAgentProposal("Bypass",proposed),/OD_PROTECTED/);
  await call("od_write",{summary:"Bypass",xml:blocksToOdXml(proposed)},blocked);
  await call("od_edit",request(await current(),[table]));
  state().acceptAllDiffs();
  assert.equal(state().document.blocks[1].grid.layoutRef,"wide");
  useAppStore.setState({styleStudioOpen:true});
  await call("od_tree",{},blocked);
  await call("inspect_style_profile",{},blocked);
});
