import assert from "node:assert/strict";
import { test } from "vitest";
import type { ProviderCatalogItem } from "../../types/agent";
import {
  completeLegacyBuiltinMigration,
  DEFAULT_PROVIDER_CONFIG,
  parseStoredProviderConfig,
} from "../providerCatalog";
import {
  type CustomEndpointDraft,
  describeActiveProvider,
  loadSavedCustomEndpointDraft,
  saveCustomEndpointDraft,
  scrubLegacyCustomDraftApiKey,
  STORAGE_CUSTOM_ENDPOINT_DRAFT_KEY,
  type StorageLike,
} from "../providerUtils";
import {
  validateHttpBaseUrl,
  validateProviderExecution,
} from "../providerValidation";

function createMemoryStorage(
  initial: Record<string, string> = {}
): StorageLike & { dump(): Record<string, string> } {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string): string | null {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      map.set(key, String(value));
    },
    dump(): Record<string, string> {
      return Object.fromEntries(map.entries());
    },
  };
}

const SAMPLE_CATALOG: ProviderCatalogItem[] = [
  {
    id: "anthropic",
    name: "Anthropic",
    hasOAuth: true,
    oauthName: "Anthropic (Claude Pro/Max)",
    hasApiKey: true,
    oauthAuthenticated: true,
    hasStoredApiKey: false,
    hasStoredConfig: false,
    apiKeyAuthenticated: false,
    oauthModels: [
      {
        id: "claude-sonnet-4-5",
        name: "Claude Sonnet 4.5",
        api: "anthropic-messages",
        reasoning: true,
        contextWindow: 200000,
        maxTokens: 8192,
      },
    ],
    apiKeyModels: [
      {
        id: "claude-sonnet-4-5",
        name: "Claude Sonnet 4.5",
        api: "anthropic-messages",
        reasoning: true,
        contextWindow: 200000,
        maxTokens: 8192,
      },
    ],
  },
  {
    id: "openai-codex",
    name: "OpenAI Codex",
    hasOAuth: true,
    oauthName: "OpenAI (ChatGPT Plus/Pro)",
    hasApiKey: false,
    oauthAuthenticated: false,
    hasStoredApiKey: false,
    hasStoredConfig: false,
    apiKeyAuthenticated: false,
    oauthModels: [
      {
        id: "gpt-6-astra",
        name: "GPT-6 Astra",
        api: "openai-codex-responses",
        reasoning: true,
        contextWindow: 200000,
        maxTokens: 16384,
      },
    ],
    apiKeyModels: [],
  },
  {
    id: "google-vertex",
    name: "Google Vertex AI",
    hasOAuth: false,
    hasApiKey: true,
    oauthAuthenticated: false,
    hasStoredApiKey: false,
    hasStoredConfig: true,
    ambientAuthSource: "gcloud application default credentials",
    apiKeyAuthenticated: true,
    oauthModels: [],
    apiKeyModels: [
      {
        id: "gemini-2.5-pro",
        name: "Gemini 2.5 Pro",
        api: "google-vertex",
        reasoning: true,
        contextWindow: 1000000,
        maxTokens: 8192,
      },
    ],
  },
];

test("P1-06 Fixture A: explicit legacy mode='builtin' takes highest priority even with leftover custom baseUrl/apiKey", () => {
  const legacyBuiltinWithResidue = JSON.stringify({
    mode: "builtin",
    id: "anthropic",
    name: "Anthropic",
    api: "anthropic-messages",
    baseUrl: "https://corp-proxy.internal/v1",
    apiKey: "sk-leftover-custom-secret",
    model: "claude-sonnet-4-5",
    temperature: 0.3,
    thinkingLevel: "medium",
  });

  const loaded = parseStoredProviderConfig(
    legacyBuiltinWithResidue,
    DEFAULT_PROVIDER_CONFIG
  );

  assert.notEqual(loaded.config.mode, "custom");
  assert.equal(loaded.needsCatalogMigration, true);
  assert.equal(loaded.config.id, "anthropic");
  assert.equal(loaded.config.baseUrl, "");
  assert.equal(loaded.config.apiKey, "");

  const preMigrationCheck = validateProviderExecution(loaded.config, {
    isDesktop: true,
    catalog: SAMPLE_CATALOG,
    migrationPending: loaded.needsCatalogMigration,
  });
  assert.equal(preMigrationCheck.ok, false);
  assert.match(preMigrationCheck.reason ?? "", /迁移/);

  const migrated = completeLegacyBuiltinMigration(loaded.config, SAMPLE_CATALOG);
  assert.equal(migrated.mode, "oauth");
  assert.equal(migrated.id, "anthropic");
  assert.equal(migrated.name, "Anthropic (Claude Pro/Max)");
  assert.equal(migrated.baseUrl, "");
  assert.equal(migrated.apiKey, "");
  assert.equal(migrated.model, "claude-sonnet-4-5");

  const apiOnlyCatalog = SAMPLE_CATALOG.map((p) =>
    p.id === "anthropic"
      ? {
          ...p,
          oauthAuthenticated: false,
          apiKeyAuthenticated: true,
          envApiKeySource: "ANTHROPIC_API_KEY",
        }
      : p
  );
  const migratedApi = completeLegacyBuiltinMigration(
    loaded.config,
    apiOnlyCatalog
  );
  assert.equal(migratedApi.mode, "apikey");
  assert.equal(migratedApi.baseUrl, "");
  assert.equal(migratedApi.apiKey, "");
});

test("P1-06 Fixture B: missing mode with id + baseUrl (passwordless Ollama) stays custom and preserves baseUrl", () => {
  const legacyPasswordlessCustom = JSON.stringify({
    id: "ollama",
    name: "本地 Ollama",
    api: "openai-completions",
    baseUrl: "http://127.0.0.1:11434/v1",
    apiKey: "",
    model: "qwen2.5:14b",
    temperature: 0.4,
    thinkingLevel: "off",
  });

  const loaded = parseStoredProviderConfig(
    legacyPasswordlessCustom,
    DEFAULT_PROVIDER_CONFIG
  );

  assert.equal(loaded.needsCatalogMigration, false);
  assert.equal(loaded.config.mode, "custom");
  assert.equal(loaded.config.id, "ollama");
  assert.equal(loaded.config.baseUrl, "http://127.0.0.1:11434/v1");
  assert.equal(loaded.config.apiKey, "");
  assert.equal(loaded.config.model, "qwen2.5:14b");
});

test("P1-06 Fixture C: missing mode without apiKey/baseUrl enters legacy builtin migration", () => {
  const legacyNoModeBuiltin = JSON.stringify({
    id: "openai-codex",
    model: "gpt-6-astra",
  });

  const loaded = parseStoredProviderConfig(
    legacyNoModeBuiltin,
    DEFAULT_PROVIDER_CONFIG
  );
  assert.equal(loaded.needsCatalogMigration, true);
  assert.equal(loaded.config.baseUrl, "");
  assert.equal(loaded.config.apiKey, "");

  const migrated = completeLegacyBuiltinMigration(loaded.config, SAMPLE_CATALOG);
  assert.equal(migrated.mode, "oauth");
  assert.equal(migrated.api, "openai-codex-responses");
  assert.equal(migrated.model, "gpt-6-astra");
});

test("B03 + P1-11: strict HTTP(S) authority validation rejects scheme-without-slashes & normalizes canonical endpoint URL", () => {
  // Scheme without `//` (previously accepted by `new URL` then re-resolved against preview origin!)
  for (const badUrl of [
    "",
    "/api/v1",
    "//evil.example/v1",
    "not-a-url",
    "ftp://example.com/v1",
    "https:model.example",
    "http:127.0.0.1:11434/v1",
    "https:///model.example",
    "https://\\model.example",
    "https://user:pass@api.example.com/v1",
    "https://api.example.com/v1?foo=bar",
    "https://api.example.com/v1#frag",
  ]) {
    const directCheck = validateHttpBaseUrl(badUrl);
    assert.equal(
      directCheck.ok,
      false,
      `validateHttpBaseUrl must reject ${JSON.stringify(badUrl)}`
    );

    const execCheck = validateProviderExecution(
      {
        ...DEFAULT_PROVIDER_CONFIG,
        mode: "custom",
        id: "custom-endpoint",
        api: "openai-completions",
        baseUrl: badUrl,
        apiKey: "sk-test",
        model: "gpt-4o",
      },
      { isDesktop: false, catalog: [] }
    );
    assert.equal(
      execCheck.ok,
      false,
      `validateProviderExecution must reject ${JSON.stringify(badUrl)}`
    );
  }

  // Desktop-only OAuth & API key channels rejected in browser
  for (const mode of ["oauth", "apikey"] as const) {
    const res = validateProviderExecution(
      {
        ...DEFAULT_PROVIDER_CONFIG,
        mode,
        id: "anthropic",
        baseUrl: "",
        apiKey: "",
        model: "claude-sonnet-4-5",
      },
      { isDesktop: false, catalog: [] }
    );
    assert.equal(res.ok, false);
    assert.match(res.reason ?? "", /浏览器预览模式/);
  }

  // Non-implemented protocols in browser rejected consistently
  for (const api of [
    "anthropic-messages",
    "google-generative-ai",
    "openai-responses",
  ] as const) {
    const res = validateProviderExecution(
      {
        ...DEFAULT_PROVIDER_CONFIG,
        mode: "custom",
        id: "custom-endpoint",
        api,
        baseUrl: "https://api.example.com/v1",
        apiKey: "sk-test",
        model: "m1",
      },
      { isDesktop: false, catalog: [] }
    );
    assert.equal(res.ok, false);
    assert.match(res.reason ?? "", /OpenAI Completions/);
  }

  // Valid URL returns canonical normalized URL & absolute chatCompletionsUrl built via new URL()
  const validRemote = validateProviderExecution(
    {
      ...DEFAULT_PROVIDER_CONFIG,
      mode: "custom",
      id: "custom-endpoint",
      api: "openai-completions",
      baseUrl: "  https://API.EXAMPLE.COM:443/v1///  ",
      apiKey: "sk-real",
      model: "gpt-4o",
    },
    { isDesktop: false, catalog: [] }
  );
  assert.equal(validRemote.ok, true);
  assert.equal(validRemote.normalizedBaseUrl, "https://api.example.com/v1");
  assert.equal(
    validRemote.chatCompletionsUrl,
    "https://api.example.com/v1/chat/completions"
  );
  assert.equal(validRemote.origin, "https://api.example.com");

  // Valid local URL without API key
  const validLocal = validateProviderExecution(
    {
      ...DEFAULT_PROVIDER_CONFIG,
      mode: "custom",
      id: "custom-endpoint",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1/",
      apiKey: "",
      model: "qwen2.5:14b",
    },
    { isDesktop: false, catalog: [] }
  );
  assert.equal(validLocal.ok, true);
  assert.equal(validLocal.normalizedBaseUrl, "http://127.0.0.1:11434/v1");
  assert.equal(
    validLocal.chatCompletionsUrl,
    "http://127.0.0.1:11434/v1/chat/completions"
  );

  // P0-03: Legal URL whose pathname begins with `//` MUST NEVER escape validated origin
  const doubleSlashPath = validateHttpBaseUrl(
    "https://api.example.com//evil.com/v1"
  );
  assert.equal(doubleSlashPath.ok, true);
  assert.equal(doubleSlashPath.origin, "https://api.example.com");
  assert.equal(
    doubleSlashPath.normalized,
    "https://api.example.com//evil.com/v1"
  );
  assert.ok(doubleSlashPath.chatCompletionsUrl);
  assert.equal(
    doubleSlashPath.chatCompletionsUrl,
    "https://api.example.com//evil.com/v1/chat/completions"
  );
  assert.equal(
    new URL(doubleSlashPath.chatCompletionsUrl).origin,
    "https://api.example.com"
  );
  assert.notEqual(
    new URL(doubleSlashPath.chatCompletionsUrl).origin,
    "https://evil.com"
  );

  const doubleSlashOnly = validateHttpBaseUrl("https://api.example.com//");
  assert.equal(doubleSlashOnly.ok, true);
  assert.equal(doubleSlashOnly.origin, "https://api.example.com");
  assert.ok(doubleSlashOnly.chatCompletionsUrl);
  assert.equal(
    doubleSlashOnly.chatCompletionsUrl,
    "https://api.example.com/chat/completions"
  );
  assert.equal(
    new URL(doubleSlashOnly.chatCompletionsUrl).origin,
    "https://api.example.com"
  );

  // M08: describeActiveProvider distinguishes stored identity config from local API key & env API key
  const vertexDesc = describeActiveProvider(
    {
      ...DEFAULT_PROVIDER_CONFIG,
      mode: "apikey",
      id: "google-vertex",
      api: "google-vertex",
      model: "gemini-2.5-pro",
    },
    SAMPLE_CATALOG,
    true
  );
  assert.equal(vertexDesc.ready, true);
  assert.match(vertexDesc.authSourceLabel, /本地身份配置/);
  assert.doesNotMatch(vertexDesc.authSourceLabel, /本地 API Key/);
  assert.doesNotMatch(vertexDesc.authSourceLabel, /环境变量/);
});

test("P1-12: CustomEndpointDraft excludes apiKey and actively scrubs historical plaintext secrets", () => {
  const storage = createMemoryStorage({
    [STORAGE_CUSTOM_ENDPOINT_DRAFT_KEY]: JSON.stringify({
      name: "企业网关",
      api: "openai-completions",
      baseUrl: "https://gw.corp.example/v1",
      apiKey: "sk-legacy-plaintext-leak",
      model: "qwen-max",
      temperature: 0.2,
      thinkingLevel: "low",
    }),
  });

  const loaded = loadSavedCustomEndpointDraft(undefined, storage);
  assert.equal("apiKey" in loaded, false);
  assert.equal(loaded.name, "企业网关");
  assert.equal(loaded.baseUrl, "https://gw.corp.example/v1");
  assert.equal(loaded.model, "qwen-max");

  const rewritten = JSON.parse(
    storage.getItem(STORAGE_CUSTOM_ENDPOINT_DRAFT_KEY) ?? "null"
  );
  assert.equal("apiKey" in rewritten, false);

  const saveRes = saveCustomEndpointDraft(
    {
      name: "测试网关",
      api: "anthropic-messages",
      baseUrl: "https://claude-gw.example",
      apiKey: "sk-should-never-be-stored",
      model: "claude-sonnet-4-5",
      temperature: 0.5,
      thinkingLevel: "off",
    } as unknown as CustomEndpointDraft,
    storage
  );
  assert.equal(saveRes.ok, true);
  const persisted = JSON.parse(
    storage.getItem(STORAGE_CUSTOM_ENDPOINT_DRAFT_KEY) ?? "null"
  );
  assert.equal("apiKey" in persisted, false);
  assert.equal(persisted.api, "anthropic-messages");

  const storage2 = createMemoryStorage({
    [STORAGE_CUSTOM_ENDPOINT_DRAFT_KEY]: JSON.stringify({
      name: "Old",
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "sk-boot-leak",
      model: "llama3",
      temperature: 0.4,
      thinkingLevel: "off",
    }),
  });
  assert.equal(scrubLegacyCustomDraftApiKey(storage2), true);
  assert.equal(
    "apiKey" in
      JSON.parse(storage2.getItem(STORAGE_CUSTOM_ENDPOINT_DRAFT_KEY) ?? "null"),
    false
  );
  assert.equal(scrubLegacyCustomDraftApiKey(storage2), false);
});
