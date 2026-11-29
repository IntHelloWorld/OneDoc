import {
  createModels,
  type CredentialStore,
  type MutableModels,
} from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { FileCredentialStore, getAuthFilePath } from "./credentials/index.js";
import type { ProviderMode } from "./protocol/index.js";

function createScopedCredentialStore(
  base: CredentialStore,
  allowedType: "oauth" | "api_key"
): CredentialStore {
  return {
    async read(providerId, options) {
      const cred = await base.read(providerId, options);
      return cred?.type === allowedType ? cred : undefined;
    },
    async list(options) {
      const items = await base.list(options);
      return items.filter((item) => item.type === allowedType);
    },
    modify(providerId, fn, options) {
      return base.modify(providerId, fn, options);
    },
    delete(providerId, options) {
      return base.delete(providerId, options);
    },
  };
}

export const emptyCredentialStore: CredentialStore = {
  async read() {
    return undefined;
  },
  async list() {
    return [];
  },
  async modify() {
    return undefined;
  },
  async delete() {},
};

export interface ChannelRegistries {
  credentials: CredentialStore;
  authFilePath: () => string;
  piModels: MutableModels;
  oauthModels: MutableModels;
  apiKeyModels: MutableModels;
  envOnlyModels: MutableModels;
}

export function createChannelRegistries(
  store: CredentialStore,
  authFilePath: () => string = getAuthFilePath
): ChannelRegistries {
  const fullModels: MutableModels = builtinModels({ credentials: store });
  const oauthStore = createScopedCredentialStore(store, "oauth");
  const apiKeyStore = createScopedCredentialStore(store, "api_key");

  const oauthReg: MutableModels = createModels({ credentials: oauthStore });
  const apiKeyReg: MutableModels = createModels({ credentials: apiKeyStore });
  const envReg: MutableModels = createModels({
    credentials: emptyCredentialStore,
  });

  for (const p of fullModels.getProviders()) {
    if (p.auth.oauth) {
      oauthReg.setProvider({ ...p, auth: { oauth: p.auth.oauth } });
    }
    if (p.auth.apiKey) {
      apiKeyReg.setProvider({ ...p, auth: { apiKey: p.auth.apiKey } });
      envReg.setProvider({ ...p, auth: { apiKey: p.auth.apiKey } });
    }
  }

  return {
    credentials: store,
    authFilePath,
    piModels: fullModels,
    oauthModels: oauthReg,
    apiKeyModels: apiKeyReg,
    envOnlyModels: envReg,
  };
}

export const credentialStore = new FileCredentialStore();
export const defaultRegistries = createChannelRegistries(credentialStore, () =>
  credentialStore.getFilePath()
);
export const piModels: MutableModels = defaultRegistries.piModels;

export function getBuiltinModelsForMode(
  mode: Exclude<ProviderMode, "custom">,
  registries: ChannelRegistries = defaultRegistries
): MutableModels {
  switch (mode) {
    case "oauth":
      return registries.oauthModels;
    case "apikey":
      return registries.apiKeyModels;
    case "builtin":
      // Explicit legacy compatibility entry only; never reached via unknown mode fallback
      return registries.piModels;
  }
}
