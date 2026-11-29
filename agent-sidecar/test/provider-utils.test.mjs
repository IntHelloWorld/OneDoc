import assert from "node:assert/strict";
import test from "node:test";
import {
  completeLegacyBuiltinMigration,
  DEFAULT_PROVIDER_CONFIG,
  describeActiveProvider,
  loadSavedCustomEndpointDraft,
  parseStoredProviderConfig,
  saveCustomEndpointDraft,
  scrubLegacyCustomDraftApiKey,
  STORAGE_CUSTOM_ENDPOINT_DRAFT_KEY,
  validateProviderExecution,
} from "../../src/lib/providerUtils.ts";

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

const SAMPLE_CATALOG = [
  {
    id: "anthropic",
    name: "Anthropic",
    hasOAuth: true,
    oauthName: "Anthropic (Claude Pro/Max)",
    hasApiKey: true,
    oauthAuthenticated: true,
    hasStoredApiKey: false,
    apiKeyAuthenticated: false,
    authenticated: true,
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
    apiKeyAuthenticated: false,
    authenticated: false,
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
    ambientAuthSource: "gcloud application default credentials",
    apiKeyAuthenticated: true,
    authenticated: true,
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
  // Real legacy payload produced when parent SettingsModal spread `...draft` while selecting a builtin provider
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

  // Must NOT be misclassified as custom, and must strip leftover custom endpoint & secret immediately
  assert.notEqual(loaded.config.mode, "custom");
  assert.equal(loaded.needsCatalogMigration, true);
  assert.equal(loaded.config.id, "anthropic");
  assert.equal(loaded.config.baseUrl, "");
  assert.equal(loaded.config.apiKey, "");

  // Before migration completes, execution validator must block sending ambiguous config
  const preMigrationCheck = validateProviderExecution(loaded.config, {
    isDesktop: true,
    catalog: SAMPLE_CATALOG,
    migrationPending: loaded.needsCatalogMigration,
  });
  assert.equal(preMigrationCheck.ok, false);
  assert.match(preMigrationCheck.reason ?? "", /迁移/);

  // Once catalog arrives with Anthropic OAuth logged in, migrates cleanly to oauth with empty baseUrl/apiKey
  const migrated = completeLegacyBuiltinMigration(loaded.config, SAMPLE_CATALOG);
  assert.equal(migrated.mode, "oauth");
  assert.equal(migrated.id, "anthropic");
  assert.equal(migrated.name, "Anthropic (Claude Pro/Max)");
  assert.equal(migrated.baseUrl, "");
  assert.equal(migrated.apiKey, "");
  assert.equal(migrated.model, "claude-sonnet-4-5");

  // If catalog instead shows Anthropic authenticated only via API key, migrates to apikey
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

test("P1-11: browser preview shared validator rejects desktop channels, empty/bad baseUrl, and unsupported protocols", () => {
  // Desktop-only OAuth channel rejected in browser even when catalog is empty
  const oauthRes = validateProviderExecution(
    {
      ...DEFAULT_PROVIDER_CONFIG,
      mode: "oauth",
      id: "anthropic",
      baseUrl: "",
      apiKey: "",
      model: "claude-sonnet-4-5",
    },
    { isDesktop: false, catalog: [] }
  );
  assert.equal(oauthRes.ok, false);
  assert.match(oauthRes.reason ?? "", /浏览器预览模式/);

  // Desktop-only API Key channel rejected in browser
  const apiKeyRes = validateProviderExecution(
    {
      ...DEFAULT_PROVIDER_CONFIG,
      mode: "apikey",
      id: "deepseek",
      baseUrl: "",
      apiKey: "",
      model: "deepseek-flash",
    },
    { isDesktop: false, catalog: [] }
  );
  assert.equal(apiKeyRes.ok, false);

  // Custom with empty baseUrl rejected (prevents POST /chat/completions to current origin)
  const emptyUrlRes = validateProviderExecution(
    {
      ...DEFAULT_PROVIDER_CONFIG,
      mode: "custom",
      id: "custom-endpoint",
      api: "openai-completions",
      baseUrl: "",
      apiKey: "sk-test",
      model: "gpt-4o",
    },
    { isDesktop: false, catalog: [] }
  );
  assert.equal(emptyUrlRes.ok, false);
  assert.match(emptyUrlRes.reason ?? "", /Base URL/);

  // Custom with relative or non-http URL rejected
  for (const badUrl of ["/api/v1", "not-a-url", "ftp://example.com/v1"]) {
    const res = validateProviderExecution(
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
    assert.equal(res.ok, false, `Expected rejection for ${badUrl}`);
  }

  // Non-implemented protocols in browser rejected consistently
  for (const api of [
    "anthropic-messages",
    "google-generative-ai",
    "openai-responses",
  ]) {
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
    assert.equal(res.ok, false, `Expected browser rejection for protocol ${api}`);
    assert.match(res.reason ?? "", /OpenAI Completions/);
  }

  // Valid browser custom config (OpenAI Completions + valid local URL without key) accepted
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

  // describeActiveProvider reflects ambient auth accurately without calling it an env API key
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
  assert.match(vertexDesc.authSourceLabel, /系统环境身份/);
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

  // Loading legacy draft returns sanitized fields AND immediately scrubs storage
  const loaded = loadSavedCustomEndpointDraft(undefined, storage);
  assert.equal("apiKey" in loaded, false);
  assert.equal(loaded.name, "企业网关");
  assert.equal(loaded.baseUrl, "https://gw.corp.example/v1");
  assert.equal(loaded.model, "qwen-max");

  const rewritten = JSON.parse(storage.getItem(STORAGE_CUSTOM_ENDPOINT_DRAFT_KEY));
  assert.equal("apiKey" in rewritten, false);
  assert.equal(rewritten.baseUrl, "https://gw.corp.example/v1");

  // Saving a draft with runtime extra apiKey strips apiKey before persisting
  const saveRes = saveCustomEndpointDraft(
    {
      name: "测试网关",
      api: "anthropic-messages",
      baseUrl: "https://claude-gw.example",
      apiKey: "sk-should-never-be-stored",
      model: "claude-sonnet-4-5",
      temperature: 0.5,
      thinkingLevel: "off",
    },
    storage
  );
  assert.equal(saveRes.ok, true);
  const persisted = JSON.parse(storage.getItem(STORAGE_CUSTOM_ENDPOINT_DRAFT_KEY));
  assert.equal("apiKey" in persisted, false);
  assert.equal(persisted.api, "anthropic-messages");

  // Direct boot-time scrubber removes historical apiKey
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
    "apiKey" in JSON.parse(storage2.getItem(STORAGE_CUSTOM_ENDPOINT_DRAFT_KEY)),
    false
  );
  assert.equal(scrubLegacyCustomDraftApiKey(storage2), false);
});
