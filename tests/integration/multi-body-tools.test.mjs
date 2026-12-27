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
async function open(payload) {
  resetStoreHarness();
  current = payload;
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
}

beforeEach(() => open(fixture()));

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
  assert.deepEqual(tree.sections[0].blockIds, current.document.blocks.map(b => b.id));
  assert.deepEqual(tree.targets.map(t => t.blockId), tree.sections[0].blockIds);
  assert.equal(tree.omittedTargetCount, undefined);
  assert.equal(tree.od_edit, undefined);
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
  assert.equal(line.od_edit, undefined);
  assert.ok(unnumber(line).includes(child(3)));
  assert.equal(unnumber(await call("od_read")), current.docXml);
});

const cellKey = "f_" + hex(2);
function nativeReport() {
  const payload = fixture();
  const { document, multiBody: { policy } } = payload;
  const cell = { key: cellKey, blockId: child(2, 2), occurrenceId: "o_" + hex(2), cell: { row: 0, col: 1 } };
  const table = {
    type: "table", id: cell.blockId, grid: {}, headers: [], rows: [["City", "\uFFFC"]],
    rowRuns: [[[{ text: "City" }], [{ text: "\uFFFC", fieldRef: cell.occurrenceId }]]],
  };
  const fixed = n => Array.from({ length: 98 }, (_, i) => ({
    type: "paragraph", id: child(n, i + 3), runs: [{ text: "Instruction " + n + "/" + i }],
  }));
  const spans = [
    fixed(0), [{ type: "paragraph", id: child(1), align: "center", runs: [] }],
    [document.blocks[2], table, ...fixed(2)],
    [{ type: "paragraph", id: child(3), indent: true, runs: [] }], fixed(4),
  ];
  document.blocks = spans.flat();
  policy.owners = spans.map((blocks, i) => ({
    id: owner(i), lineageKey: "l_" + hex(i),
    ...(i % 2 ? { kind: "writable" } : { kind: "fixed", blockIds: blocks.map(b => b.id) }),
  }));
  policy.editableFieldKeys.push(cellKey);
  policy.form.definitions.push({ key: cellKey, label: "City" });
  policy.form.occurrences.push(cell);
  payload.docXml = multiBodyToXml(policy, document);
  payload.manifest.schemaVersion = 2;
  payload.manifest.requiredCapabilities.splice(1, 0, "native-regions-v1");
  payload.nativeTemplate.slotMeta = { kind: "bodyTag", hasPrefix: true, hasSuffix: true, slotSectionIndex: 0 };
  return payload;
}

test("native report discovery avoids repeating fixed identities and preserves exact local edits", async t => {
  await open(nativeReport());
  const selected = child(4, 3);
  useAppStore.setState({ selectedBlockIds: [selected] });
  const tree = await call("od_tree");
  assert.equal(tree.blockCount, 298);
  const bytes = Buffer.byteLength(JSON.stringify(tree));
  t.diagnostic(`Synthetic discovery response: ${bytes} bytes`);
  assert.ok(bytes < 8192, `Discovery returned ${bytes} bytes`);
  assert.equal(tree.omittedTargetCount, 293);
  assert.match(tree.targetScope, /od_read/);
  assert.match(tree.targetScope, /固定内容不能修改或删除.*说明限制并停止.*不得改写别处/);
  assert.deepEqual(tree.targets.map(t => t.blockId), [child(1), child(2), child(2, 2), child(3), selected]);
  assert.deepEqual(tree.targets.filter(t => t.selected).map(t => t.writable), [false]);
  assert.ok(tree.sections.length && tree.sections.every(s => !Object.hasOwn(s, "blockIds")));
  assert.ok(!JSON.stringify(tree).includes(child(0, 3)));
  const writable = tree.targets.filter(t => t.writable);
  assert.deepEqual(writable.map(t => [t.writingRegion, t.emptyParagraph]), [
    ["第 1 处可写正文", true], ["第 2 处可写正文", true],
  ]);
  assert.deepEqual(tree.fields.map(f => [f.label, f.fieldKey, f.value]), [["Name", fieldKey, "Alex"], ["City", cellKey, undefined]]);
  assert.deepEqual(tree.fields[1].locations, [{ blockId: child(2, 2), cell: { row: 0, col: 1 } }]);

  // Fields are authorized by the tree alone. Changing their host text is never authorized.
  const command = structuredClone(tree.od_edit);
  assert.equal(command.expectedRevision, tree.docRevision);
  assert.deepEqual(command.edits.map(e => e.fieldKey), [fieldKey, cellKey]);
  command.edits[0].newText = "Robin";
  command.edits[1].newText = "Paris";
  const { expectedRevision, ...incomplete } = command;
  const missing = await call("od_edit", incomplete, STALE);
  assert.match(missing.error, /expectedRevision.*od_tree.*od_read/);
  const wrong = await call("od_edit", {
    ...command, edits: command.edits.map(e => ({ ...e, action: "field" })),
  }, PROTECTED);
  assert.match(wrong.error, /action/);
  const host = tree.targets.find(t => t.blockId === child(2));
  await call("od_edit", { ...command, edits: [...command.edits, {
    ownerId: host.ownerId, blockId: host.blockId, oldText: "Fixed", newText: "Wrong",
  }] }, PROTECTED);
  assert.equal(requests.length, 0);
  respond(d => { d.fields = { [fieldKey]: "Robin", [cellKey]: "Paris" }; }, [
    { id: "name", kind: "field", fieldKey, blockIds: [child(2)] },
    { id: "city", kind: "field", fieldKey: cellKey, blockIds: [child(2, 2)] },
  ]);
  const fill = await call("od_edit", command);
  assert.deepEqual(requests[0].operations, [
    { kind: "field", fieldKey, before: "Alex", after: "Robin" },
    { kind: "field", fieldKey: cellKey, after: "Paris" },
  ]);
  const stale = await call("od_edit", command, STALE);
  assert.match(stale.error, /过期.*expectedRevision/);
  assert.match(stale.error, /不得覆盖.*人工改动.*先征询用户.*不要自动重试/);
  assert.equal(requests.length, 1);
  const next = await call("od_tree");
  assert.equal(next.docRevision, fill.docRevision);
  assert.notEqual(next.docRevision, tree.docRevision);
  assert.deepEqual(next.fields.map(f => f.value), ["Robin", "Paris"]);
  const edits = [];
  for (const { blockId, ownerId, startLine, endLine, writingRegion } of next.targets.filter(t => t.writable)) {
    const slice = await call("od_read", { startLine, endLine });
    assert.equal(slice.docRevision, next.docRevision);
    assert.deepEqual(slice.targets.map(t => t.blockId), [blockId]);
    assert.ok(unnumber(slice).endsWith("</p>"));
    assert.ok(slice.editHint.startsWith(writingRegion));
    assert.equal(slice.od_edit.expectedRevision, next.docRevision);
    assert.equal(slice.od_edit.edits.length, 1);
    const item = slice.od_edit.edits[0];
    assert.deepEqual([item.ownerId, item.blockId, item.oldText], [ownerId, blockId, "</p>"]);
    item.newText = item.newText.replace("【待写正文】", writingRegion === "第 1 处可写正文" ? "A &amp; B" : "Other");
    edits.push(item);
  }
  respond(d => {
    d.blocks[98].runs = [{ text: "A & B" }];
    d.blocks[199].runs = [{ text: "Other" }];
  }, [
    { id: "first", kind: "replace", ownerId: owner(1), blockIds: [child(1)] },
    { id: "second", kind: "replace", ownerId: owner(3), blockIds: [child(3)] },
  ]);
  await call("od_edit", { summary: "Draft", expectedRevision: next.docRevision, edits });
  assert.equal(requests[1].parentToken, "proposal-1");
  assert.deepEqual(requests[1].operations.map(op => op.after), [
    { type: "paragraph", id: child(1), align: "center", runs: [{ text: "A & B" }] },
    { type: "paragraph", id: child(3), indent: true, runs: [{ text: "Other" }] },
  ]);
  const pending = await call("od_tree");
  assert.equal(pending.hasPendingDiff, true);
  assert.ok(pending.targets.every(t => !t.emptyParagraph));
  assert.deepEqual(state().document.fields, { [fieldKey]: "Alex" });
  assert.deepEqual(state().document.blocks[98].runs, []);
  const plain = await call("od_read", { sectionId: child(3) });
  assert.equal(plain.sectionId, child(3));
  assert.equal(plain.od_edit.sectionId, undefined);
  assert.equal(plain.od_edit.expectedRevision, plain.docRevision);
  assert.notEqual(plain.revision, plain.docRevision);
  assert.equal(plain.od_edit.edits[0].oldText, "Other</p>");
  const escaped = await call("od_read", { sectionId: child(1) });
  assert.ok(!JSON.stringify(escaped.od_edit).includes("A &"));

  const { hits } = await call("od_search", { query: "Instruction 0/0" });
  assert.equal(hits[0].blockId, child(0, 3));
  assert.equal(hits[0].writable, false);
  const fixed = await call("od_read", { sectionId: hits[0].blockId });
  assert.match(fixed.content, /Instruction 0\/0/);
  assert.equal(fixed.od_edit, undefined);
  assert.notEqual(fixed.revision, pending.docRevision);
  const full = await call("od_read");
  assert.equal(full.od_edit, undefined);
  assert.equal(full.targets.length, 298);
  assert.equal(unnumber(full), multiBodyToXml(current.multiBody.policy, current.multiBody.pending.document));
});

test("a native paragraph example uses the document revision even after a block read", async () => {
  await open(nativeReport());
  const sectionId = child(1);
  const read = await call("od_read", { sectionId });
  const lines = await call("od_read", { startLine: read.startLine, endLine: read.endLine });
  assert.deepEqual(read.od_edit, lines.od_edit);
  assert.match(read.editHint, /docRevision，不传 sectionId/);
  const draft = read.od_edit;
  draft.edits[0].newText = "First</p>";
  await call("od_edit", { ...draft, expectedRevision: read.revision }, STALE);
  await call("od_edit", { ...draft, sectionId }, STALE);
  assert.equal(requests.length, 0);

  respond(d => { d.blocks[98].runs = [{ text: "First" }]; },
    [{ id: "first", kind: "replace", ownerId: owner(1), blockIds: [sectionId] }]);
  await call("od_edit", draft);
  const other = await call("od_read", { sectionId: child(3) });
  other.od_edit.edits[0].newText = "Second</p>";
  respond(d => { d.blocks[199].runs = [{ text: "Second" }]; },
    [{ id: "second", kind: "replace", ownerId: owner(3), blockIds: [child(3)] }]);
  const scoped = await call("od_edit", { ...other.od_edit, sectionId: other.sectionId, expectedRevision: other.revision });
  assert.equal(scoped.sectionRevision, (await call("od_read", { sectionId: child(3) })).revision);
  assert.deepEqual(requests.map(req => req.operations[0].before.id), [child(1), child(3)]);
});

test("native paragraph examples never duplicate long text or suggest erasing formatting", async () => {
  const payload = nativeReport();
  payload.document.blocks[98].runs = [{ text: "Long".repeat(100) }];
  payload.document.blocks[199].runs = [{ text: "Bold", bold: true }];
  payload.docXml = multiBodyToXml(payload.multiBody.policy, payload.document);
  await open(payload);
  for (const sectionId of [child(1), child(3)]) {
    const { content, od_edit } = await call("od_read", { sectionId });
    assert.match(content, /Long|Bold/);
    assert.equal(od_edit.edits[0].blockId, sectionId);
    assert.doesNotMatch(JSON.stringify(od_edit), /Long|Bold|<\/p>/);
  }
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
