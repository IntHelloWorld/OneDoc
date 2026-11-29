import { useAppStore } from "../../store/useAppStore";
import { validateProviderExecution } from "../providerUtils";
import { isTauriRuntime, piSendCommand } from "../tauriBridge";
import type { ProviderConfig } from "../../types/agent";
import {
  validateClearApiKeyAck,
  validateListProvidersAck,
  validateLogoutAck,
  validateSetApiKeyAck,
  type ClearApiKeyResult,
  type LogoutResult,
  type SetApiKeyResult,
} from "./ackValidators";
import { assertSameOriginRequestUrl } from "./browserFallback";
import { sendPiCommandWithAck } from "./rpcTransport";
import {
  agentRuntime,
  getProviderConfigSignature,
  isSidecarInstanceExited,
  isStoredLegacyMigrationPending,
  pendingConnTests,
} from "./runtimeState";
import { ensurePiSidecarWired } from "./sidecarLifecycle";

export type { ClearApiKeyResult, LogoutResult, SetApiKeyResult };

export async function testPiProviderConnection(
  cfg: ProviderConfig
): Promise<{ ok: boolean; message: string }> {
  const desktop = isTauriRuntime();
  const check = validateProviderExecution(cfg, {
    isDesktop: desktop,
    catalog: useAppStore.getState().providerCatalog,
    migrationPending: isStoredLegacyMigrationPending(),
  });

  if (!desktop) {
    if (!check.ok || !check.chatCompletionsUrl) {
      return {
        ok: false,
        message: check.reason || "浏览器预览模式不支持当前模型配置",
      };
    }
    const endpoint = assertSameOriginRequestUrl(
      check.chatCompletionsUrl,
      check.origin
    );
    const resp = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        ...(cfg.apiKey.trim()
          ? { Authorization: `Bearer ${cfg.apiKey.trim()}` }
          : {}),
      },
      body: JSON.stringify({
        model: cfg.model.trim(),
        messages: [{ role: "user", content: "OK" }],
        max_tokens: 5,
      }),
    });
    if (resp.redirected || (resp.status >= 300 && resp.status < 400)) {
      throw new Error("私有端点连接测试返回重定向，已拒绝跟随");
    }
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return { ok: true, message: "浏览器直连测试成功 (OpenAI Completions)" };
  }

  if (!check.ok) {
    return {
      ok: false,
      message: check.reason || "当前模型配置未就绪",
    };
  }

  await ensurePiSidecarWired();
  const requestId = `conn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const initialInstanceId = agentRuntime.currentSidecarInstanceId;
  return new Promise((resolve) => {
    const waiter = {
      instanceId: initialInstanceId as number | null,
      deliveryState: "pending" as "pending" | "delivered",
      resolve,
      timer: globalThis.setTimeout(() => {
        pendingConnTests.delete(requestId);
        resolve({ ok: false, message: "连接测试超时 (25s)" });
      }, 25000),
    };

    pendingConnTests.set(requestId, waiter);
    void piSendCommand(
      {
        type: "test_connection",
        requestId,
        mode: cfg.mode,
        provider: cfg.id || "anthropic",
        api: cfg.api || "openai-completions",
        baseUrl:
          cfg.mode === "custom" ? check.normalizedBaseUrl || cfg.baseUrl : "",
        apiKey: cfg.mode === "custom" ? cfg.apiKey : "",
        model: cfg.model,
      },
      initialInstanceId
    ).then(
      (deliveredId) => {
        const resolvedId =
          typeof deliveredId === "number" &&
          Number.isInteger(deliveredId) &&
          deliveredId > 0
            ? deliveredId
            : initialInstanceId ?? agentRuntime.currentSidecarInstanceId;
        if (
          resolvedId !== null &&
          !isSidecarInstanceExited(resolvedId) &&
          (agentRuntime.currentSidecarInstanceId === null ||
            resolvedId > agentRuntime.currentSidecarInstanceId)
        ) {
          agentRuntime.currentSidecarInstanceId = resolvedId;
        }
        if (!pendingConnTests.has(requestId)) {
          return;
        }
        waiter.instanceId = resolvedId;
        waiter.deliveryState = "delivered";
        if (resolvedId !== null && isSidecarInstanceExited(resolvedId)) {
          globalThis.clearTimeout(waiter.timer);
          pendingConnTests.delete(requestId);
          resolve({
            ok: false,
            message: `Pi Sidecar 实例 #${resolvedId} 连接已断开`,
          });
        }
      },
      (err) => {
        if (!pendingConnTests.has(requestId)) {
          return;
        }
        globalThis.clearTimeout(waiter.timer);
        pendingConnTests.delete(requestId);
        resolve({ ok: false, message: String(err) });
      }
    );
  });
}

export async function refreshPiProviders(): Promise<void> {
  if (!isTauriRuntime()) return;
  await ensurePiSidecarWired();
  await sendPiCommandWithAck(
    { type: "list_providers" },
    15000,
    validateListProvidersAck,
    undefined,
    { expectedInstanceId: agentRuntime.currentSidecarInstanceId }
  );
}

export async function startPiLogin(
  providerId: string,
  providerName: string,
  authType: "oauth" | "api_key" = "oauth"
): Promise<void> {
  if (!isTauriRuntime()) {
    useAppStore
      .getState()
      .showToast("info", "订阅账号 OAuth 登录仅在 Tauri 桌面端可用");
    return;
  }
  await ensurePiSidecarWired();
  const loginId = `login-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const generation = ++agentRuntime.activeLoginGeneration;
  const targetInstanceId = agentRuntime.currentSidecarInstanceId;
  const initialConfigSig = getProviderConfigSignature(
    useAppStore.getState().providerConfig
  );
  agentRuntime.activeLoginIntent = {
    loginId,
    generation,
    activationVersion: agentRuntime.configActivationVersion,
    initialConfigSig,
    providerId,
    authType,
    instanceId: targetInstanceId,
  };
  useAppStore.getState().setAuthFlow({
    loginId,
    providerId,
    providerName,
    progressMessages: ["正在初始化认证流程..."],
    status: "running",
  });
  try {
    await piSendCommand(
      {
        type: "login_start",
        loginId,
        providerId,
        authType,
      },
      targetInstanceId
    );
  } catch (err) {
    if (
      agentRuntime.activeLoginIntent?.loginId === loginId &&
      agentRuntime.activeLoginIntent?.generation === generation
    ) {
      agentRuntime.activeLoginIntent = null;
    }
    useAppStore.getState().setAuthFlow((prev) =>
      prev?.loginId === loginId
        ? {
            ...prev,
            status: "error",
            error: err instanceof Error ? err.message : String(err),
          }
        : prev
    );
    throw err;
  }
}

export async function respondPiLoginPrompt(
  promptId: string,
  value?: string,
  cancelled?: boolean
): Promise<void> {
  if (!isTauriRuntime()) return;
  const targetInstanceId =
    agentRuntime.activeLoginIntent?.instanceId ?? agentRuntime.currentSidecarInstanceId;
  useAppStore.getState().setAuthFlow((prev) =>
    prev ? { ...prev, prompt: undefined } : prev
  );
  await piSendCommand(
    {
      type: "login_prompt_response",
      promptId,
      value,
      cancelled,
    },
    targetInstanceId
  );
}

export async function cancelPiLogin(): Promise<void> {
  const flow = useAppStore.getState().authFlow;
  const targetInstanceId =
    agentRuntime.activeLoginIntent?.instanceId ?? agentRuntime.currentSidecarInstanceId;
  // Advance login generation immediately so any in-flight completion for the
  // cancelled loginId is ignored even before sidecar processes login_cancel.
  agentRuntime.activeLoginGeneration += 1;
  agentRuntime.activeLoginIntent = null;
  useAppStore.getState().setAuthFlow(null);
  if (
    flow &&
    isTauriRuntime() &&
    targetInstanceId !== null &&
    !isSidecarInstanceExited(targetInstanceId)
  ) {
    try {
      await piSendCommand(
        { type: "login_cancel", loginId: flow.loginId },
        targetInstanceId
      );
    } catch (err) {
      console.warn("[agentEngine] cancelPiLogin send failed:", err);
    }
  }
}


export async function logoutPiProvider(
  providerId: string,
  authType?: "oauth" | "api_key"
): Promise<LogoutResult> {
  if (!isTauriRuntime()) {
    throw new Error("本地凭证注销仅在 Tauri 桌面端可用");
  }
  await ensurePiSidecarWired();
  const result = await sendPiCommandWithAck(
    {
      type: "logout",
      providerId,
      ...(authType ? { authType } : {}),
    },
    15000,
    validateLogoutAck
  );
  if (result.committed && !result.catalogRefreshed) {
    useAppStore
      .getState()
      .showToast(
        "info",
        `凭证变更已落盘，但目录刷新失败（${
          result.catalogError || "未知错误"
        }），正在重试刷新`
      );
    void refreshPiProviders().catch((err) => {
      console.warn(
        "[agentEngine] Retry refreshPiProviders failed after logout:",
        err
      );
    });
    return result;
  }
  const msg =
    result.reason === "type_mismatch"
      ? `${providerId} 当前凭证类型已变更，未执行误删`
      : !result.removed
      ? `${providerId} 无可清除的本地凭证`
      : authType === "oauth"
      ? `已退出 ${providerId} 订阅账号登录`
      : authType === "api_key"
      ? `已清除 ${providerId} 本地 API Key`
      : `已注销 ${providerId} 本地凭证`;
  useAppStore.getState().showToast("info", msg);
  return result;
}

export async function setPiProviderApiKey(
  providerId: string,
  apiKey: string
): Promise<SetApiKeyResult> {
  if (!isTauriRuntime()) {
    throw new Error("内置 API 服务商密钥保存仅在 Tauri 桌面端可用");
  }
  await ensurePiSidecarWired();
  const result = await sendPiCommandWithAck(
    {
      type: "set_api_key",
      providerId,
      apiKey,
    },
    15000,
    (data) => validateSetApiKeyAck(data, providerId)
  );
  if (result.committed && !result.catalogRefreshed) {
    useAppStore
      .getState()
      .showToast(
        "info",
        `已提交 ${providerId} 凭证至 auth.json，但目录刷新失败（${
          result.catalogError || "未知错误"
        }），正在重试刷新`
      );
    void refreshPiProviders().catch((err) => {
      console.warn(
        "[agentEngine] Retry refreshPiProviders failed after set_api_key:",
        err
      );
    });
    return result;
  }
  useAppStore
    .getState()
    .showToast(
      "success",
      result.cleared
        ? `已清除 ${providerId} 手动 API Key`
        : `已保存 ${providerId} API Key 至 auth.json`
    );
  return result;
}

export async function clearPiProviderApiKey(
  providerId: string
): Promise<ClearApiKeyResult> {
  if (!isTauriRuntime()) {
    throw new Error("内置 API 服务商密钥清除仅在 Tauri 桌面端可用");
  }
  await ensurePiSidecarWired();
  const result = await sendPiCommandWithAck(
    {
      type: "clear_api_key",
      providerId,
    },
    15000,
    (data) => validateClearApiKeyAck(data, providerId)
  );
  if (result.committed && !result.catalogRefreshed) {
    useAppStore
      .getState()
      .showToast(
        "info",
        `已提交清除 ${providerId} API Key，但目录刷新失败（${
          result.catalogError || "未知错误"
        }），正在重试刷新`
      );
    void refreshPiProviders().catch((err) => {
      console.warn(
        "[agentEngine] Retry refreshPiProviders failed after clear_api_key:",
        err
      );
    });
    return result;
  }
  const msg =
    result.reason === "type_mismatch"
      ? `${providerId} 当前凭证类型已变更，未执行误删`
      : result.reason === "key_cleared_env_preserved"
      ? result.removed
        ? `已清除 ${providerId} 手动 API Key（已保留本地身份/环境配置）`
        : `${providerId} 无手动 API Key 可清除（已保留本地身份/环境配置）`
      : result.removed
      ? `已清除 ${providerId} 本地 API Key`
      : `${providerId} 无可清除的本地 API Key`;
  useAppStore.getState().showToast("info", msg);
  return result;
}
