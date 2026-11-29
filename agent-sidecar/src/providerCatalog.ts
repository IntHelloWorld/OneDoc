import type { Api, Credential, Model } from "@earendil-works/pi-ai";
import {
  defaultRegistries,
  type ChannelRegistries,
} from "./channelRegistries.js";
import { CUSTOM_PROVIDER_ID } from "./customEndpoint.js";
import type {
  CatalogModelSummary,
  ModelApiProtocol,
  ProviderSummary,
} from "./protocol/index.js";

const OAUTH_PRIORITY = [
  "anthropic",
  "openai-codex",
  "openai",
  "github-copilot",
  "kimi-coding",
  "xai",
  "openrouter",
  "meta",
  "radius",
];

const POPULAR_KEY_PRIORITY = [
  "deepseek",
  "google",
  "qwen-token-plan-cn",
  "qwen-token-plan-individual-cn",
  "zai-coding-cn",
  "moonshotai-cn",
  "minimax-cn",
  "xiaomi",
  "groq",
  "mistral",
];

/**
 * Ambient identity / role / profile sources returned by @earendil-works/pi-ai
 * providers (e.g., Vertex ADC, Bedrock ECS/IAM/profile, Anthropic WIF).
 * These are NOT environment-variable API keys and must never be labeled or
 * auto-adopted as env API keys.
 */
const AMBIENT_AUTH_SOURCES = new Set([
  "gcloud application default credentials",
  "ECS task role",
  "web identity token",
  "AWS access keys",
  "AWS_PROFILE",
  "workload identity federation",
]);

const ENV_VAR_NAME_RE = /^[A-Z][A-Z0-9_]*$/;

export function classifyNonStoredApiAuth(source: string | undefined): {
  envApiKeySource?: string;
  ambientAuthSource?: string;
} {
  if (!source) return {};
  const trimmed = source.trim();
  if (!trimmed || trimmed === "stored credential" || trimmed === "OAuth") {
    return {};
  }
  if (AMBIENT_AUTH_SOURCES.has(trimmed)) {
    return { ambientAuthSource: trimmed };
  }
  if (ENV_VAR_NAME_RE.test(trimmed)) {
    return { envApiKeySource: trimmed };
  }
  return { ambientAuthSource: trimmed };
}

/**
 * True ONLY when a stored credential contains an actual non-empty API key
 * string (`type: "api_key"` with non-empty `key`). Env-only identity records
 * such as Vertex ADC `{ type: "api_key", env: { GOOGLE_CLOUD_PROJECT, ... } }`
 * return `false`.
 */
export function hasRealStoredApiKey(cred: Credential | undefined): boolean {
  return Boolean(
    cred?.type === "api_key" &&
      typeof cred.key === "string" &&
      cred.key.trim().length > 0
  );
}

/**
 * True when a stored `api_key` entry carries provider environment/identity
 * configuration (e.g., Vertex project/location/ADC path in `cred.env`).
 */
export function hasStoredApiEnvConfig(cred: Credential | undefined): boolean {
  return Boolean(
    cred?.type === "api_key" &&
      cred.env &&
      typeof cred.env === "object" &&
      !Array.isArray(cred.env) &&
      Object.keys(cred.env).length > 0
  );
}

function toCatalogModels(models: readonly Model<Api>[]): CatalogModelSummary[] {
  return models.map((m) => ({
    id: m.id,
    name: m.name,
    api: m.api as ModelApiProtocol,
    reasoning: Boolean(m.reasoning),
    contextWindow: m.contextWindow,
    maxTokens: m.maxTokens,
  }));
}

function formatErr(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function listProvidersCatalog(
  registries: ChannelRegistries = defaultRegistries
): Promise<{
  authFilePath: string;
  authStoreError?: string;
  providers: ProviderSummary[];
}> {
  const all = registries.piModels
    .getProviders()
    .filter((p) => p.id !== CUSTOM_PROVIDER_ID);

  let authStoreError: string | undefined;

  const settledProviders = await Promise.allSettled(
    all.map(async (p): Promise<ProviderSummary> => {
      const [credRes, oauthRes, apiKeyRes, envRes] = await Promise.allSettled([
        registries.credentials.read(p.id),
        p.auth.oauth
          ? registries.oauthModels.checkAuth(p.id)
          : Promise.resolve(undefined),
        p.auth.apiKey
          ? registries.apiKeyModels.checkAuth(p.id)
          : Promise.resolve(undefined),
        p.auth.apiKey
          ? registries.envOnlyModels.checkAuth(p.id)
          : Promise.resolve(undefined),
      ]);

      let cred: Credential | undefined;
      let credError: string | undefined;
      if (credRes.status === "fulfilled") {
        cred = credRes.value;
      } else {
        credError = formatErr(credRes.reason);
        if (!authStoreError) {
          authStoreError = credError;
        }
      }

      let oauthProbeError: string | undefined;
      let oauthAuthenticated = false;
      if (p.auth.oauth) {
        if (oauthRes.status === "fulfilled") {
          oauthAuthenticated = Boolean(oauthRes.value);
        } else {
          oauthProbeError = formatErr(oauthRes.reason);
        }
        if (!oauthProbeError && credError) {
          oauthProbeError = credError;
        }
      }

      // Strictly distinguish an actual stored API key string vs an env-only stored
      // identity configuration (e.g. Vertex `{ type: "api_key", env: { GOOGLE_CLOUD_PROJECT, ... } }`).
      const hasStoredApiKey = Boolean(p.auth.apiKey && hasRealStoredApiKey(cred));
      const hasStoredConfig = Boolean(
        p.auth.apiKey && hasStoredApiEnvConfig(cred)
      );

      let apiKeyProbeError: string | undefined;
      let envApiKeySource: string | undefined;
      let ambientAuthSource: string | undefined;
      if (p.auth.apiKey) {
        if (envRes.status === "fulfilled") {
          const classified = classifyNonStoredApiAuth(envRes.value?.source);
          envApiKeySource = classified.envApiKeySource;
          ambientAuthSource = classified.ambientAuthSource;
        } else {
          apiKeyProbeError = formatErr(envRes.reason);
        }
        if (apiKeyRes.status === "rejected" && !apiKeyProbeError) {
          apiKeyProbeError = formatErr(apiKeyRes.reason);
        }
        if (credError && !apiKeyProbeError) {
          apiKeyProbeError = credError;
        }
      }

      const apiKeyAuthenticated = Boolean(
        p.auth.apiKey &&
          apiKeyRes.status === "fulfilled" &&
          Boolean(apiKeyRes.value)
      );

      // When authenticated via stored env-only identity config (e.g. Vertex ADC
      // configured in auth.json without a real API key or process.env vars),
      // classify it under ambientAuthSource rather than hasStoredApiKey.
      if (
        apiKeyAuthenticated &&
        !hasStoredApiKey &&
        !envApiKeySource &&
        !ambientAuthSource &&
        apiKeyRes.status === "fulfilled"
      ) {
        const fromResolved = classifyNonStoredApiAuth(apiKeyRes.value?.source);
        if (fromResolved.envApiKeySource) {
          envApiKeySource = fromResolved.envApiKeySource;
        } else if (fromResolved.ambientAuthSource) {
          ambientAuthSource = fromResolved.ambientAuthSource;
        } else if (hasStoredConfig) {
          ambientAuthSource = "stored identity config";
        }
      }

      // Channel-independent model lists: never let one channel's credential
      // (e.g. GitHub Copilot OAuth availableModelIds) truncate the other channel!
      const rawModels = p.getModels();
      const oauthCred = cred?.type === "oauth" ? cred : undefined;
      const apiKeyCred = cred?.type === "api_key" ? cred : undefined;

      const oauthFiltered = p.auth.oauth
        ? oauthAuthenticated && p.filterModels
          ? p.filterModels(rawModels, oauthCred)
          : rawModels
        : [];
      const apiKeyFiltered = p.auth.apiKey
        ? apiKeyAuthenticated && p.filterModels
          ? p.filterModels(rawModels, apiKeyCred)
          : rawModels
        : [];

      return {
        id: p.id,
        name: p.name,
        hasOAuth: Boolean(p.auth.oauth),
        oauthName: p.auth.oauth?.name,
        hasApiKey: Boolean(p.auth.apiKey),
        oauthAuthenticated,
        hasStoredApiKey,
        hasStoredConfig,
        ...(envApiKeySource ? { envApiKeySource } : {}),
        ...(ambientAuthSource ? { ambientAuthSource } : {}),
        apiKeyAuthenticated,
        ...(oauthProbeError ? { oauthProbeError } : {}),
        ...(apiKeyProbeError ? { apiKeyProbeError } : {}),
        oauthModels: toCatalogModels(oauthFiltered),
        apiKeyModels: toCatalogModels(apiKeyFiltered),
      };
    })
  );

  const summaries: ProviderSummary[] = settledProviders.map((res, idx) => {
    if (res.status === "fulfilled") {
      return res.value;
    }
    const p = all[idx];
    const errMsg = formatErr(res.reason);
    const rawModels = p.getModels();
    return {
      id: p.id,
      name: p.name,
      hasOAuth: Boolean(p.auth.oauth),
      oauthName: p.auth.oauth?.name,
      hasApiKey: Boolean(p.auth.apiKey),
      oauthAuthenticated: false,
      hasStoredApiKey: false,
      hasStoredConfig: false,
      apiKeyAuthenticated: false,
      ...(p.auth.oauth ? { oauthProbeError: errMsg } : {}),
      ...(p.auth.apiKey ? { apiKeyProbeError: errMsg } : {}),
      oauthModels: p.auth.oauth ? toCatalogModels(rawModels) : [],
      apiKeyModels: p.auth.apiKey ? toCatalogModels(rawModels) : [],
    };
  });

  summaries.sort((a, b) => {
    const aAuth = a.oauthAuthenticated || a.apiKeyAuthenticated ? 0 : 1;
    const bAuth = b.oauthAuthenticated || b.apiKeyAuthenticated ? 0 : 1;
    if (aAuth !== bAuth) return aAuth - bAuth;

    const aO = OAUTH_PRIORITY.indexOf(a.id);
    const bO = OAUTH_PRIORITY.indexOf(b.id);
    if (aO !== -1 || bO !== -1) {
      if (aO === -1) return 1;
      if (bO === -1) return -1;
      return aO - bO;
    }

    const aP = POPULAR_KEY_PRIORITY.indexOf(a.id);
    const bP = POPULAR_KEY_PRIORITY.indexOf(b.id);
    if (aP !== -1 || bP !== -1) {
      if (aP === -1) return 1;
      if (bP === -1) return -1;
      return aP - bP;
    }

    return a.name.localeCompare(b.name);
  });

  return {
    authFilePath: registries.authFilePath(),
    ...(authStoreError ? { authStoreError } : {}),
    providers: summaries,
  };
}
