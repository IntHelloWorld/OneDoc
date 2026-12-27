import assert from "node:assert/strict";
import test from "node:test";
import { compactAgentTranscript } from "../../dist/sessionCompaction.js";

const privateData = "PRIVATE_MASTER_MARKER";
const discovery = (multiBody) => ({
  role: "toolResult", toolName: "od_read", toolCallId: "call", timestamp: 3,
  content: [{ type: "text", text: JSON.stringify({ multiBody, content: privateData }) }],
});

async function summarize(systemPrompt, multiBody, result = discovery(multiBody)) {
  const messages = [
    { role: "system", content: systemPrompt, timestamp: 0 },
    { role: "user", content: "Draft a plan", timestamp: 1 },
    { role: "assistant", content: [{
      type: "toolCall", name: "od_read", id: "call", arguments: { sectionId: "OLD_ID" },
    }], timestamp: 2 },
    result,
    { role: "assistant", content: [{ type: "text", text: "Done" }], timestamp: 4 },
    { role: "user", content: "Continue", timestamp: 5 },
  ];
  let context;
  const { compactedMessages, removedCount } = await compactAgentTranscript({
    messages, keepRecent: 1, model: {},
    streamFn: async (_model, request) => {
      context = request;
      return { result: async () => ({ content: [{ type: "text", text: "Summary" }], stopReason: "stop" }) };
    },
  });
  assert.equal(removedCount, 4);
  assert.equal(compactedMessages[0], messages[0]);
  assert.equal(compactedMessages.at(-1), messages.at(-1));
  assert.match(context.messages[0].content, /Draft a plan/);
  assert.doesNotMatch(context.messages[0].content, /OLD_ID/);
  return context;
}

test("multi-body summaries omit historical tool results both during a turn and after session reload", async () => {
  for (const [prompt, multiBody] of [["[multi-body-v1]\nWrite", false], ["Default", true]]) {
    const ctx = await summarize(prompt, multiBody);
    assert.ok(!JSON.stringify(ctx).includes(privateData));
    assert.match(ctx.systemPrompt, /od_tree.*fields.*docRevision.*局部 od_read.*expectedRevision/);
  }
});

test("ordinary summaries still carry reference material from tool results", async () => {
  const ctx = await summarize("Default", false);
  assert.ok(ctx.messages[0].content.includes(privateData));
  assert.doesNotMatch(ctx.systemPrompt, /expectedRevision/);
});

test("direct writing compaction omits prior outputs and refreshes permissions after reload", async () => {
  for (const ctx of [
    await summarize("[direct-writing-v1]\nWrite",false),
    await summarize("Reload",false,{ ...discovery(false), toolName:"od_tree",
      content:[{ type:"text",text:JSON.stringify({ writing:{revision:"OLD_ID"},content:privateData }) }] }),
  ]) {
    assert.doesNotMatch(JSON.stringify(ctx),/PRIVATE_MASTER_MARKER|OLD_ID/);
    assert.match(ctx.systemPrompt,/od_tree.*writing\.revision/);
  }
});
