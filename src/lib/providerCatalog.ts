import type {
  CatalogModelInfo,
  ModelApiProtocol,
  ProviderCatalogItem,
  ProviderConfig,
  ProviderMode,
  ThinkingLevel,
} from "../types/agent";
import {
  isCustomApiProtocol,
  isModelApiProtocol,
  isThinkingLevel,
} from "./providerValidation";

export const DEFAULT_PROVIDER_CONFIG: ProviderConfig = {
  mode: "oauth",
  id: "anthropic",
  name: "Anthropic (Claude Pro/Max)",
  api: "anthropic-messages",
  baseUrl: "",
  apiKey: "",
  model: "claude-sonnet-4-5",
  temperature: 0.4,
  thinkingLevel: "off",
};

export interface StoredProviderLoadResult {
  config: ProviderConfig;
  /**
   * True when the stored config is a legacy builtin entry (`mode: "builtin"` or
   * missing `mode` with empty `apiKey` & `baseUrl`) whose final channel
   * (`oauth` vs `apikey`) cannot be determined until `providers_catalog` arrives.
   * No sidecar/remote requests may be sent before migration completes.
   */
  needsCatalogMigration: boolean;
}

/**
 * Pure parser for persisted `onedoc.providerConfig.v1` enforcing the exact
 * legacy migration contract:
 * 1. Explicit legacy `mode: "builtin"` has HIGHEST priority even if leftover
 *    custom `apiKey`/`baseUrl` fields exist; unrelated custom fields are
 *    stripped immediately and catalog migration is flagged.
 * 2. Missing `mode` strictly follows the pre-3-channel contract:
 *    `apiKey || baseUrl` -> `"custom"` (preserving `id + baseUrl` passwordless
 *    endpoints such as Ollama); otherwise legacy builtin migration.
 * 3. Explicit `"oauth"` / `"apikey"` strips any stale `baseUrl`/`apiKey`.
 */
export function parseStoredProviderConfig(
  raw: string | null,
  defaultConfig: ProviderConfig = DEFAULT_PROVIDER_CONFIG
): StoredProviderLoadResult {
  if (!raw || !raw.trim()) {
    return { config: { ...defaultConfig }, needsCatalogMigration: false };
  }

  let parsedUnknown: unknown;
  try {
    parsedUnknown = JSON.parse(raw);
  } catch {
    return { config: { ...defaultConfig }, needsCatalogMigration: false };
  }

  if (
    !parsedUnknown ||
    typeof parsedUnknown !== "object" ||
    Array.isArray(parsedUnknown)
  ) {
    return { config: { ...defaultConfig }, needsCatalogMigration: false };
  }

  const parsed = parsedUnknown as Record<string, unknown>;
  const rawMode = typeof parsed.mode === "string" ? parsed.mode.trim() : "";
  const id =
    typeof parsed.id === "string" && parsed.id.trim()
      ? parsed.id.trim()
      : defaultConfig.id;
  const name =
    typeof parsed.name === "string" && parsed.name.trim()
      ? parsed.name.trim()
      : defaultConfig.name;
  const api: ModelApiProtocol = isModelApiProtocol(parsed.api)
    ? parsed.api
    : defaultConfig.api;
  const baseUrl = typeof parsed.baseUrl === "string" ? parsed.baseUrl : "";
  const apiKey = typeof parsed.apiKey === "string" ? parsed.apiKey : "";
  const model =
    typeof parsed.model === "string" ? parsed.model : defaultConfig.model;
  const temperature =
    typeof parsed.temperature === "number" && Number.isFinite(parsed.temperature)
      ? parsed.temperature
      : defaultConfig.temperature;
  const thinkingLevel: ThinkingLevel = isThinkingLevel(parsed.thinkingLevel)
    ? parsed.thinkingLevel
    : defaultConfig.thinkingLevel;

  const baseFields = {
    id,
    name,
    api,
    model,
    temperature,
    thinkingLevel,
  };

  // Explicit modern channels
  if (rawMode === "oauth" || rawMode === "apikey") {
    return {
      config: {
        ...defaultConfig,
        ...baseFields,
        mode: rawMode,
        baseUrl: "",
        apiKey: "",
      },
      needsCatalogMigration: false,
    };
  }

  if (rawMode === "custom") {
    return {
      config: {
        ...defaultConfig,
        ...baseFields,
        mode: "custom",
        api: isCustomApiProtocol(parsed.api)
          ? parsed.api
          : "openai-completions",
        baseUrl,
        apiKey,
      },
      needsCatalogMigration: false,
    };
  }

  // Explicit legacy `mode: "builtin"` takes HIGHEST priority regardless of
  // leftover custom `apiKey` or `baseUrl` fields.
  if (rawMode === "builtin") {
    const provisionalMode: ProviderMode =
      id === "openai-codex" ? "oauth" : "apikey";
    return {
      config: {
        ...defaultConfig,
        ...baseFields,
        mode: provisionalMode,
        baseUrl: "",
        apiKey: "",
      },
      needsCatalogMigration: true,
    };
  }

  // Missing `mode`: strictly follow the pre-3-channel contract
  // `parsed.apiKey || parsed.baseUrl ? "custom" : "builtin"`
  if (!rawMode) {
    const hasLegacyCustomEndpoint = Boolean(apiKey.trim() || baseUrl.trim());
    if (hasLegacyCustomEndpoint) {
      return {
        config: {
          ...defaultConfig,
          ...baseFields,
          mode: "custom",
          api: isCustomApiProtocol(parsed.api)
            ? parsed.api
            : "openai-completions",
          baseUrl,
          apiKey,
        },
        needsCatalogMigration: false,
      };
    }

    const provisionalMode: ProviderMode =
      id === "openai-codex" ? "oauth" : "apikey";
    return {
      config: {
        ...defaultConfig,
        ...baseFields,
        mode: provisionalMode,
        baseUrl: "",
        apiKey: "",
      },
      needsCatalogMigration: true,
    };
  }

  // Unknown unrecognized mode string: fall back safely to default config
  return { config: { ...defaultConfig }, needsCatalogMigration: false };
}

/** Returns true if a persisted provider configuration still requires catalog migration. */
export function isLegacyProviderMigrationPending(
  raw: string | null,
  defaultConfig: ProviderConfig = DEFAULT_PROVIDER_CONFIG
): boolean {
  return parseStoredProviderConfig(raw, defaultConfig).needsCatalogMigration;
}

/**
 * Completes catalog-dependent legacy builtin migration once `providers_catalog`
 * arrives from the sidecar. Always strips unrelated `baseUrl` and `apiKey`.
 */
export function completeLegacyBuiltinMigration(
  currentConfig: ProviderConfig,
  catalog: ProviderCatalogItem[]
): ProviderConfig {
  const cur = catalog.find((p) => p.id === currentConfig.id);
  const resolvedMode: ProviderMode = cur?.oauthAuthenticated
    ? "oauth"
    : cur?.apiKeyAuthenticated
    ? "apikey"
    : cur?.hasOAuth && !cur?.hasApiKey
    ? "oauth"
    : cur?.hasApiKey
    ? "apikey"
    : cur?.hasOAuth
    ? "oauth"
    : currentConfig.id === "openai-codex"
    ? "oauth"
    : "apikey";

  const channelModels = cur
    ? getCatalogModelsForMode(cur, resolvedMode)
    : [];
  const matchedModel = channelModels.find((m) => m.id === currentConfig.model);
  const chosenModel = matchedModel ?? channelModels[0];

  return {
    ...currentConfig,
    mode: resolvedMode,
    name:
      resolvedMode === "oauth"
        ? cur?.oauthName || cur?.name || currentConfig.name
        : cur?.name || currentConfig.name,
    api: chosenModel?.api ?? currentConfig.api,
    model: chosenModel?.id ?? currentConfig.model,
    baseUrl: "",
    apiKey: "",
  };
}

/** Returns the available catalog models for a provider under the given channel mode. */
export function getCatalogModelsForMode(
  item: ProviderCatalogItem | undefined,
  mode: ProviderMode
): CatalogModelInfo[] {
  if (!item) return [];
  if (mode === "oauth") return item.oauthModels;
  if (mode === "apikey") return item.apiKeyModels;
  return [];
}
