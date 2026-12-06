import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createProvider } from "@earendil-works/pi-ai";
import * as openAICompletionsApi from "@earendil-works/pi-ai/api/openai-completions";

export function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * Creates an isolated temporary directory and binds `PI_CODING_AGENT_DIR`
 * for the duration of `fn`, restoring prior env and removing files afterward.
 */
export async function withIsolatedAuthDir(prefix, fn) {
  const dir = makeTempDir(prefix);
  const authPath = path.join(dir, "auth.json");
  const prevDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  try {
    return await fn({ dir, authPath });
  } finally {
    if (prevDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function withEnv(overrides, fn) {
  const previous = new Map();
  for (const [k, v] of Object.entries(overrides)) {
    previous.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [k, v] of previous.entries()) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
}

export function startLoopbackServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((res) => server.close(() => res())),
      });
    });
  });
}

export async function readRequestText(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf-8");
}

export function writeOpenAiTextSse(res, id, model, text) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write(
    `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [
        {
          index: 0,
          delta: { role: "assistant", content: text },
          finish_reason: null,
        },
      ],
    })}\n\n`
  );
  res.write(
    `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    })}\n\n`
  );
  res.write("data: [DONE]\n\n");
  res.end();
}

export function writeOpenAiToolCallSse(
  res,
  id,
  model,
  { callId, name, argumentsJson }
) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write(
    `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: callId,
                type: "function",
                function: { name, arguments: argumentsJson },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    })}\n\n`
  );
  res.write(
    `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
    })}\n\n`
  );
  res.write("data: [DONE]\n\n");
  res.end();
}

export function writeAnthropicTextSse(res, id, model, text) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write(
    `event: message_start\ndata: ${JSON.stringify({
      type: "message_start",
      message: {
        id,
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 5, output_tokens: 1 },
      },
    })}\n\n`
  );
  res.write(
    `event: content_block_start\ndata: ${JSON.stringify({
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    })}\n\n`
  );
  res.write(
    `event: content_block_delta\ndata: ${JSON.stringify({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text },
    })}\n\n`
  );
  res.write(
    `event: content_block_stop\ndata: ${JSON.stringify({
      type: "content_block_stop",
      index: 0,
    })}\n\n`
  );
  res.write(
    `event: message_delta\ndata: ${JSON.stringify({
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 2 },
    })}\n\n`
  );
  res.write(`event: message_stop\ndata: {"type":"message_stop"}\n\n`);
  res.end();
}

export function registerBuiltinLoopbackProvider(
  registries,
  { providerId, providerName, baseUrl, apiKey, modelId, modelName }
) {
  const rawModel = {
    id: modelId,
    name: modelName,
    api: "openai-completions",
    provider: providerId,
    baseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 4096,
  };

  registries.apiKeyModels.setProvider(
    createProvider({
      id: providerId,
      name: providerName,
      baseUrl,
      auth: {
        apiKey: {
          name: "Builtin API key",
          resolve: async () => ({
            auth: { apiKey },
            source: "Builtin loopback test",
          }),
        },
      },
      models: [rawModel],
      api: {
        stream: openAICompletionsApi.stream,
        streamSimple: openAICompletionsApi.streamSimple,
      },
    })
  );
  return rawModel;
}
