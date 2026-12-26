import type { DocumentFieldInput } from "../lib/templateFields";
import type {
  AgentMessage,
  AttachedContextFile,
  AuthUiState,
  PiSidecarStatus,
  ProviderCatalogItem,
  ProviderConfig,
  SessionSummary,
} from "../types/agent";
import type {
  DocBlock,
  DocDocument,
  LintReport,
  MultiBodyGap,
  MultiBodyOperation,
  OdManifest,
  OdSaveResult,
  PdfExportResult,
  PendingDiff,
  RecoveryDraft,
  RenderEnginePreference,
  RepeatRowChange,
} from "../types/document";
import type {
  DeleteDotxTemplateRequest,
  DocStyleOverrides,
  DotxTemplateEntry,
  DocxStyleAnalysis,
  MultiBodyKey,
  SaveAsTemplateRequest,
  StudioTemplateSaveRequest,
  StudioTemplateSaveResult,
  StyleOverrideConflict,
  StyleProfile,
  TemplateEditCopySessionInfo,
  TemplateFieldSchemaDiff,
  TemplateLeakAuditReport,
  TemplateLeakAuditRequest,
  TemplateReloadDiff,
  TemplateSkeleton,
  TemplateSnippet,
} from "../types/style";
import type { FileKind, FileTreeNode, ViewMode } from "../types/workspace";
import type { ChangedNumberReferenceHit } from "../lib/numbering";
import type {
  FileSaveCoordinator,
  SaveWriteIntent,
  WorkspaceScanCoordinator,
  WorkspaceScanError,
  WorkspaceWatchDegraded,
} from "../lib/workspace";
import type { HistoryManager } from "./services/historyManager";
import type { MultiBodyCommand } from "./services/multiBodyCommands";
import type { OutputTicket } from "./services/multiBodyOutput";

export type OdRecoveryDraft = RecoveryDraft;

export interface ToastNotice {
  id: number;
  type: "success" | "error" | "info";
  text: string;
}

export interface TemplateUpgradeBanner {
  templateId: string;
  templateName: string;
  conflicts: StyleOverrideConflict[];
  shellHashChanged?: boolean;
  fieldDiff?: TemplateFieldSchemaDiff;
  skeletonChanged?: boolean;
  snippetsChanged?: boolean;
  dotxEntry?: DotxTemplateEntry;
}

export interface PendingStyleAnalysis {
  sourcePath: string;
  mode: "extract" | "convert";
  analysis: DocxStyleAnalysis;
}

export interface PendingConvertOutputHint {
  sourcePath: string;
  outputName: string;
}

export type StudioEntryIntent =
  | "from_exemplar"
  | "attach_exemplar"
  | "browse_builtin"
  | "edit_saved_template"
  | "tune_active_doc";

export type TemplateStudioMode =
  | "create_from_word"
  | "edit_library"
  | "tune_active_doc";

export type TemplateStudioTab = "segment" | "fields" | "global";

export interface TemplateStudioContext {
  mode: TemplateStudioMode;
  intent?: StudioEntryIntent;
  templateId?: string;
  sourceDocxPath?: string;
  initialTab?: TemplateStudioTab;
}

export interface PendingCreateFromTemplate {
  docBaseName: string;
  entry: DotxTemplateEntry;
  openAgentPanel: boolean;
}

export interface CreateDocumentFileOptions {
  templateId?: string;
  nativeEntry?: DotxTemplateEntry;
  autoIncrementOnExists?: boolean;
  targetDir?: string;
  requireCleanSource?: boolean;
}

export interface OpenFileNodeOptions {
  requireCleanSource?: boolean;
  expectedSource?: {
    docId: string;
    path: string | null;
    editRevision: number;
  };
}

export interface MultiBodyProposal {
  key: MultiBodyKey;
  parentToken?: string;
  operations: MultiBodyOperation[];
}

export interface AppState {
  workspacePath: string | null;
  fileTree: FileTreeNode[];
  workspaceScanError: WorkspaceScanError | null;
  workspaceWatchDegraded: WorkspaceWatchDegraded | null;
  workspaceWatchNonce: number;
  activeFilePath: string | null;
  activeFileName: string;
  activeFileKind: FileKind | "welcome";
  activeFileDeletedOnDisk: boolean;
  activeFileSyncUncertain: boolean;
  editRevision: number;
  document: DocDocument;
  rawText: string;
  isDirty: boolean;
  viewMode: ViewMode;
  zoom: number;
  docContentVersion: number;
  styleVersion: number;

  stylesLoaded: boolean;
  activeStyleId: string;
  dotxTemplates: DotxTemplateEntry[];
  activeNativeTemplate: DotxTemplateEntry | null;
  pendingDoubleNumbering: DotxTemplateEntry | null;
  resolvedDoubleNumberingKeys: Record<string, "native" | "suppress">;
  pendingClearDotxOnSave: boolean;
  activeEditCopySession: TemplateEditCopySessionInfo | null;
  pendingTemplateReloadDiff: TemplateReloadDiff | null;
  saveAsTemplateModalOpen: boolean;
  templateSnapshot: StyleProfile;
  docOverrides: DocStyleOverrides;
  /** Atomically derived effective style (`templateSnapshot` + `docOverrides`). */
  effectiveStyle: StyleProfile;
  odManifest: OdManifest | null;
  odDiskRevision: string | undefined;
  odDocXml: string;
  odAssets: Record<string, string>;
  odCorruptError: string | null;
  pendingOdRecoveryDraft: OdRecoveryDraft | null;
  templateUpgradeBanner: TemplateUpgradeBanner | null;
  pendingStyleAnalysis: PendingStyleAnalysis | null;
  pendingConvertOutputHint: PendingConvertOutputHint | null;
  lastRenumberRefHits: ChangedNumberReferenceHit[];

  pendingDiff: PendingDiff | null;
  undoStack: DocDocument[];
  redoStack: DocDocument[];
  selectedBlockIds: string[];

  autoSaveEnabled: boolean;
  lastSavedAt: string | null;
  pendingSwitchNode: FileTreeNode | null;
  pendingCreateFromTemplate: PendingCreateFromTemplate | null;
  scrollToBlockId: { id: string; nonce: number } | null;

  findReplaceOpen: boolean;
  findReplaceMode: "find" | "replace";
  findQuery: string;
  replaceQuery: string;

  lintReport: LintReport | null;
  lintRunning: boolean;

  sidebarTab: "files" | "outline" | "lint";
  printRequestedNonce: number;

  attachedFiles: AttachedContextFile[];
  messages: AgentMessage[];
  sessions: SessionSummary[];
  activeSessionId: string | null;
  isAgentRunning: boolean;
  activeRequestId: string | null;
  providerConfig: ProviderConfig;
  piSidecarStatus: PiSidecarStatus;
  queuedSteerCount: number;
  providerCatalog: ProviderCatalogItem[];
  authFilePath: string;
  authFlow: AuthUiState | null;

  agentPanelOpen: boolean;
  styleStudioOpen: boolean;
  templateStudioContext: TemplateStudioContext | null;
  settingsOpen: boolean;
  renderEnginePreference: RenderEnginePreference;
  toast: ToastNotice | null;

  showToast: (type: ToastNotice["type"], text: string) => void;
  clearToast: () => void;

  getAllStyles: () => StyleProfile[];
  getActiveStyle: () => StyleProfile;

  setViewMode: (mode: ViewMode) => void;
  setZoom: (zoom: number) => void;
  setAgentPanelOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  setPendingCreateFromTemplate: (
    pending: PendingCreateFromTemplate | null
  ) => void;
  setStyleStudioOpen: (open: boolean) => void;
  openTemplateStudio: (context?: TemplateStudioContext) => void;
  closeTemplateStudio: () => void;
  setSettingsOpen: (open: boolean) => void;
  setRenderEnginePreference: (pref: RenderEnginePreference) => void;
  setProviderConfig: (cfg: ProviderConfig) => void;
  setAutoSaveEnabled: (enabled: boolean) => void;
  setSidebarTab: (tab: "files" | "outline" | "lint") => void;
  requestScrollToBlock: (blockId: string) => void;
  triggerPrintFallback: () => void;

  setFindReplaceOpen: (open: boolean, mode?: "find" | "replace") => void;
  setFindQuery: (query: string) => void;
  setReplaceQuery: (query: string) => void;
  replaceAllInDocument: (
    find: string,
    replace: string,
    caseSensitive?: boolean
  ) => number;

  runDocumentLint: () => Promise<LintReport>;
  applyLintAutoFix: (issueIds?: string[]) => number;
  renumberCurrentDocument: () => number;

  initInstalledStyles: () => Promise<void>;
  setActiveStyleId: (styleId: string) => boolean;
  switchDocumentTemplate: (
    styleId: string,
    opts?: { keepOverrides?: boolean; autoRenumber?: boolean }
  ) => boolean;
  applyStyleToCurrentDoc: (
    editedProfile: StyleProfile,
    headingNumberingMode?: "native" | "suppress"
  ) => boolean;
  resetStyleOverride: (pointer?: string) => boolean;
  syncUpgradedTemplate: (
    resolutions?: Record<string, "override" | "template">
  ) => boolean;
  dismissTemplateUpgradeBanner: () => void;
  saveStyleProfile: (profile: StyleProfile) => Promise<StyleProfile | null>;
  installEmbeddedTemplate: () => Promise<StyleProfile | null>;
  importDotxTemplateDialog: (explicitPath?: string) => Promise<DotxTemplateEntry | null>;
  deleteDotxTemplateItem: (request: DeleteDotxTemplateRequest) => Promise<boolean>;
  resolveDoubleNumberingChoice: (
    templateId: string,
    mode: "native" | "suppress"
  ) => Promise<void>;
  clearPendingDoubleNumbering: () => void;
  setSaveAsTemplateModalOpen: (open: boolean) => void;
  startEditDotxInWord: (
    templateId?: string
  ) => Promise<TemplateEditCopySessionInfo | null>;
  reloadDotxEditCopySession: () => Promise<TemplateReloadDiff | null>;
  confirmDotxUpgradeDiff: (
    resolutions?: Record<string, "override" | "template">
  ) => Promise<DotxTemplateEntry | null>;
  cancelPendingTemplateReload: () => Promise<void>;
  cancelActiveEditCopySession: () => Promise<void>;
  updateDotxPayload: (params: {
    templateId: string;
    skeleton?: TemplateSkeleton;
    clearSkeleton?: boolean;
    snippets?: TemplateSnippet[];
    clearSnippets?: boolean;
  }) => Promise<DotxTemplateEntry | null>;
  saveCurrentDocAsDotxTemplate: (
    request: SaveAsTemplateRequest
  ) => Promise<DotxTemplateEntry | null>;
  auditStudioTemplateLeak: (
    request: TemplateLeakAuditRequest
  ) => Promise<TemplateLeakAuditReport | null>;
  commitStudioTemplateSave: (
    request: StudioTemplateSaveRequest
  ) => Promise<
    | { result: StudioTemplateSaveResult; error?: undefined }
    | { result: null; error: string }
  >;
  exportStudioOdtplTemplate: (params: {
    templateId: string;
    defaultName: string;
    expectedRevision?: string;
    profileOverride?: StyleProfile;
    headingNumberingMode?: "native" | "suppress";
    stripMetadata?: boolean;
    explicitOutputPath?: string;
  }) => Promise<string | null>;
  insertTemplateSnippet: (snippet: TemplateSnippet) => boolean;
  insertMultiBodySnippet: (key: MultiBodyKey, gap: MultiBodyGap, snippet: TemplateSnippet) => Promise<boolean>;
  extractStyleFromDocxDialog: (explicitPath?: string) => Promise<StyleProfile | null>;
  startAnalyzeDocxForStyle: (docxPath?: string) => Promise<DocxStyleAnalysis | null>;
  startAnalyzeDocxForConvert: (docxPath: string) => Promise<DocxStyleAnalysis | null>;
  clearPendingStyleAnalysis: () => void;
  setPendingConvertOutputHint: (
    sourcePath: string,
    outputName: string | null
  ) => void;
  consumePendingConvertOutputHint: (sourcePath: string) => string | null;
  confirmExtractStyleWithMapping: (
    profileName: string,
    mapping: Record<string, string>
  ) => Promise<StyleProfile | null>;
  convertDocxToOd: (
    docxPath: string,
    targetStyle: StyleProfile,
    roleOverrides?: Record<string, string>,
    outputName?: string
  ) => Promise<string | null>;

  toggleBlockSelection: (blockId: string, multi?: boolean) => void;
  setMultiBodySelection: (key: MultiBodyKey, ids: readonly string[]) => void;
  clearSelection: () => void;
  insertBlockAfterSelected: (block: DocBlock) => void;
  editMultiBody: (
    key: MultiBodyKey, operations: MultiBodyOperation[], typing?: boolean, onError?: (message: string) => void
  ) => Promise<boolean>;
  runMultiBodyCommand: (key: MultiBodyKey, command: MultiBodyCommand) => Promise<boolean>;
  updateDocument: (doc: DocDocument, pushUndo?: boolean) => boolean;
  editRepeatRow: (revision: string, change: RepeatRowChange) => boolean;
  updateDocumentField: (key: string, value: DocumentFieldInput) => void;
  updateDocumentFields: (fields: Record<string, string>, pushUndo?: boolean) => void;
  updateRawText: (text: string) => void;
  updateOdDocXml: (nextXml: string, opts?: { normalize?: boolean }) => boolean;
  flushOdRecoveryDraft: () => void;
  restoreOdRecoveryDraft: () => Promise<void>;
  discardOdRecoveryDraft: () => void;
  undo: () => void | Promise<void>;
  redo: () => void | Promise<void>;

  proposeWritingBatch: (request: Record<string,unknown>) => string | null;
  applyAgentProposal: {
    (summary: string, proposedBlocks: DocBlock[], newTitle?: string, proposedFields?: Record<string, string>): string | null;
    (summary: string, proposal: MultiBodyProposal): Promise<string | null>;
  };
  decideMultiBodyReview: (key: MultiBodyKey, token: string, unitIds: string[], accept: boolean) => Promise<void>;
  acceptDiffEntry: (key: string) => void;
  rejectDiffEntry: (key: string) => void;
  acceptAllDiffs: () => void;
  rejectAllDiffs: () => void;

  openWorkspaceDialog: () => Promise<void>;
  loadWorkspace: (path: string) => Promise<void>;
  refreshFileTree: () => Promise<void>;
  setWorkspaceWatchDegraded: (degraded: WorkspaceWatchDegraded | null) => void;
  retryWorkspaceWatch: () => void;
  createDemoWorkspace: () => Promise<void>;
  openFileNode: (
    node: FileTreeNode,
    opts?: OpenFileNodeOptions
  ) => Promise<void>;
  requestOpenFileNode: (node: FileTreeNode) => Promise<void>;
  invalidatePendingFileSwitch: () => void;
  confirmSwitchFile: (action: "save" | "discard" | "cancel") => Promise<void>;
  createNewDocumentFile: (
    name: string,
    kind?: "od" | "md" | "txt",
    opts?: CreateDocumentFileOptions
  ) => Promise<boolean>;
  createOdFromSavedTemplate: (
    entry: DotxTemplateEntry,
    opts?: { openAgentPanel?: boolean }
  ) => Promise<boolean>;
  confirmCreateFromTemplate: (
    action: "save" | "discard" | "cancel"
  ) => Promise<boolean>;
  writeManagedOdFile: (params: {
    targetPath: string;
    doc: DocDocument;
    templateSnapshot: StyleProfile;
    docOverrides?: DocStyleOverrides | null;
    workspaceRoot?: string | null;
    createNew?: boolean;
  }) => Promise<OdSaveResult>;
  importDocxAsActiveDocument: (docxPath: string) => Promise<void>;
  importPdfAsEditableOd: (opts: {
    filePath: string;
    fileName: string;
    rawText: string;
  }) => Promise<boolean>;
  saveActiveFile: (opts?: {
    silent?: boolean;
    intent?: SaveWriteIntent;
    saveAs?: boolean;
  }) => Promise<boolean>;
  exportActiveDocx: (explicitPath?: string) => Promise<string | null>;
  multiBodyOutput: OutputTicket | null;
  requestMultiBodyOutput: (format: "preview" | "print") => void;
  closeMultiBodyOutput: (ticket: OutputTicket) => void;
  exportActivePdf: (explicitPath?: string) => Promise<PdfExportResult | null>;
  exportActiveRedlineDocx: (explicitPath?: string) => Promise<string | null>;

  attachContextFile: (file: AttachedContextFile) => void;
  detachContextFile: (path: string) => void;
  addMessage: (msg: AgentMessage) => void;
  updateMessage: (id: string, patch: Partial<AgentMessage>) => void;
  setMessages: (messages: AgentMessage[]) => void;
  clearMessages: () => void;
  setSessions: (sessions: SessionSummary[]) => void;
  setActiveSessionId: (sessionId: string | null) => void;
  setAgentRunning: (running: boolean, requestId?: string | null) => void;
  setPiSidecarStatus: (status: PiSidecarStatus) => void;
  setQueuedSteerCount: (count: number) => void;
  setProviderCatalog: (
    catalog: ProviderCatalogItem[],
    authFilePath: string
  ) => void;
  setAuthFlow: (
    flow: AuthUiState | null | ((prev: AuthUiState | null) => AuthUiState | null)
  ) => void;
}

export type StoreSet = (
  partial:
    | AppState
    | Partial<AppState>
    | ((state: AppState) => AppState | Partial<AppState>)
) => void;

export type StoreGet = () => AppState;

export interface CommittedSaveMarker {
  docId: string;
  path: string;
  revision: number;
}

export interface WorkspaceRuntimeContext {
  fileSaveCoordinator: FileSaveCoordinator;
  workspaceScanCoordinator: WorkspaceScanCoordinator;
  historyManager: HistoryManager;
  openSwitchSeq: number;
  lastCommittedSave: CommittedSaveMarker | null;
}
