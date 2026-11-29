export type {
  AtomicCredentialStore,
  AtomicReplaceContext,
  AtomicReplaceImpl,
  ClearApiKeyReason,
  ClearApiKeyResult,
  ConditionalDeleteReason,
  ConditionalDeleteResult,
  FileCredentialStoreOptions,
  PosixAtomicReplaceHooks,
  WindowsAtomicReplaceHooks,
} from "./types.js";
export {
  getAuthFilePath,
  readAuthMapSync,
  resolveRealAuthFilePath,
  validateCredentialEntry,
} from "./pathAndSchema.js";
export { computeEffectiveUpdateLockMs } from "./lockManager.js";
export { atomicReplaceWindows } from "./atomicReplaceWindows.js";
export {
  atomicReplacePosix,
  writeBufferFullSync,
} from "./atomicReplacePosix.js";
export { FileCredentialStore } from "./fileCredentialStore.js";
