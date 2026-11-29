import type {
  AuthInteraction,
  AuthPrompt,
  AuthType,
  Models,
} from "@earendil-works/pi-ai";
import type {
  AtomicCredentialStore,
  ClearApiKeyResult,
  ConditionalDeleteResult,
} from "./credentials/index.js";
import type { RpcEvent, SerializedAuthPrompt } from "./protocol/index.js";
import { emitEvent } from "./transport.js";
import { listProvidersCatalog } from "./providerCatalog.js";

interface PendingPrompt {
  loginId: string;
  resolve: (value: string) => void;
  reject: (err: Error) => void;
}

export interface LogoutOperationResult extends ConditionalDeleteResult {
  committed: true;
  catalogRefreshed: boolean;
  catalogError?: string;
}

export interface SetApiKeyOperationResult {
  providerId: string;
  cleared: boolean;
  committed: true;
  catalogRefreshed: boolean;
  catalogError?: string;
  removed?: boolean;
  preservedEnv?: boolean;
  reason?: ClearApiKeyResult["reason"];
}

export interface ClearApiKeyOperationResult extends ClearApiKeyResult {
  providerId: string;
  cleared: boolean;
  committed: true;
  catalogRefreshed: boolean;
  catalogError?: string;
}

function formatErr(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class PiAuthManager {
  private activeLogins = new Map<string, AbortController>();
  private pendingPrompts = new Map<string, PendingPrompt>();
  private promptCounter = 0;

  constructor(
    private models: Models,
    private credentials: AtomicCredentialStore,
    private catalogLoader: typeof listProvidersCatalog = listProvidersCatalog,
    private emit: (ev: RpcEvent) => void = emitEvent
  ) {}

  async emitCatalog(): Promise<{
    authFilePath: string;
    providerCount: number;
    catalogRefreshed: boolean;
    authStoreError?: string;
  }> {
    const catalog = await this.catalogLoader();
    this.emit({
      type: "providers_catalog",
      authFilePath: catalog.authFilePath,
      ...(catalog.authStoreError
        ? { authStoreError: catalog.authStoreError }
        : {}),
      providers: catalog.providers,
    });
    return {
      authFilePath: catalog.authFilePath,
      providerCount: catalog.providers.length,
      catalogRefreshed: !catalog.authStoreError,
      ...(catalog.authStoreError
        ? { authStoreError: catalog.authStoreError }
        : {}),
    };
  }

  private async tryEmitCatalog(): Promise<{
    catalogRefreshed: boolean;
    catalogError?: string;
  }> {
    try {
      const info = await this.emitCatalog();
      if (info.authStoreError) {
        return {
          catalogRefreshed: false,
          catalogError: info.authStoreError,
        };
      }
      return { catalogRefreshed: true };
    } catch (err) {
      return {
        catalogRefreshed: false,
        catalogError: formatErr(err),
      };
    }
  }

  startLogin(loginId: string, providerId: string, authType: AuthType): void {
    const prev = this.activeLogins.get(loginId);
    if (prev) {
      prev.abort(new Error("Superseded by new login request"));
    }

    const controller = new AbortController();
    this.activeLogins.set(loginId, controller);

    const interaction: AuthInteraction = {
      signal: controller.signal,
      notify: (event) => {
        this.emit({ type: "auth_event", loginId, event });
      },
      prompt: (prompt: AuthPrompt) => {
        const promptId = `prompt-${++this.promptCounter}-${Date.now().toString(36)}`;
        const serialized: SerializedAuthPrompt =
          prompt.type === "select"
            ? {
                type: "select",
                message: prompt.message,
                options: prompt.options.map((o) => ({
                  id: o.id,
                  label: o.label,
                  description: o.description,
                })),
              }
            : {
                type: prompt.type,
                message: prompt.message,
                placeholder: prompt.placeholder,
              };

        return new Promise<string>((resolve, reject) => {
          const onPromptSignalAbort = () => {
            if (this.pendingPrompts.delete(promptId)) {
              this.emit({
                type: "auth_prompt_cancelled",
                loginId,
                promptId,
              });
              reject(
                prompt.signal?.reason instanceof Error
                  ? prompt.signal.reason
                  : new Error("登录交互已自动完成或取消")
              );
            }
          };

          if (prompt.signal?.aborted) {
            reject(new Error("登录交互已取消"));
            return;
          }

          prompt.signal?.addEventListener("abort", onPromptSignalAbort, {
            once: true,
          });

          this.pendingPrompts.set(promptId, {
            loginId,
            resolve: (val) => {
              prompt.signal?.removeEventListener("abort", onPromptSignalAbort);
              resolve(val);
            },
            reject: (err) => {
              prompt.signal?.removeEventListener("abort", onPromptSignalAbort);
              reject(err);
            },
          });

          this.emit({
            type: "auth_prompt",
            loginId,
            promptId,
            prompt: serialized,
          });
        });
      },
    };

    void (async () => {
      try {
        const cred = await this.models.login(providerId, authType, interaction, {
          agentName: "OneDoc",
        });
        this.emit({
          type: "auth_complete",
          loginId,
          providerId,
          credentialType: cred.type,
        });
        // Catalog refresh failure must NEVER retroactively emit auth_error after
        // the login credential has already committed and auth_complete was sent.
        const refresh = await this.tryEmitCatalog();
        if (!refresh.catalogRefreshed) {
          process.stderr.write(
            `[pi-sidecar] post-login catalog refresh failed: ${refresh.catalogError}\n`
          );
        }
      } catch (err) {
        const msg = formatErr(err);
        this.emit({
          type: "auth_error",
          loginId,
          providerId,
          error: msg,
        });
      } finally {
        if (this.activeLogins.get(loginId) === controller) {
          this.activeLogins.delete(loginId);
        }
        for (const [pid, p] of this.pendingPrompts.entries()) {
          if (p.loginId === loginId) {
            this.pendingPrompts.delete(pid);
          }
        }
      }
    })();
  }

  respondPrompt(promptId: string, value?: string, cancelled?: boolean): void {
    const entry = this.pendingPrompts.get(promptId);
    if (!entry) return;
    this.pendingPrompts.delete(promptId);
    if (cancelled) {
      entry.reject(new Error("用户取消了登录输入"));
    } else {
      entry.resolve(value ?? "");
    }
  }

  cancelLogin(loginId: string): void {
    const ctrl = this.activeLogins.get(loginId);
    if (ctrl) {
      ctrl.abort(new Error("用户取消登录"));
      this.activeLogins.delete(loginId);
    }
    for (const [pid, p] of this.pendingPrompts.entries()) {
      if (p.loginId === loginId) {
        this.pendingPrompts.delete(pid);
        p.reject(new Error("用户取消登录"));
      }
    }
  }

  /**
   * Separates credential commit (disk deletion) from subsequent catalog refresh:
   * - If disk deletion fails, throws so RPC reports `ok: false`.
   * - Once committed on disk, a catalog refresh failure returns structured
   *   `{ committed: true, catalogRefreshed: false, catalogError }` instead of
   *   misreporting the committed deletion as a write failure.
   */
  async logout(
    providerId: string,
    authType?: "oauth" | "api_key"
  ): Promise<LogoutOperationResult> {
    const trimmedProvider = providerId?.trim();
    if (!trimmedProvider) {
      throw new Error("未指定要注销的服务商 ID");
    }
    const result = authType
      ? await this.credentials.deleteIfType(trimmedProvider, authType)
      : await this.credentials.deleteWithResult(trimmedProvider);
    const refresh = await this.tryEmitCatalog();
    return {
      ...result,
      committed: true,
      catalogRefreshed: refresh.catalogRefreshed,
      ...(refresh.catalogError ? { catalogError: refresh.catalogError } : {}),
    };
  }

  /**
   * Single-lock atomic clear of a stored API key while preserving any latest
   * `env` identity config written concurrently (e.g. Vertex project/location).
   */
  async clearApiKey(providerId: string): Promise<ClearApiKeyOperationResult> {
    const trimmedProvider = providerId?.trim();
    if (!trimmedProvider) {
      throw new Error("未指定服务商 ID");
    }
    const provider = this.models.getProvider(trimmedProvider);
    if (!provider || !provider.auth.apiKey) {
      throw new Error(`服务商 "${trimmedProvider}" 不支持 API Key 通道`);
    }
    const clearResult = await this.credentials.clearApiKey(trimmedProvider);
    const refresh = await this.tryEmitCatalog();
    return {
      providerId: trimmedProvider,
      ...clearResult,
      cleared: clearResult.removed,
      committed: true,
      catalogRefreshed: refresh.catalogRefreshed,
      ...(refresh.catalogError ? { catalogError: refresh.catalogError } : {}),
    };
  }

  /**
   * Separates credential commit (disk write/clear) from subsequent catalog refresh,
   * and preserves any stored `env` identity config in a single lock transaction
   * when saving or clearing a key.
   */
  async setApiKey(
    providerId: string,
    apiKey: string
  ): Promise<SetApiKeyOperationResult> {
    const trimmedProvider = providerId?.trim();
    if (!trimmedProvider) {
      throw new Error("未指定服务商 ID");
    }
    const provider = this.models.getProvider(trimmedProvider);
    if (!provider || !provider.auth.apiKey) {
      throw new Error(`服务商 "${trimmedProvider}" 不支持 API Key 通道`);
    }
    const trimmed = apiKey.trim();
    if (!trimmed) {
      // Single-lock atomic clear preserving any concurrently written `env` config.
      const clearResult = await this.credentials.clearApiKey(trimmedProvider);
      const refresh = await this.tryEmitCatalog();
      return {
        providerId: trimmedProvider,
        cleared: true,
        removed: clearResult.removed,
        preservedEnv: clearResult.preservedEnv,
        reason: clearResult.reason,
        committed: true,
        catalogRefreshed: refresh.catalogRefreshed,
        ...(refresh.catalogError ? { catalogError: refresh.catalogError } : {}),
      };
    }

    await this.credentials.modify(trimmedProvider, async (current) => ({
      ...(current?.type === "api_key" && current.env
        ? { env: { ...current.env } }
        : {}),
      type: "api_key",
      key: trimmed,
    }));

    const refresh = await this.tryEmitCatalog();
    return {
      providerId: trimmedProvider,
      cleared: false,
      committed: true,
      catalogRefreshed: refresh.catalogRefreshed,
      ...(refresh.catalogError ? { catalogError: refresh.catalogError } : {}),
    };
  }
}
