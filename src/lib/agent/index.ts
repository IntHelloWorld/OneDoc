import { storeEvents } from "../../store/services/storeEvents";
import { refreshAgentSessions, switchDocumentSession } from "./sessionClient";

export { RpcCommandError, type RpcCommandOutcome } from "./ackValidators";
export {
  cancelPiLogin,
  clearPiProviderApiKey,
  logoutPiProvider,
  refreshPiProviders,
  respondPiLoginPrompt,
  setPiProviderApiKey,
  startPiLogin,
  testPiProviderConnection,
  type ClearApiKeyResult,
  type LogoutResult,
  type SetApiKeyResult,
} from "./authClient";
export {
  compactAgentSession,
  followUpAgentPrompt,
  resetAgentSession,
  sendAgentPrompt,
  steerAgentPrompt,
  stopAgentExecution,
} from "./agentRunner";
export {
  deleteAgentSession,
  loadAgentSession,
  refreshAgentSessions,
  switchDocumentSession,
  syncPiProviderConfig,
} from "./sessionClient";
export { ensurePiSidecarWired, initPiSidecar } from "./sidecarLifecycle";
export {
  executeTool,
  TOOL_EXECUTORS,
  type ToolExecutionOutcome,
  type ToolExecutor,
} from "./toolRegistry";

/**
 * Subscribe Agent session management to Store lifecycle events (`storeEvents`),
 * inverting control so `src/store/` never imports `src/lib/agent/`.
 * Returns an unsubscribe function suitable for React `useEffect` cleanup.
 */
export function bindAgentStoreLifecycle(): () => void {
  const offWorkspace = storeEvents.on("workspace:loaded", ({ onError }) => {
    void refreshAgentSessions().catch((err) => {
      if (onError) {
        onError(err);
      } else {
        console.error(
          "[agent] Failed to refresh agent sessions after loading workspace:",
          err
        );
      }
    });
  });

  const offDocument = storeEvents.on("document:switched", ({ docKey }) => {
    void switchDocumentSession(docKey);
  });

  return () => {
    offWorkspace();
    offDocument();
  };
}
