import { type StreamFn } from "@earendil-works/pi-agent-core";
import {
  createModels,
  createProvider,
  type CredentialStore,
  type Model,
} from "@earendil-works/pi-ai";
import * as completions from "@earendil-works/pi-ai/api/openai-completions";
import { approvedBase, isRecord, MODEL, type PiCode } from "./protocol.js";
import { containsKey, inspectResponse, ProviderFailure, type RawCall, type Usage } from "./response.js";
import { toolsForScope, type PiScope } from "./tools.js";

const MAX_REQUEST = 64 * 1024;
export const CHECK_TIMEOUT = 45_000;
export const RUN_TIMEOUT = 180_000;
export const MAX_TURNS = 8;
export const CHECK_SYSTEM = "You are a connectivity check assistant. Reply only with OK.";
export const CHECK_PROMPT = "Reply with OK";

type Profile = Readonly<{ base: string; model: string; key: string }>;

// Capture the operator binding once. No request or later environment mutation
// may change a live model, destination, credential or transport.
export function readProfile(env: NodeJS.ProcessEnv): Profile | PiCode {
  const key = env.OPENAI_API_KEY;
  if (!key || key === "ollama" || !/^[!-~]{1,4096}$/.test(key)) return "NO_KEY";
  const base = env.ONEDOC_NEXT_PI_BASE_URL;
  const model = env.ONEDOC_NEXT_PI_MODEL;
  if (!base || !approvedBase(base) || model !== MODEL) return "PROFILE";
  if (base.includes(key) || model.includes(key)) return "ECHO";
  const routes = /^(?:NODE_(?:TLS_REJECT_UNAUTHORIZED|EXTRA_CA_CERTS|OPTIONS|USE_ENV_PROXY)|OPENSSL_CONF|SSL_CERT_(?:FILE|DIR)|(?:HTTP|HTTPS|ALL)_PROXY|OPENAI_BASE_URL)$/i;
  if (Object.keys(env).some(name => routes.test(name))) return "PROFILE";
  return Object.freeze({ base, model, key });
}

const emptyStore: CredentialStore = {
  async read() { return undefined; },
  async list() { return []; },
  async modify() { throw new Error("PROFILE"); },
  async delete() { throw new Error("PROFILE"); },
};

function checkRequest(
  profile: Profile, url: string, scope: PiScope | undefined, input: RequestInfo | URL, init?: RequestInit,
) {
  if (input !== url || init?.method !== "POST" || typeof init.body !== "string" || !init.signal ||
    new Headers(init.headers).get("authorization") !== "Bearer " + profile.key) {
    throw new ProviderFailure("PROFILE");
  }
  if (Buffer.byteLength(init.body) > MAX_REQUEST) throw new ProviderFailure("LIMIT");
  if (init.body.includes(profile.key)) throw new ProviderFailure("ECHO");
  const payload: unknown = JSON.parse(init.body);
  if (!isRecord(payload) || payload.model !== profile.model || payload.stream !== true ||
    !Array.isArray(payload.messages) || payload.messages.length < 2) throw new ProviderFailure("PROFILE");
  if (containsKey(payload, profile.key)) throw new ProviderFailure("ECHO");
  if (scope) {
    const declarations = payload.tools;
    const tools = toolsForScope(scope);
    if (!Array.isArray(declarations) || declarations.length !== tools.length ||
      declarations.some((tool, i) => tool?.type !== "function" || tool.function?.name !== tools[i].name)) {
      throw new ProviderFailure("PROFILE");
    }
  } else if ("tools" in payload || payload.messages.length !== 2) throw new ProviderFailure("PROFILE");
  return { body: init.body, signal: init.signal };
}

function totalUsage(turns: Usage[], completed: number): Usage {
  const total: Usage = {};
  if (!completed || turns.length !== completed) return total;
  for (const field of ["inputTokens", "outputTokens"] as const) {
    const known = turns.map(turn => turn[field]).filter(n => n !== undefined);
    if (known.length !== turns.length) continue;
    const sum = known.reduce((count, n) => count + n, 0);
    if (sum <= 2_147_483_647) total[field] = sum;
  }
  return total;
}

type ToolSink = { readonly scope: PiScope; receiveCalls(calls: RawCall[]): void };

export function bindProvider(profile: Profile, send: typeof fetch, bridge?: ToolSink) {
  const model = Object.freeze<Model<"openai-completions">>({
    id: profile.model,
    name: profile.model,
    api: "openai-completions",
    provider: "custom-endpoint",
    baseUrl: profile.base,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 8192,
    maxTokens: 2048,
  });
  const models = createModels({
    credentials: emptyStore,
    authContext: { async env() { return undefined; }, async fileExists() { return false; } },
  });
  models.setProvider(createProvider({
    id: model.provider,
    name: "Custom endpoint",
    baseUrl: profile.base,
    models: [model],
    auth: {
      apiKey: {
        name: "Operator credential",
        resolve: async () => ({ auth: { apiKey: profile.key } }),
      },
    },
    api: completions,
  }));

  let failure: ProviderFailure | undefined;
  let sent = 0;
  const usage: Usage[] = [];
  const url = profile.base + "/chat/completions";
  const guardedFetch: typeof fetch = async (input, init) => {
    try {
      if (++sent > (bridge ? MAX_TURNS : 1)) throw new ProviderFailure("LIMIT");
      const { signal, body } = checkRequest(profile, url, bridge?.scope, input, init);
      signal.throwIfAborted();
      // Rebuild the small HTTP allowlist, dropping SDK, tenant and cache headers.
      const response = await send(url, {
        method: "POST", signal, body, redirect: "manual", credentials: "omit",
        headers: {
          authorization: "Bearer " + profile.key,
          "content-type": "application/json",
          accept: "text/event-stream",
        },
      });
      const checked = await inspectResponse(response, url, model.id, profile.key, signal, Boolean(bridge));
      signal.throwIfAborted();
      usage.push(checked.usage);
      bridge?.receiveCalls(checked.calls);
      return checked.stream;
    } catch (error) {
      failure = error instanceof ProviderFailure ? error : new ProviderFailure("NETWORK");
      throw failure;
    }
  };
  const streamFn: StreamFn = (selected, context, options) => {
    if (selected !== model) throw new ProviderFailure("PROFILE");
    return models.streamSimple(model, context, {
      signal: options?.signal,
      fetch: guardedFetch,
      timeoutMs: bridge ? RUN_TIMEOUT : CHECK_TIMEOUT,
      maxRetries: 0,
      temperature: 0,
      maxTokens: model.maxTokens,
      cacheRetention: "none",
      disableContinuation: true,
    });
  };
  return { model, streamFn, failure: () => failure, usage: (completed: number) => totalUsage(usage, completed) };
}
