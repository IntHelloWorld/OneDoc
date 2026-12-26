import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { createOneDocTools, HostToolBridge } from "../../agent-sidecar/dist/tools.js";
import { bridgeState, BUILTIN_STYLE_PRESETS, makeFileNode, resetStoreHarness, useAppStore } from "./helpers/workspaceSyncHarness.mjs";

const { executeTool } = await import("../../src/lib/agent/toolRegistry.ts");
const { multiBodyToXml } = await import("../../src/lib/odxml/multiBody.ts");
const { MULTI_BODY_FORMAT } = await import("../../src/lib/writingPolicy.ts");
const state = useAppStore.getState;
const hex = i => String(i).padStart(32, "0");
const owner = i => "r_" + hex(i);
const child = (i, j = 1) => "b_" + hex(i) + "_" + hex(j);
const fieldKey = "f_" + hex(1);
const occurrenceId = "o_" + hex(1);
const path = "C:/writing/report.od";
const profile = BUILTIN_STYLE_PRESETS[0];

function fixture() {
  const id = "doc-writing";
  const blocks = [
    { type: "heading", level: 1, id: child(1), text: "Overview" },
    { type: "paragraph", id: child(1, 2), runs: [{ text: "Same" }] },
    { type: "paragraph", id: child(2), runs: [{ text: "Fixed " }, { text: "\uFFFC", fieldRef: occurrenceId }] },
    { type: "paragraph", id: child(3), runs: [{ text: "Same" }] },
    { type: "paragraph", id: child(3, 2), runs: [{ text: "Twice Twice" }] },
  ];
  const policy = {
    version: 2, docId: id, owners: [
      { kind: "writable", id: owner(1), lineageKey: "l_" + hex(1) },
      { kind: "fixed", id: owner(2), lineageKey: "l_" + hex(2), blockIds: [child(2)] },
      { kind: "writable", id: owner(3), lineageKey: "l_" + hex(3) },
    ],
    editableFieldKeys: [fieldKey],
    form: {
      definitions: [{ key: fieldKey, label: "Name" }],
      occurrences: [{ key: fieldKey, blockId: child(2), occurrenceId }],
    },
  };
  const document = {
    id, styleProfileId: profile.id, blocks, updatedAt: "2026-01-01T00:00:00Z",
    title: "Report", fields: { [fieldKey]: "Alex" },
  };
  const key = { sessionId: "active", path, docId: id, generation: 0,
    diskRevision: "disk", writingRevision: "writing" };
  return {
    path, document, docXml: multiBodyToXml(policy, document),
    multiBody: { key, policy, dirty: false, canUndo: false, canRedo: false, selection: [] },
    diskRevision: key.diskRevision,
    manifest: {
      format: MULTI_BODY_FORMAT, schemaVersion: 1, docId: id, updatedAt: document.updatedAt, title: document.title,
      templateId: profile.id, templateName: profile.name, templateHash: "template-hash",
      requiredCapabilities: ["multi-body-v1", "inline-fields-v1"],
    },
    nativeTemplate: {
      id: profile.id, profile, name: profile.name, sourceKind: "multibody_writing",
      templateRevision: key.writingRevision, shellHash: "shell", category: "custom",
      description: "", roleMap: {}, warnings: [], fonts: [],
    },
    templateSnapshot: profile, assets: {}, warnings: [], docOverrides: {},
  };
}

let serial = 0;
const bridge = new HostToolBridge(event => {
  assert.equal(event.type, "tool_call_request");
  void executeTool(event.name, JSON.stringify(event.args)).then(outcome => {
    bridge.resolveHostResult(event.callId, outcome.result, outcome.isError);
  }, err => bridge.resolveHostResult(event.callId, JSON.stringify({ unexpected: String(err) }), true));
});
const tools = createOneDocTools(bridge);
async function call(name, args = {}, code) {
  const tool = tools.find(t => t.name === name);
  const result = await tool.execute("call-" + (++serial), args);
  const payload = JSON.parse(result.content[0].text);
  assert.equal(result.isError, !!code, JSON.stringify(payload));
  if (code) assert.equal(payload.code, code, JSON.stringify(payload));
  return payload;
}

let current;
let requests;
beforeEach(async () => {
  resetStoreHarness();
  current = fixture();
  requests = [];
  bridgeState.readOdFile = async () => structuredClone(current);
  bridgeState.multiBodySession = async request => {
    if (request.action === "close") return;
    requests.push(request);
    throw new Error("Unexpected IPC");
  };
  await state().openFileNode(makeFileNode("report.od", path, "report.od", "od"));
  assert.equal(state().document.id, current.document.id);
  assert.deepEqual(state().activeNativeTemplate.multiBody, current.multiBody);
});

// Independently specify each reviewed postimage, never manufacture it from the tool args.
function respond(change, units) {
  const next = structuredClone(current);
  const previous = current.multiBody.pending;
  const document = structuredClone(previous?.document ?? current.document);
  change(document);
  next.multiBody.key.generation++;
  next.multiBody.pending = {
    token: "proposal-" + next.multiBody.key.generation, summary: "Review", document, assets: {},
    units: [...(previous?.units ?? []), ...units],
  };
  bridgeState.multiBodySession = async request => {
    if (request.action === "close") return;
    requests.push(request);
    assert.equal(request.action, "propose");
    assert.deepEqual(request.key, current.multiBody.key);
    assert.equal(request.parentToken, previous?.token);
    current = next;
    return structuredClone(next);
  };
}

const edit = { ownerId: owner(3), blockId: child(3), oldText: "Same", newText: "Right" };
const sectionId = child(1);
const PROTECTED = "OD_PROTECTED";
const STALE = "OD_REVISION_CONFLICT";
const unnumber = read => read.content.replace(/^\d+: /gm, "");

test("one heading exposes distinct targets and searches resolved fields through the Sidecar", async () => {
  assert.equal(tools.length, 13);
  useAppStore.setState({ selectedBlockIds: [child(3)] });
  const tree = await call("od_tree");
  assert.deepEqual(tree.targets.filter(t => t.selected).map(t => t.blockId), [child(3)]);
  assert.equal(tree.sections.length, 1);
  const read = await call("od_read", { sectionId });
  assert.equal(read.docRevision, tree.docRevision);
  assert.notEqual(read.revision, read.docRevision);
  assert.deepEqual(read.targets.map(t => t.writable), [true, true, false, true, true]);
  assert.deepEqual(read.targets.map(t => t.ownerId), [1, 1, 2, 3, 3].map(owner));
  const search = await call("od_search", { query: "same" });
  assert.deepEqual(search.hits.map(h => h.blockId), [child(1, 2), child(3)]);
  assert.deepEqual(search.hits.map(h => h.sectionId), [sectionId, sectionId]);
  assert.equal((await call("od_search", { query: "Alex" })).hits[0].writable, false);
  assert.doesNotMatch(JSON.stringify([tree, read, search]), /lineageKey|sessionId|writingRevision|diskRevision|C:\/writing/);
  const target = search.hits[1];
  const line = await call("od_read", { startLine: target.line, endLine: target.line });
  assert.equal(line.targets.length, 1);
  assert.ok(unnumber(line).includes(child(3)));
  assert.equal(unnumber(await call("od_read")), current.docXml);
});

test("section edits, chained values and old section revisions retain a checked pending review", async () => {
  const read = await call("od_read", { sectionId });
  const command = { summary: "Review", sectionId, expectedRevision: read.revision, edits: [edit] };
  respond(d => { d.blocks[3].runs[0].text = "Right"; },
    [{ id: "r1", kind: "replace", ownerId: owner(3), blockIds: [child(3)] }]);
  const result = await call("od_edit", command);
  assert.equal(requests[0].operations[0].before.id, child(3));
  assert.equal(state().document.blocks[3].runs[0].text, "Same");
  const next = await call("od_read", { sectionId });
  assert.equal(next.revision, result.sectionRevision);
  assert.match(next.content, /Right/);
  await call("od_edit", command, STALE);
  respond(d => { d.fields[fieldKey] = "Robin"; },
    [{ id: "r2", kind: "field", fieldKey, blockIds: [child(2)] }]);
  await call("od_edit", { summary: "Fill", expectedRevision: result.docRevision, edits: [{ fieldKey, newText: "Robin" }] });
  assert.equal(requests[1].parentToken, "proposal-1");
  assert.equal((await call("od_search", { query: "Robin" })).hits[0].blockId, child(2));
  const pending = structuredClone(state().activeNativeTemplate.multiBody);
  await call("od_edit", { summary: "Wrong", expectedRevision: (await call("od_tree")).docRevision,
    edits: [{ ...edit, ownerId: owner(2) }] }, PROTECTED);
  assert.deepEqual(state().activeNativeTemplate.multiBody, pending);
  assert.equal(requests.length, 2);
});

test("whole and section source writes preserve locked source, memberships and the original scope", async () => {
  const read = await call("od_read");
  const xml = unnumber(read);
  const command = { summary: "Rewrite", ownerId: owner(1), expectedRevision: read.revision };
  for (const attempted of [
    xml.replaceAll("Same", "Wrong"), xml.replace("Fixed", "Wrong"), xml.replace("Alex", "Wrong"),
    xml.replace(child(1, 2), child(1, 4)), xml.replaceAll(owner(2), owner(1)), "<od-doc/>",
  ]) await call("od_write", { ...command, xml: attempted }, PROTECTED);
  assert.equal(requests.length, 0);
  respond(d => { d.blocks[1].runs[0].text = "Left"; },
    [{ id: "first", kind: "source", ownerId: owner(1), blockIds: [child(1, 2)] }]);
  await call("od_write", { ...command, xml: xml.replace("Same", "Left") });
  const section = await call("od_read", { sectionId });
  respond(d => { d.blocks[3].runs[0].text = "Right"; },
    [{ id: "second", kind: "source", ownerId: owner(3), blockIds: [child(3)] }]);
  await call("od_write", { summary: "Again", ownerId: owner(3), sectionId, expectedRevision: section.revision,
    xml: unnumber(section).replace("Same", "Right") });
  assert.equal(requests[1].operations[0].kind, "source");
  assert.ok(requests[1].operations[0].xml.includes("Fixed"));
});

test("ambiguous, overlapping, mixed, forged, cross-section and stale operations never reach native replay", async () => {
  const { docRevision } = await call("od_tree");
  const command = { summary: "Review", expectedRevision: docRevision };
  const fixed = { ownerId: owner(2), blockId: child(2), oldText: "Fixed", newText: "Writable" };
  for (const invalid of [
    [edit, fixed], [edit, edit], [edit, { ...edit, ownerId: owner(1) }], [{ oldText: "Same", newText: "All" }],
    [{ ...edit, blockId: child(3, 2), oldText: "Twice" }], [{ ...edit, startLine: 1 }],
    [{ ...edit, newText: "Right</p>\n<p>Split" }], [{ fieldKey, newText: "Name", ownerId: owner(2) }],
    [{ ...edit, extra: 1 }], [edit, { fieldKey: "fake", newText: "X" }], [{ ...edit, newText: null }],
  ]) await call("od_edit", { ...command, edits: invalid }, PROTECTED);
  const other = await call("od_read", { sectionId: child(1, 2) });
  await call("od_edit", { ...command, sectionId: child(1, 2), expectedRevision: other.revision, edits: [edit] }, PROTECTED);
  await call("od_edit", { summary: "No revision", edits: [edit] }, STALE);
  useAppStore.setState({ activeFileKind: "welcome", activeNativeTemplate: null, odManifest: null });
  await call("od_edit", { ...command, edits: [edit] }, STALE);
  assert.equal(requests.length, 0);
});

test("absolute line ranges and adjacent block edits produce one scoped proposal", async () => {
  const read = await call("od_read");
  const target = read.targets[3];
  const line = unnumber(read).split("\n")[target.startLine - 1];
  respond(d => {
    d.blocks[3].runs[0].text = "Right";
    d.blocks[4].runs[0].text = "Also";
  }, [
    { id: "r1", kind: "replace", ownerId: owner(3), blockIds: [child(3)] },
    { id: "r2", kind: "replace", ownerId: owner(3), blockIds: [child(3, 2)] },
  ]);
  await call("od_edit", { summary: "Review", expectedRevision: read.docRevision, edits: [
    { ...edit, startLine: target.startLine, oldText: line, newText: line.replace("Same", "Right") },
    { ...edit, blockId: child(3, 2), oldText: "Twice Twice", newText: "Also" },
  ] });
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].operations.map(op => op.before.id), [child(3), child(3, 2)]);
});

test("two edits cannot both claim the same blank code line", async () => {
  const code = { type: "code_block", id: child(3, 2), code: "a\n\nb" };
  current.document.blocks[4] = code;
  current.docXml = multiBodyToXml(current.multiBody.policy, current.document);
  useAppStore.setState({ document: structuredClone(current.document), odDocXml: current.docXml });
  const read = await call("od_read");
  const target = read.targets[4];
  const line = { ownerId: target.ownerId, blockId: target.blockId, startLine: target.startLine + 1, newText: "X" };
  const command = { summary: "Change blank line", expectedRevision: read.revision };
  await call("od_edit", { ...command, edits: [line, { ...line, newText: "Y" }] }, PROTECTED);
  assert.equal(requests.length, 0);
  respond(d => { d.blocks[4].code = "a\nX\nb"; },
    [{ id: "r1", kind: "replace", ownerId: owner(3), blockIds: [child(3, 2)] }]);
  await call("od_edit", { ...command, edits: [line] });
  assert.equal(requests[0].operations[0].after.code, "a\nX\nb");
});
