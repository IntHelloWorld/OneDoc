import { create } from "zustand";
import {
  BUILTIN_STYLE_PRESETS,
  CURRENT_STYLE_SCHEMA_VERSION,
  cloneStyleProfile,
} from "../../presets/stylePresets";
import { storeEvents } from "../services/storeEvents";
import {
  DEFAULT_PROVIDER_CONFIG as BASE_DEFAULT_PROVIDER_CONFIG,
  STORAGE_PROVIDER_KEY,
  isCustomApiProtocol,
  parseStoredProviderConfig,
  saveCustomEndpointDraft,
  scrubLegacyCustomDraftApiKey,
} from "../../lib/providerUtils";
import {
  acceptAllDiffs as resolveAcceptAllDiffs,
  createPendingDiff,
  rejectAllDiffs as resolveRejectAllDiffs,
  resolveDiffEntry,
} from "../../lib/docDiff";
import { autoFixLintIssues, lintDocument } from "../../lib/docLinter";
import {
  computeHeadingNumbers,
  findReferencesToChangedNumbers,
  renumberDocumentHeadings,
  type ChangedNumberReferenceHit,
} from "../../lib/headingNumbering";
import { astToMarkdown, markdownToAst } from "../../lib/markdownCodec";
import { buildAssetsCacheKey } from "../../lib/odPreviewController";
import {
  normalizeBlocksAgainstProfile,
  odXmlToBlocks,
  reconcileBlockIds,
  serializeBlocksWithLineMap,
} from "../../lib/odXmlCodec";
import {
  applyStyleOverrides,
  computeStyleFingerprint,
  detectTemplateUpgradeConflicts,
  diffStyleToOverrides,
  MAX_STYLE_ID_LEN,
  sanitizeStyleId,
  validateStyleProfile,
} from "../../lib/styleOverrides";
import {
  getBaseName,
  getParentDir,
  isAbsoluteFsPath,
  isWorkspaceTrackedPath,
  joinFsPath,
  pathsEqual,
} from "../../lib/pathUtils";
import {
  FileSaveCoordinator,
  WorkspaceScanCoordinator,
  canExecuteQueuedAutoSave,
  canScheduleAutoSave,
  classifyWorkspaceScanError,
  computeWorkspaceScanFailure,
  computeWorkspaceScanSuccess,
  evaluateSaveCommit,
  type SaveWriteIntent,
  type WorkspaceScanError,
  type WorkspaceWatchDegraded,
} from "../../lib/workspaceSync";
import {
  analyzeDocxStyles,
  applyRoleMappingToProfile,
  checkInstalledFonts,
  createSampleWorkspace,
  deleteInstalledStyle,
  exportDocx,
  exportDocxRedline,
  exportPdf,
  exportStyleOds,
  extractDocxStyleProfile,
  importDocxToAstWithMapping,
  importStyleOds,
  isTauriRuntime,
  listInstalledStyles,
  migrateLegacyStyles,
  pickDocxFile,
  pickExportOdsPath,
  pickImportOdsFile,
  pickSaveDocxPath,
  pickSaveOdPath,
  pickSavePdfPath,
  pickWorkspaceFolder,
  readOdFile,
  readWorkspaceFile,
  saveInstalledStyle,
  scanWorkspace,
  writeOdFile,
  writeTextFile,
} from "../../lib/tauriBridge";
import type {
  AgentMessage,
  AttachedContextFile,
  AuthUiState,
  PiSidecarStatus,
  ProviderCatalogItem,
  ProviderConfig,
  SessionSummary,
} from "../../types/agent";
import type {
  DocBlock,
  DocDocument,
  FontCheckResult,
  HeadingRenumberChange,
  LintReport,
  OdManifest,
  OdSaveResult,
  PdfExportResult,
  PendingDiff,
} from "../../types/document";
import type {
  DocStyleOverrides,
  DocxStyleAnalysis,
  StyleOverrideConflict,
  StyleProfile,
} from "../../types/style";
import type { FileKind, FileTreeNode, ViewMode } from "../../types/workspace";

const STORAGE_CUSTOM_STYLES_KEY = "onedoc.customStyles.v1";
const STORAGE_LEGACY_MIGRATED_KEY = "onedoc.legacyStylesMigrated.v1";
const STORAGE_MIGRATED_WORKSPACES_KEY = "onedoc.migratedStyleWorkspaces.v1";
const STORAGE_OD_RECOVERY_PREFIX = "onedoc.odRecovery.v1:";
const STORAGE_WORKSPACE_KEY = "onedoc.lastWorkspace.v1";
const STORAGE_AUTOSAVE_KEY = "onedoc.autoSaveEnabled.v1";

const MAX_UNDO_STEPS = 50;

const IDENTITY_OVERRIDE_POINTERS = new Set([
  "/id",
  "/name",
  "/description",
  "/category",
  "/schemaVersion",
]);

let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
let odRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
let odRecoveryTimerMeta: {
  docId: string;
  filePath: string | null;
  editRevision: number;
} | null = null;
let nextDocIdSeq = 0;

function createUniqueDocId(prefix: string): string {
  nextDocIdSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${nextDocIdSeq}`;
}

export interface OdRecoveryDraft {
  path: string | null;
  docId: string;
  xml: string;
  savedAt: string;
  baseUpdatedAt?: string;
  editRevision?: number;
}

function cancelOdRecoveryTimer(): void {
  if (odRecoveryTimer !== null) {
    clearTimeout(odRecoveryTimer);
    odRecoveryTimer = null;
  }
  odRecoveryTimerMeta = null;
}

function getOdRecoveryKeys(filePath: string | null, docId: string): string[] {
  const keys: string[] = [];
  if (filePath && filePath.trim()) {
    keys.push(`${STORAGE_OD_RECOVERY_PREFIX}path:${filePath.trim()}`);
  }
  if (docId && docId.trim()) {
    keys.push(`${STORAGE_OD_RECOVERY_PREFIX}doc:${docId.trim()}`);
  }
  return keys;
}

function saveOdRecoveryDraftNow(
  filePath: string | null,
  docId: string,
  xml: string,
  baseUpdatedAt?: string,
  editRevision?: number
): OdRecoveryDraft | null {
  const keys = getOdRecoveryKeys(filePath, docId);
  if (keys.length === 0) return null;
  const draft: OdRecoveryDraft = {
    path: filePath,
    docId,
    xml,
    savedAt: new Date().toISOString(),
    ...(baseUpdatedAt ? { baseUpdatedAt } : {}),
    ...(editRevision !== undefined ? { editRevision } : {}),
  };
  try {
    // Store under primary key (filePath if present, else docId)
    localStorage.setItem(keys[0], JSON.stringify(draft));
    return draft;
  } catch {
    return null;
  }
}

function readOdRecoveryDraft(
  filePath: string | null,
  docId: string
): OdRecoveryDraft | null {
  for (const key of getOdRecoveryKeys(filePath, docId)) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<OdRecoveryDraft>;
      if (typeof parsed.xml === "string" && typeof parsed.savedAt === "string") {
        return {
          path: parsed.path ?? filePath,
          docId: parsed.docId ?? docId,
          xml: parsed.xml,
          savedAt: parsed.savedAt,
          baseUpdatedAt: parsed.baseUpdatedAt,
          editRevision: parsed.editRevision,
        };
      }
    } catch {
      // ignore corrupted storage item
    }
  }
  return null;
}

function clearOdRecoveryDraft(filePath: string | null, docId: string): void {
  for (const key of getOdRecoveryKeys(filePath, docId)) {
    try {
      localStorage.removeItem(key);
    } catch {
      // ignore
    }
  }
}

function updateOdRecoveryTimerPath(docId: string, filePath: string): void {
  if (
    odRecoveryTimerMeta &&
    odRecoveryTimerMeta.docId === docId &&
    odRecoveryTimerMeta.filePath === null
  ) {
    odRecoveryTimerMeta = {
      ...odRecoveryTimerMeta,
      filePath,
    };
  }
}

function scheduleOdRecoveryDraft(get: () => AppState): void {
  cancelOdRecoveryTimer();
  const scheduled = get();
  const meta = {
    docId: scheduled.document.id,
    filePath: scheduled.activeFilePath,
    editRevision: scheduled.editRevision,
  };
  odRecoveryTimerMeta = meta;
  odRecoveryTimer = setTimeout(() => {
    const activeMeta = odRecoveryTimerMeta;
    odRecoveryTimer = null;
    odRecoveryTimerMeta = null;
    if (!activeMeta) return;
    const latest = get();
    const samePath =
      activeMeta.filePath === null
        ? latest.activeFilePath === null
        : pathsEqual(latest.activeFilePath, activeMeta.filePath);
    if (
      latest.document.id === activeMeta.docId &&
      samePath &&
      latest.editRevision === activeMeta.editRevision &&
      latest.odCorruptError &&
      latest.odDocXml
    ) {
      saveOdRecoveryDraftNow(
        latest.activeFilePath,
        latest.document.id,
        latest.odDocXml,
        latest.odManifest?.updatedAt ?? latest.document.updatedAt,
        latest.editRevision
      );
    }
  }, 500);
}

// Reference cache so getActiveStyle() returns a stable reference when templateSnapshot & docOverrides haven't changed
let cachedActiveSnap: StyleProfile | null = null;
let cachedActiveOverrides: DocStyleOverrides | null = null;
let cachedEffectiveStyle: StyleProfile | null = null;

function computeCachedEffectiveStyle(
  templateSnapshot: StyleProfile,
  docOverrides: DocStyleOverrides
): StyleProfile {
  if (
    cachedActiveSnap === templateSnapshot &&
    cachedActiveOverrides === docOverrides &&
    cachedEffectiveStyle !== null
  ) {
    return cachedEffectiveStyle;
  }
  const keys = Object.keys(docOverrides);
  let effective: StyleProfile;
  if (keys.length === 0) {
    effective = templateSnapshot;
  } else {
    const applied = applyStyleOverrides(templateSnapshot, docOverrides);
    effective = applied.validationError ? templateSnapshot : applied.effective;
  }
  cachedActiveSnap = templateSnapshot;
  cachedActiveOverrides = docOverrides;
  cachedEffectiveStyle = effective;
  return effective;
}

function cancelAutoSaveTimer(): void {
  if (autoSaveTimer !== null) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
  }
}

function loadAutoSaveEnabled(): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_AUTOSAVE_KEY);
    if (raw === "false") return false;
  } catch {
    // ignore storage errors
  }
  return true;
}

export const DEFAULT_PROVIDER_CONFIG: ProviderConfig =
  BASE_DEFAULT_PROVIDER_CONFIG;

function loadProviderConfig(): ProviderConfig {
  scrubLegacyCustomDraftApiKey();
  try {
    const raw = localStorage.getItem(STORAGE_PROVIDER_KEY);
    return parseStoredProviderConfig(raw, DEFAULT_PROVIDER_CONFIG).config;
  } catch {
    return DEFAULT_PROVIDER_CONFIG;
  }
}

function loadLocalCustomStyles(): StyleProfile[] {
  try {
    const raw = localStorage.getItem(STORAGE_CUSTOM_STYLES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // ignore
  }
  return [];
}

function loadMigratedWorkspaces(): Set<string> {
  try {
    const raw = localStorage.getItem(STORAGE_MIGRATED_WORKSPACES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return new Set(parsed.map(String));
      }
    }
  } catch {
    // ignore
  }
  return new Set();
}

function markWorkspaceStylesMigrated(wsPath: string): void {
  try {
    const set = loadMigratedWorkspaces();
    set.add(wsPath);
    localStorage.setItem(
      STORAGE_MIGRATED_WORKSPACES_KEY,
      JSON.stringify([...set])
    );
  } catch {
    // ignore
  }
}

function normalizeProfileSchema(profile: StyleProfile): StyleProfile {
  return {
    ...profile,
    schemaVersion: profile.schemaVersion ?? CURRENT_STYLE_SCHEMA_VERSION,
  };
}

function filterDocumentOverrides(overrides: DocStyleOverrides): DocStyleOverrides {
  const out: DocStyleOverrides = {};
  for (const [k, v] of Object.entries(overrides)) {
    if (!IDENTITY_OVERRIDE_POINTERS.has(k) && v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function computeTemplateUpgradeBanner(
  snapshot: StyleProfile,
  overrides: DocStyleOverrides,
  allStyles: StyleProfile[]
): TemplateUpgradeBanner | null {
  const installed = allStyles.find((s) => s.id === snapshot.id);
  if (!installed) return null;
  const snapFp = computeStyleFingerprint(normalizeProfileSchema(snapshot));
  const instFp = computeStyleFingerprint(normalizeProfileSchema(installed));
  if (snapFp === instFp) return null;
  const conflicts = detectTemplateUpgradeConflicts(snapshot, installed, overrides);
  return {
    templateId: installed.id,
    templateName: installed.name,
    conflicts,
  };
}

function isEditableDocumentKind(kind: FileKind | "welcome"): boolean {
  return kind === "od" || kind === "md" || kind === "txt";
}

function extractHeadingRenumberChanges(
  before: DocBlock[],
  after: DocBlock[]
): HeadingRenumberChange[] {
  const beforeMap = new Map<string, Extract<DocBlock, { type: "heading" }>>();
  for (const b of before) {
    if (b.type === "heading") beforeMap.set(b.id, b);
  }
  const changes: HeadingRenumberChange[] = [];
  for (const b of after) {
    if (b.type !== "heading") continue;
    const prev = beforeMap.get(b.id);
    if (!prev) continue;
    const oldPrefix = prev.numPrefix ?? "";
    const newPrefix = b.numPrefix ?? "";
    if (oldPrefix !== newPrefix) {
      changes.push({
        blockId: b.id,
        level: b.level,
        oldPrefix,
        newPrefix,
        text: b.text,
      });
    }
  }
  return changes;
}

function createWelcomeDocument(): DocDocument {
  return {
    id: "welcome-doc",
    title: "OneDoc 智能文档工程平台方案",
    styleProfileId: "modern-report",
    updatedAt: new Date().toISOString(),
    blocks: [
      {
        type: "title",
        id: "w-title",
        text: "智能文档工程与合规交付平台方案",
      },
      {
        type: "subtitle",
        id: "w-sub",
        text: "内容语义与版式样式彻底解耦 · 一键生成零格式偏差的 Word (.docx) 文档",
      },
      {
        type: "heading",
        id: "w-h1",
        level: 1,
        numPrefix: "1. ",
        text: "建设背景与核心设计",
      },
      {
        type: "paragraph",
        id: "w-p1",
        runs: [
          {
            text: "传统通用 AI Agent 在撰写正式 Word 文档时，常因大模型直接操作复杂的 OOXML 或临时拼装脚本而导致",
          },
          {
            text: "字体混排失真、多级编号错乱、表格边框丢失与版心参数漂移",
            bold: true,
          },
          {
            text: "。OneDoc 采用“纯源 .od 语义 XML + 本机 .ods 样式规范”双层架构，让 AI 专注内容逻辑，排版规则由本地 Rust 引擎毫秒级精准编译。",
          },
        ],
      },
      {
        type: "quote",
        id: "w-q1",
        title: "快速体验提示",
        text: "尝试点击顶部栏的【样式方案】下拉框，在「现代报告」「党政机关公文 GB/T 9704」「高校学术论文」「招投标书」之间即时切换，观察页面边距、中文字体、行距、红头双线与三线表的瞬时联动变化。",
        variant: "note",
      },
      {
        type: "heading",
        id: "w-h2",
        level: 1,
        numPrefix: "2. ",
        text: "核心能力与场景矩阵",
      },
      {
        type: "heading",
        id: "w-h2-1",
        level: 2,
        numPrefix: "2.1 ",
        text: "四大典型文档场景对比",
      },
      {
        type: "table",
        id: "w-tbl1",
        caption: "表1 OneDoc 样式规范覆盖场景与排版配置",
        headers: ["文档类型", "默认版心与字体规范", "表格与编号体系", "适用场景"],
        rows: [
          [
            "现代技术报告",
            "微软雅黑 + Calibri · 1.5倍行距",
            "斑马纹表 · 1.1.1 阿拉伯编号",
            "架构方案、周报、产品白皮书",
          ],
          [
            "党政机关公文",
            "三号仿宋_GB2312 · 28磅固定行距",
            "标准网格表 · 一、/（一）/1.",
            "通知、请示、纪要、红头文件",
          ],
          [
            "高校学术论文",
            "宋体 + Times New Roman · 首行2字符",
            "标准三线表 · 学术分级编号",
            "毕业论文、期刊投稿、综述",
          ],
          [
            "招投标书方案",
            "商务深蓝视觉 · 跨页重复表头",
            "商务网格表 · 第X章结构",
            "政企投标文件、技术标书",
          ],
        ],
      },
      {
        type: "heading",
        id: "w-h3",
        level: 2,
        numPrefix: "2.2 ",
        text: "工作区与范文提取流",
      },
      {
        type: "list",
        id: "w-list1",
        ordered: true,
        items: [
          [
            { text: "左侧打开本地工作区（或点击" },
            { text: "创建示例工作区", bold: true },
            { text: "），混合管理 " },
            { text: ".od / .docx / .md / .txt / .pdf", code: true },
            { text: " 文件；" },
          ],
          [
            { text: "在【样式工作室】导入任意外部 " },
            { text: ".docx", code: true },
            { text: " 范文或 " },
            { text: ".ods", code: true },
            { text: " 模板包，一键安装到本机模板库；" },
          ],
          [
            {
              text: "点击画布中的任意段落，即可通过右侧 Agent 精准改写语义 XML 并逐块审核 Diff，确认后一键导出标准 ",
            },
            { text: ".docx", code: true },
            { text: " 或 PDF。" },
          ],
        ],
      },
    ],
  };
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function replaceTextCount(
  source: string,
  find: string,
  replace: string,
  caseSensitive: boolean
): { next: string; count: number } {
  if (!find || !source) return { next: source, count: 0 };
  const flags = caseSensitive ? "g" : "gi";
  const re = new RegExp(escapeRegExp(find), flags);
  let count = 0;
  const next = source.replace(re, () => {
    count++;
    return replace;
  });
  return { next, count };
}

function resolveExportOutputPath(
  explicitPath: string | undefined,
  workspacePath: string | null,
  defaultFileName: string
): { isExplicit: boolean; path: string } {
  if (explicitPath) {
    const resolved =
      !isAbsoluteFsPath(explicitPath) && workspacePath
        ? joinFsPath(workspacePath, explicitPath)
        : explicitPath;
    return { isExplicit: true, path: resolved };
  }
  const fallback = workspacePath
    ? joinFsPath(workspacePath, defaultFileName)
    : defaultFileName;
  return { isExplicit: false, path: fallback };
}

function isPlainTextJsonFile(
  kind: FileKind | "welcome",
  fileName: string
): boolean {
  return kind === "txt" && fileName.trim().toLowerCase().endsWith(".json");
}

function isNonSemanticDocument(
  kind: FileKind | "welcome",
  fileName: string
): boolean {
  return (
    isPlainTextJsonFile(kind, fileName) || kind === "docx" || kind === "pdf"
  );
}

function collectBaselineBlockIds(
  doc: DocDocument,
  pendingDiff: PendingDiff | null
): Set<string> {
  const ids = new Set<string>();
  for (const b of doc.blocks) {
    if (b.id) ids.add(b.id);
  }
  if (pendingDiff) {
    for (const b of pendingDiff.baseBlocks) {
      if (b.id) ids.add(b.id);
    }
    for (const b of pendingDiff.proposedBlocks) {
      if (b.id) ids.add(b.id);
    }
  }
  return ids;
}

function createEmptyExternalDoc(
  prefix: string,
  fileName: string,
  styleProfileId: string
): DocDocument {
  return {
    id: createUniqueDocId(prefix),
    title: fileName.replace(/\.[^.]+$/i, "") || fileName,
    styleProfileId,
    updatedAt: new Date().toISOString(),
    blocks: [],
  };
}

function serializeDocumentToRawText(
  doc: DocDocument,
  kind: FileKind | "welcome"
): string {
  if (kind !== "txt") return astToMarkdown(doc);
  return doc.blocks
    .map((b) => {
      switch (b.type) {
        case "title":
        case "subtitle":
          return b.text;
        case "heading":
          return `${b.numPrefix ?? ""}${b.text}`;
        case "paragraph":
          return b.runs.map((r) => r.text).join("");
        case "list":
          return b.items
            .map((it) => it.map((r) => r.text).join(""))
            .join("\n");
        case "quote":
          return b.title ? `${b.title}: ${b.text}` : b.text;
        case "code_block":
          return b.code;
        case "table":
          return [b.headers.join("\t"), ...b.rows.map((r) => r.join("\t"))]
            .filter(Boolean)
            .join("\n");
        default:
          return "";
      }
    })
    .filter((line) => line.length > 0)
    .join("\n");
}

function scheduleAutoSaveIfNeeded(get: () => AppState): void {
  cancelAutoSaveTimer();
  const state = get();
  if (!canScheduleAutoSave({ ...state, isTauri: isTauriRuntime() })) {
    return;
  }
  autoSaveTimer = setTimeout(() => {
    autoSaveTimer = null;
    const latest = get();
    if (canScheduleAutoSave({ ...latest, isTauri: isTauriRuntime() })) {
      void latest.saveActiveFile({ silent: true, intent: "auto" });
    }
  }, 1500);
}

function formatWorkspaceScanErrorToast(error: WorkspaceScanError): string {
  switch (error.kind) {
    case "not_found":
      return "工作区目录不存在或已被外部移除，已暂停自动保存并保留当前编辑内容";
    case "not_a_directory":
      return "工作区路径不是有效目录，已暂停自动保存并保留当前编辑内容";
    case "permission":
      return "无权限访问当前工作区目录，已暂停自动保存并保留当前编辑内容";
    case "io_error":
      return `扫描工作区目录失败（已暂停自动保存）：${error.message}`;
  }
}

export interface ToastNotice {
  id: number;
  type: "success" | "error" | "info";
  text: string;
}

export interface TemplateUpgradeBanner {
  templateId: string;
  templateName: string;
  conflicts: StyleOverrideConflict[];
}

export interface PendingStyleAnalysis {
  sourcePath: string;
  mode: "extract" | "convert";
  analysis: DocxStyleAnalysis;
}

export interface OpenFileNodeOptions {
  requireCleanSource?: boolean;
  expectedSource?: {
    docId: string;
    path: string | null;
    editRevision: number;
  };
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
  customStyles: StyleProfile[];
  templateSnapshot: StyleProfile;
  docOverrides: DocStyleOverrides;
  odManifest: OdManifest | null;
  odDocXml: string;
  odAssets: Record<string, string>;
  odCorruptError: string | null;
  pendingOdRecoveryDraft: OdRecoveryDraft | null;
  templateUpgradeBanner: TemplateUpgradeBanner | null;
  pendingStyleAnalysis: PendingStyleAnalysis | null;
  lastRenumberRefHits: ChangedNumberReferenceHit[];

  pendingDiff: PendingDiff | null;
  undoStack: DocDocument[];
  redoStack: DocDocument[];
  selectedBlockIds: string[];

  autoSaveEnabled: boolean;
  lastSavedAt: string | null;
  pendingSwitchNode: FileTreeNode | null;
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

  styleStudioOpen: boolean;
  settingsOpen: boolean;
  toast: ToastNotice | null;

  showToast: (type: ToastNotice["type"], text: string) => void;
  clearToast: () => void;

  getAllStyles: () => StyleProfile[];
  getActiveStyle: () => StyleProfile;

  setViewMode: (mode: ViewMode) => void;
  setZoom: (zoom: number) => void;
  setStyleStudioOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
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
  setActiveStyleId: (styleId: string) => void;
  switchDocumentTemplate: (
    styleId: string,
    opts?: { keepOverrides?: boolean; autoRenumber?: boolean }
  ) => void;
  applyStyleToCurrentDoc: (editedProfile: StyleProfile) => boolean;
  resetStyleOverride: (pointer?: string) => void;
  syncUpgradedTemplate: (
    resolutions?: Record<string, "override" | "template">
  ) => boolean;
  dismissTemplateUpgradeBanner: () => void;
  saveStyleProfile: (profile: StyleProfile) => Promise<StyleProfile | null>;
  deleteCustomStyle: (styleId: string) => Promise<void>;
  importStyleOdsDialog: () => Promise<StyleProfile | null>;
  exportStyleOdsDialog: (profile: StyleProfile) => Promise<string | null>;
  installEmbeddedTemplate: () => Promise<StyleProfile | null>;
  extractStyleFromDocxDialog: (explicitPath?: string) => Promise<StyleProfile | null>;
  startAnalyzeDocxForStyle: (docxPath?: string) => Promise<DocxStyleAnalysis | null>;
  startAnalyzeDocxForConvert: (docxPath: string) => Promise<DocxStyleAnalysis | null>;
  clearPendingStyleAnalysis: () => void;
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
  clearSelection: () => void;
  insertBlockAfterSelected: (block: DocBlock) => void;
  updateDocument: (doc: DocDocument, pushUndo?: boolean) => void;
  updateRawText: (text: string) => void;
  updateOdDocXml: (nextXml: string, opts?: { normalize?: boolean }) => boolean;
  flushOdRecoveryDraft: () => void;
  restoreOdRecoveryDraft: () => void;
  discardOdRecoveryDraft: () => void;
  undo: () => void;
  redo: () => void;

  applyAgentProposal: (
    summary: string,
    proposedBlocks: DocBlock[],
    newTitle?: string
  ) => void;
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
  confirmSwitchFile: (action: "save" | "discard" | "cancel") => Promise<void>;
  createNewDocumentFile: (
    name: string,
    kind?: "od" | "md" | "txt"
  ) => Promise<void>;
  writeManagedOdFile: (params: {
    targetPath: string;
    doc: DocDocument;
    templateSnapshot: StyleProfile;
    docOverrides?: DocStyleOverrides | null;
    workspaceRoot?: string | null;
    createNew?: boolean;
  }) => Promise<OdSaveResult>;
  importDocxAsActiveDocument: (docxPath: string) => Promise<void>;
  saveActiveFile: (opts?: {
    silent?: boolean;
    intent?: SaveWriteIntent;
  }) => Promise<boolean>;
  exportActiveDocx: (explicitPath?: string) => Promise<string | null>;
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

const initialTemplateSnapshot = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
const rawInitialDoc = createWelcomeDocument();
const initialNormalized = normalizeBlocksAgainstProfile(
  rawInitialDoc.blocks,
  initialTemplateSnapshot,
  { migrateLegacyNum: true }
);
const initialDoc: DocDocument = {
  ...rawInitialDoc,
  blocks: initialNormalized.blocks,
};
const initialRaw = astToMarkdown(initialDoc);
const initialOdXml = serializeBlocksWithLineMap(initialDoc.blocks, {
  profile: initialTemplateSnapshot,
}).xml;

export const useAppStore = create<AppState>((set, get) => {
  const fileSaveCoordinator = new FileSaveCoordinator();
  let openSwitchSeq = 0;
  let lastCommittedSave: {
    docId: string;
    path: string;
    revision: number;
  } | null = null;

  const workspaceScanCoordinator = new WorkspaceScanCoordinator({
    scan: (rootPath) => scanWorkspace(rootPath),
    getCurrentWorkspace: () => get().workspacePath,
    onSuccess: (ws, tree, { forceSetTree, isLoad }) => {
      const prevState = get();
      if (isLoad) {
        try {
          localStorage.setItem(STORAGE_WORKSPACE_KEY, ws);
        } catch {
          // ignore
        }
      }
      const outcome = computeWorkspaceScanSuccess(prevState, ws, tree, {
        forceSetTree,
      });
      if (outcome.shouldCancelAutoSave) {
        cancelAutoSaveTimer();
      }
      const switchedWorkspace =
        isLoad &&
        prevState.workspacePath !== null &&
        !pathsEqual(prevState.workspacePath, ws);
      const shouldRetrySameWorkspaceWatch =
        isLoad &&
        prevState.workspaceWatchDegraded !== null &&
        pathsEqual(prevState.workspaceWatchDegraded.workspacePath, ws);

      const extraPatch: Partial<AppState> = {
        ...(switchedWorkspace && prevState.workspaceWatchDegraded !== null
          ? { workspaceWatchDegraded: null }
          : {}),
        ...(shouldRetrySameWorkspaceWatch
          ? { workspaceWatchNonce: prevState.workspaceWatchNonce + 1 }
          : {}),
      };

      if (outcome.patch || Object.keys(extraPatch).length > 0) {
        set({
          ...(outcome.patch ?? {}),
          ...extraPatch,
        });
      }
    },
    onError: (ws, err, { isLoad }) => {
      if (isLoad) {
        const classified = classifyWorkspaceScanError(err);
        if (pathsEqual(get().workspacePath, ws)) {
          const failure = computeWorkspaceScanFailure(get(), ws, err);
          if (failure.shouldCancelAutoSave) {
            cancelAutoSaveTimer();
          }
          set(failure.patch);
        }
        get().showToast("error", `打开工作区失败: ${classified.message}`);
        return;
      }

      const failure = computeWorkspaceScanFailure(get(), ws, err);
      if (failure.shouldCancelAutoSave) {
        cancelAutoSaveTimer();
      }
      set(failure.patch);
      if (failure.shouldNotifyToast) {
        get().showToast("error", formatWorkspaceScanErrorToast(failure.error));
      }
    },
  });

  return {
  workspacePath: (() => {
    try {
      return localStorage.getItem(STORAGE_WORKSPACE_KEY);
    } catch {
      return null;
    }
  })(),
  fileTree: [],
  workspaceScanError: null,
  workspaceWatchDegraded: null,
  workspaceWatchNonce: 0,
  activeFilePath: null,
  activeFileName: "示例文档 · 智能平台方案.od",
  activeFileKind: "welcome",
  activeFileDeletedOnDisk: false,
  activeFileSyncUncertain: false,
  editRevision: 0,
  document: initialDoc,
  rawText: initialRaw,
  isDirty: false,
  viewMode: "preview",
  zoom: 0.92,
  docContentVersion: 1,
  styleVersion: 1,

  stylesLoaded: false,
  activeStyleId: initialDoc.styleProfileId,
  customStyles: isTauriRuntime() ? [] : loadLocalCustomStyles(),
  templateSnapshot: initialTemplateSnapshot,
  docOverrides: {},
  odManifest: null,
  odDocXml: initialOdXml,
  odAssets: {},
  odCorruptError: null,
  pendingOdRecoveryDraft: null,
  templateUpgradeBanner: null,
  pendingStyleAnalysis: null,
  lastRenumberRefHits: [],

  pendingDiff: null,
  undoStack: [],
  redoStack: [],
  selectedBlockIds: [],

  autoSaveEnabled: loadAutoSaveEnabled(),
  lastSavedAt: null,
  pendingSwitchNode: null,
  scrollToBlockId: null,

  findReplaceOpen: false,
  findReplaceMode: "find",
  findQuery: "",
  replaceQuery: "",

  lintReport: null,
  lintRunning: false,

  sidebarTab: "files",
  printRequestedNonce: 0,

  attachedFiles: [],
  messages: [],
  sessions: [],
  activeSessionId: null,
  isAgentRunning: false,
  activeRequestId: null,
  providerConfig: loadProviderConfig(),
  piSidecarStatus: { running: false },
  queuedSteerCount: 0,
  providerCatalog: [],
  authFilePath: "",
  authFlow: null,

  styleStudioOpen: false,
  settingsOpen: false,
  toast: null,

  showToast: (type, text) => {
    const id = Date.now();
    set({ toast: { id, type, text } });
    setTimeout(() => {
      if (get().toast?.id === id) {
        set({ toast: null });
      }
    }, 4500);
  },

  clearToast: () => set({ toast: null }),

  getAllStyles: () => [...BUILTIN_STYLE_PRESETS, ...get().customStyles],

  getActiveStyle: () => {
    const { templateSnapshot, docOverrides } = get();
    return computeCachedEffectiveStyle(templateSnapshot, docOverrides);
  },

  setViewMode: (viewMode) => set({ viewMode }),
  setZoom: (zoom) => set({ zoom: Math.max(0.55, Math.min(1.6, zoom)) }),
  setStyleStudioOpen: (styleStudioOpen) => set({ styleStudioOpen }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setSidebarTab: (sidebarTab) => set({ sidebarTab }),

  requestScrollToBlock: (blockId) =>
    set({ scrollToBlockId: { id: blockId, nonce: Date.now() + Math.random() } }),

  triggerPrintFallback: () =>
    set((state) => ({ printRequestedNonce: state.printRequestedNonce + 1 })),

  setAutoSaveEnabled: (enabled) => {
    try {
      localStorage.setItem(STORAGE_AUTOSAVE_KEY, String(enabled));
    } catch {
      // ignore
    }
    set({ autoSaveEnabled: enabled });
    if (enabled) {
      scheduleAutoSaveIfNeeded(get);
    } else {
      cancelAutoSaveTimer();
    }
  },

  setFindReplaceOpen: (open, mode) =>
    set((state) => ({
      findReplaceOpen: open,
      findReplaceMode: mode ?? state.findReplaceMode,
    })),

  setFindQuery: (findQuery) => set({ findQuery }),
  setReplaceQuery: (replaceQuery) => set({ replaceQuery }),

  replaceAllInDocument: (find, replace, caseSensitive = false) => {
    if (!find) return 0;
    const doc = get().document;
    let totalCount = 0;

    const rep = (text: string): string => {
      const res = replaceTextCount(text, find, replace, caseSensitive);
      totalCount += res.count;
      return res.next;
    };

    const nextBlocks: DocBlock[] = doc.blocks.map((b) => {
      switch (b.type) {
        case "title":
        case "subtitle":
        case "heading":
          return { ...b, text: rep(b.text) };
        case "paragraph":
          return {
            ...b,
            runs: b.runs.map((r) => ({ ...r, text: rep(r.text) })),
          };
        case "list":
          return {
            ...b,
            items: b.items.map((item) =>
              item.map((r) => ({ ...r, text: rep(r.text) }))
            ),
          };
        case "quote":
          return {
            ...b,
            ...(b.title !== undefined ? { title: rep(b.title) } : {}),
            text: rep(b.text),
          };
        case "code_block":
          return { ...b, code: rep(b.code) };
        case "table":
          return {
            ...b,
            ...(b.caption !== undefined ? { caption: rep(b.caption) } : {}),
            headers: b.headers.map(rep),
            rows: b.rows.map((row) => row.map(rep)),
            ...(b.headerRuns
              ? {
                  headerRuns: b.headerRuns.map((cell) =>
                    cell.map((r) => ({ ...r, text: rep(r.text) }))
                  ),
                }
              : {}),
            ...(b.rowRuns
              ? {
                  rowRuns: b.rowRuns.map((row) =>
                    row.map((cell) =>
                      cell.map((r) => ({ ...r, text: rep(r.text) }))
                    )
                  ),
                }
              : {}),
          };
        case "image":
          return {
            ...b,
            ...(b.alt !== undefined ? { alt: rep(b.alt) } : {}),
            ...(b.caption !== undefined ? { caption: rep(b.caption) } : {}),
          };
        case "toc":
          return {
            ...b,
            ...(b.title !== undefined ? { title: rep(b.title) } : {}),
          };
        case "section_break":
          return {
            ...b,
            ...(b.headerText !== undefined ? { headerText: rep(b.headerText) } : {}),
            ...(b.footerText !== undefined ? { footerText: rep(b.footerText) } : {}),
            ...(b.label !== undefined ? { label: rep(b.label) } : {}),
          };
        default:
          return b;
      }
    });

    if (totalCount > 0) {
      const nextTitleBlock = nextBlocks.find((b) => b.type === "title");
      const nextTitle =
        nextTitleBlock && nextTitleBlock.type === "title"
          ? nextTitleBlock.text
          : doc.title;
      get().updateDocument({ ...doc, title: nextTitle, blocks: nextBlocks }, true);
      get().showToast("success", `已替换 ${totalCount} 处匹配内容`);
    } else {
      get().showToast("info", `未找到“${find}”`);
    }

    return totalCount;
  },

  runDocumentLint: async () => {
    set({ lintRunning: true });
    try {
      const doc = get().document;
      const style = get().getActiveStyle();
      let fontChecks: FontCheckResult[] | undefined;

      if (isTauriRuntime()) {
        const seen = new Set<string>();
        const fonts: string[] = [];
        for (const spec of Object.values(style.typography)) {
          for (const f of [spec.fontZh, spec.fontEn]) {
            const clean = f?.trim();
            if (clean && !seen.has(clean)) {
              seen.add(clean);
              fonts.push(clean);
            }
          }
        }
        try {
          fontChecks = await checkInstalledFonts(fonts);
        } catch {
          fontChecks = undefined;
        }
      }

      const report = lintDocument(doc, style, { fontChecks });
      set({ lintReport: report, lintRunning: false });
      return report;
    } catch (e) {
      set({ lintRunning: false });
      const fallback = lintDocument(get().document, get().getActiveStyle());
      set({ lintReport: fallback });
      get().showToast("error", `规范检查异常: ${String(e)}`);
      return fallback;
    }
  },

  applyLintAutoFix: (issueIds) => {
    const curDoc = get().document;
    const curStyle = get().getActiveStyle();
    const { doc: fixedDoc, fixedCount } = autoFixLintIssues(
      curDoc,
      curStyle,
      issueIds
    );
    if (fixedCount > 0) {
      const headingChanges = extractHeadingRenumberChanges(
        curDoc.blocks,
        fixedDoc.blocks
      );
      const refHits =
        headingChanges.length > 0
          ? findReferencesToChangedNumbers(fixedDoc.blocks, headingChanges)
          : [];
      get().updateDocument(fixedDoc, true);
      const nextReport = lintDocument(fixedDoc, curStyle);
      set({ lintReport: nextReport, lastRenumberRefHits: refHits });
      if (refHits.length > 0) {
        get().showToast(
          "info",
          `已自动修复 ${fixedCount} 项问题；注意检测到 ${refHits.length} 处正文交叉引用可能因编号重排已过期（如“${refHits[0].referenceText}”）`
        );
      } else {
        get().showToast("success", `已自动修复 ${fixedCount} 项排版规范问题`);
      }
    } else {
      get().showToast("info", "当前没有可自动修复的问题");
    }
    return fixedCount;
  },

  renumberCurrentDocument: () => {
    const curDoc = get().document;
    const activeStyle = get().getActiveStyle();
    if (activeStyle.numbering.enabled) {
      set({ lastRenumberRefHits: [] });
      get().showToast(
        "info",
        "当前样式已启用自动编号，系统实时维护全部标题编号"
      );
      return 0;
    }
    const hasAnyPattern = Boolean(
      activeStyle.numbering.h1Pattern.trim() ||
        activeStyle.numbering.h2Pattern.trim() ||
        activeStyle.numbering.h3Pattern.trim() ||
        activeStyle.numbering.h4Pattern.trim()
    );
    if (!hasAnyPattern) {
      get().showToast(
        "info",
        "当前样式未配置编号模板，可在【样式工作室】开启自动编号或设置级别模式"
      );
      return 0;
    }
    const { blocks: renumbered, changes } = renumberDocumentHeadings(
      curDoc.blocks,
      activeStyle.numbering,
      { force: true }
    );
    if (changes.length === 0) {
      set({ lastRenumberRefHits: [] });
      get().showToast("info", "所有标题编号均已符合当前模板规范，无需重排");
      return 0;
    }

    const refHits = findReferencesToChangedNumbers(renumbered, changes);
    get().updateDocument({ ...curDoc, blocks: renumbered }, true);
    set({ lastRenumberRefHits: refHits });

    if (refHits.length > 0) {
      get().showToast(
        "info",
        `已重排 ${changes.length} 处标题编号，注意检测到 ${refHits.length} 处正文交叉引用可能已过期（如“${refHits[0].referenceText}”对应新编号 ${refHits[0].newPrefix.trim()}），请核对更新`
      );
    } else {
      get().showToast("success", `已按模板规范确定性重排 ${changes.length} 处标题编号`);
    }
    return changes.length;
  },

  setProviderConfig: (cfg) => {
    const customApi = isCustomApiProtocol(cfg.api)
      ? cfg.api
      : "openai-completions";
    const normalized: ProviderConfig =
      cfg.mode === "custom"
        ? {
            ...cfg,
            api: customApi,
          }
        : {
            ...cfg,
            baseUrl: "",
            apiKey: "",
          };
    try {
      localStorage.setItem(STORAGE_PROVIDER_KEY, JSON.stringify(normalized));
    } catch (err) {
      console.warn("[useAppStore] Failed to persist provider config:", err);
    }
    if (normalized.mode === "custom") {
      saveCustomEndpointDraft({
        name: normalized.name,
        api: customApi,
        baseUrl: normalized.baseUrl,
        model: normalized.model,
        temperature: normalized.temperature,
        thinkingLevel: normalized.thinkingLevel,
      });
    } else {
      scrubLegacyCustomDraftApiKey();
    }
    set({ providerConfig: normalized });
  },

  initInstalledStyles: async () => {
    if (!isTauriRuntime()) {
      set({
        customStyles: loadLocalCustomStyles(),
        stylesLoaded: true,
      });
      return;
    }

    try {
      let alreadyMigrated = false;
      try {
        alreadyMigrated = localStorage.getItem(STORAGE_LEGACY_MIGRATED_KEY) === "true";
      } catch {
        alreadyMigrated = false;
      }

      if (!alreadyMigrated) {
        const legacyLocal = loadLocalCustomStyles();
        const ws = get().workspacePath;
        let migrationOk = true;
        if (legacyLocal.length > 0 || ws) {
          try {
            await migrateLegacyStyles(legacyLocal, ws);
            if (ws) markWorkspaceStylesMigrated(ws);
          } catch (err) {
            migrationOk = false;
            console.error("[useAppStore] Legacy local style migration failed:", err);
            get().showToast(
              "error",
              `旧版样式迁移失败（将在下次启动时重试）：${String(err)}`
            );
          }
        }
        if (migrationOk) {
          try {
            localStorage.setItem(STORAGE_LEGACY_MIGRATED_KEY, "true");
          } catch {
            // ignore
          }
        }
      }

      const installed = await listInstalledStyles();
      const allStyles = [...BUILTIN_STYLE_PRESETS, ...installed];
      const state = get();
      const banner =
        state.activeFileKind === "od"
          ? computeTemplateUpgradeBanner(
              state.templateSnapshot,
              state.docOverrides,
              allStyles
            )
          : state.templateUpgradeBanner;

      set({
        customStyles: installed,
        stylesLoaded: true,
        templateUpgradeBanner: banner,
      });
    } catch (e) {
      set({ stylesLoaded: true });
      get().showToast("error", `加载本机样式模板库失败: ${String(e)}`);
    }
  },

  switchDocumentTemplate: (styleId, opts) => {
    const all = get().getAllStyles();
    const target = all.find((s) => s.id === styleId);
    if (!target) {
      get().showToast("error", `未找到目标样式模板: ${styleId}`);
      return;
    }

    const nextSnap = cloneStyleProfile(normalizeProfileSchema(target));
    const keepOverrides = opts?.keepOverrides ?? true;
    let nextOverrides: DocStyleOverrides = {};
    let clearedIncompatible = false;

    if (keepOverrides && Object.keys(get().docOverrides).length > 0) {
      const candidate = filterDocumentOverrides(get().docOverrides);
      const probe = applyStyleOverrides(nextSnap, candidate);
      const cleaned: DocStyleOverrides = {};
      const orphanSet = new Set(probe.orphanPointers);
      for (const [k, v] of Object.entries(candidate)) {
        if (!orphanSet.has(k)) {
          cleaned[k] = v;
        }
      }
      const recheck = applyStyleOverrides(nextSnap, cleaned);
      if (recheck.validationError) {
        nextOverrides = {};
        clearedIncompatible = true;
      } else {
        nextOverrides = cleaned;
      }
    }

    const prevStyle = get().getActiveStyle();
    const effective = computeCachedEffectiveStyle(nextSnap, nextOverrides);
    const curDoc = get().document;
    const kind = get().activeFileKind;
    const skipDocMutation = isNonSemanticDocument(kind, get().activeFileName);

    const norm = skipDocMutation
      ? { blocks: curDoc.blocks, legacyNumMismatches: 0 }
      : normalizeBlocksAgainstProfile(curDoc.blocks, effective, {
          migrateLegacyNum: true,
        });
    const blocksChanged = norm.blocks !== curDoc.blocks;
    const nextDoc: DocDocument = skipDocMutation
      ? curDoc
      : {
          ...curDoc,
          styleProfileId: nextSnap.id,
          blocks: norm.blocks,
          updatedAt: blocksChanged ? new Date().toISOString() : curDoc.updatedAt,
        };

    const prevNumbers = skipDocMutation
      ? new Map<string, string>()
      : computeHeadingNumbers(curDoc.blocks, prevStyle.numbering);
    const nextNumbers = skipDocMutation
      ? new Map<string, string>()
      : computeHeadingNumbers(norm.blocks, effective.numbering);
    const refHits =
      !skipDocMutation &&
      prevStyle.numbering.enabled &&
      effective.numbering.enabled
        ? findReferencesToChangedNumbers(norm.blocks, prevNumbers, nextNumbers)
        : [];

    const nextOdXml = skipDocMutation
      ? get().odDocXml
      : serializeBlocksWithLineMap(nextDoc.blocks, { profile: effective }).xml;

    set({
      activeStyleId: nextSnap.id,
      templateSnapshot: nextSnap,
      docOverrides: nextOverrides,
      templateUpgradeBanner: null,
      document: nextDoc,
      odDocXml: nextOdXml,
      rawText: skipDocMutation
        ? get().rawText
        : serializeDocumentToRawText(nextDoc, kind),
      undoStack: blocksChanged
        ? [...get().undoStack.slice(-(MAX_UNDO_STEPS - 1)), curDoc]
        : get().undoStack,
      redoStack: blocksChanged ? [] : get().redoStack,
      lastRenumberRefHits: refHits,
      styleVersion: get().styleVersion + 1,
      ...(blocksChanged
        ? { docContentVersion: get().docContentVersion + 1 }
        : {}),
      ...(!skipDocMutation ? { editRevision: get().editRevision + 1 } : {}),
      isDirty:
        !skipDocMutation &&
        (kind === "od" || (blocksChanged && isEditableDocumentKind(kind)))
          ? true
          : get().isDirty,
    });
    if (!skipDocMutation) {
      scheduleAutoSaveIfNeeded(get);
    }

    if (refHits.length > 0) {
      get().showToast(
        "info",
        `已切换模板「${nextSnap.name}」，注意有 ${refHits.length} 处正文交叉引用可能已变化（如“${refHits[0].referenceText}”）`
      );
    } else if (clearedIncompatible) {
      get().showToast(
        "info",
        `已切换模板「${nextSnap.name}」（原文档不兼容的局部样式覆写已重置）`
      );
    }
  },

  setActiveStyleId: (styleId) => {
    get().switchDocumentTemplate(styleId);
  },

  applyStyleToCurrentDoc: (editedProfile) => {
    const snap = get().templateSnapshot;
    const rawOverrides = diffStyleToOverrides(snap, editedProfile);
    const nextOverrides = filterDocumentOverrides(rawOverrides);
    const applied = applyStyleOverrides(snap, nextOverrides);
    if (applied.validationError) {
      get().showToast("error", `文档样式校验失败：${applied.validationError}`);
      return false;
    }

    const state = get();
    const kind = state.activeFileKind;
    const skipDocMutation = isNonSemanticDocument(kind, state.activeFileName);
    const curDoc = state.document;
    const norm = skipDocMutation
      ? { blocks: curDoc.blocks, legacyNumMismatches: 0 }
      : normalizeBlocksAgainstProfile(curDoc.blocks, applied.effective, {
          migrateLegacyNum: true,
        });
    const blocksChanged = norm.blocks !== curDoc.blocks;
    const nextDoc = blocksChanged
      ? { ...curDoc, blocks: norm.blocks, updatedAt: new Date().toISOString() }
      : curDoc;
    const nextOdXml = skipDocMutation
      ? state.odDocXml
      : serializeBlocksWithLineMap(nextDoc.blocks, {
          profile: applied.effective,
        }).xml;

    set({
      docOverrides: nextOverrides,
      document: nextDoc,
      odDocXml: nextOdXml,
      rawText:
        blocksChanged && !skipDocMutation
          ? serializeDocumentToRawText(nextDoc, kind)
          : state.rawText,
      styleVersion: state.styleVersion + 1,
      ...(blocksChanged
        ? { docContentVersion: state.docContentVersion + 1 }
        : {}),
      ...(!skipDocMutation ? { editRevision: state.editRevision + 1 } : {}),
      isDirty:
        !skipDocMutation && isEditableDocumentKind(kind)
          ? true
          : state.isDirty,
    });
    if (!skipDocMutation) {
      scheduleAutoSaveIfNeeded(get);
    }
    return true;
  },

  resetStyleOverride: (pointer) => {
    const state = get();
    const kind = state.activeFileKind;
    const skipDocMutation = isNonSemanticDocument(kind, state.activeFileName);
    const curDoc = state.document;

    let nextOverrides: DocStyleOverrides;
    let nextEffective: StyleProfile;
    if (!pointer) {
      nextOverrides = {};
      nextEffective = state.templateSnapshot;
    } else {
      const candidate = { ...state.docOverrides };
      if (!(pointer in candidate)) return;
      delete candidate[pointer];
      const check = applyStyleOverrides(state.templateSnapshot, candidate);
      if (check.validationError) {
        get().showToast(
          "error",
          `无法单独撤销该覆写（与其余覆写组合后非法：${check.validationError}），请先撤销关联参数或恢复全部模板默认`
        );
        return;
      }
      nextOverrides = candidate;
      nextEffective = check.effective;
    }

    const norm = skipDocMutation
      ? { blocks: curDoc.blocks, legacyNumMismatches: 0 }
      : normalizeBlocksAgainstProfile(curDoc.blocks, nextEffective, {
          migrateLegacyNum: true,
        });
    const blocksChanged = norm.blocks !== curDoc.blocks;
    const nextDoc = blocksChanged
      ? { ...curDoc, blocks: norm.blocks, updatedAt: new Date().toISOString() }
      : curDoc;
    const nextOdXml = skipDocMutation
      ? state.odDocXml
      : serializeBlocksWithLineMap(nextDoc.blocks, { profile: nextEffective })
          .xml;

    set({
      docOverrides: nextOverrides,
      document: nextDoc,
      odDocXml: nextOdXml,
      rawText:
        blocksChanged && !skipDocMutation
          ? serializeDocumentToRawText(nextDoc, kind)
          : state.rawText,
      styleVersion: state.styleVersion + 1,
      ...(blocksChanged
        ? { docContentVersion: state.docContentVersion + 1 }
        : {}),
      ...(!skipDocMutation ? { editRevision: state.editRevision + 1 } : {}),
      isDirty:
        !skipDocMutation && isEditableDocumentKind(kind)
          ? true
          : state.isDirty,
    });
    if (!skipDocMutation) {
      scheduleAutoSaveIfNeeded(get);
    }
  },

  syncUpgradedTemplate: (resolutions) => {
    const banner = get().templateUpgradeBanner;
    if (!banner) return false;

    const latest = get()
      .getAllStyles()
      .find((s) => s.id === banner.templateId);
    if (!latest) {
      set({ templateUpgradeBanner: null });
      get().showToast("error", "未在本机模板库中找到对应的升级模板");
      return false;
    }

    const nextSnap = cloneStyleProfile(normalizeProfileSchema(latest));
    const candidateOverrides: DocStyleOverrides = { ...get().docOverrides };
    for (const conflict of banner.conflicts) {
      const choice = resolutions?.[conflict.pointer] ?? "override";
      if (choice === "template") {
        delete candidateOverrides[conflict.pointer];
      }
    }

    // Prune orphan pointers and validate merged profile geometry & typography
    const probe = applyStyleOverrides(nextSnap, candidateOverrides);
    const orphanSet = new Set(probe.orphanPointers);
    const pruned: DocStyleOverrides = {};
    for (const [k, v] of Object.entries(candidateOverrides)) {
      if (!orphanSet.has(k) && !IDENTITY_OVERRIDE_POINTERS.has(k)) {
        pruned[k] = v;
      }
    }

    const validated = applyStyleOverrides(nextSnap, pruned);
    if (validated.validationError) {
      get().showToast(
        "error",
        `模板升级合并校验失败，已拒绝应用：${validated.validationError}`
      );
      return false;
    }

    // Minimize overrides against upgraded template snapshot
    const minimalOverrides = filterDocumentOverrides(
      diffStyleToOverrides(nextSnap, validated.effective)
    );
    const finalCheck = applyStyleOverrides(nextSnap, minimalOverrides);
    if (finalCheck.validationError) {
      get().showToast(
        "error",
        `模板升级合并校验失败，已拒绝应用：${finalCheck.validationError}`
      );
      return false;
    }

    const state = get();
    const kind = state.activeFileKind;
    const skipDocMutation = isNonSemanticDocument(kind, state.activeFileName);
    const curDoc = state.document;
    const norm = skipDocMutation
      ? { blocks: curDoc.blocks, legacyNumMismatches: 0 }
      : normalizeBlocksAgainstProfile(curDoc.blocks, finalCheck.effective, {
          migrateLegacyNum: true,
        });
    const blocksChanged = norm.blocks !== curDoc.blocks;
    const nextDoc = blocksChanged
      ? { ...curDoc, blocks: norm.blocks, updatedAt: new Date().toISOString() }
      : curDoc;
    const nextOdXml = skipDocMutation
      ? state.odDocXml
      : serializeBlocksWithLineMap(nextDoc.blocks, {
          profile: finalCheck.effective,
        }).xml;

    set({
      templateSnapshot: nextSnap,
      docOverrides: minimalOverrides,
      activeStyleId: nextSnap.id,
      templateUpgradeBanner: null,
      document: nextDoc,
      odDocXml: nextOdXml,
      rawText:
        blocksChanged && !skipDocMutation
          ? serializeDocumentToRawText(nextDoc, kind)
          : state.rawText,
      styleVersion: state.styleVersion + 1,
      ...(blocksChanged
        ? { docContentVersion: state.docContentVersion + 1 }
        : {}),
      ...(!skipDocMutation ? { editRevision: state.editRevision + 1 } : {}),
      isDirty:
        !skipDocMutation && isEditableDocumentKind(kind)
          ? true
          : state.isDirty,
    });
    if (!skipDocMutation) {
      scheduleAutoSaveIfNeeded(get);
    }
    get().showToast("success", `已同步模板「${nextSnap.name}」的最新更新`);
    return true;
  },

  dismissTemplateUpgradeBanner: () => set({ templateUpgradeBanner: null }),

  saveStyleProfile: async (profile) => {
    const validationErr = validateStyleProfile(profile);
    if (validationErr) {
      get().showToast("error", `模板样式校验失败：${validationErr}`);
      return null;
    }

    const existing = get().customStyles;
    const isBuiltin = BUILTIN_STYLE_PRESETS.some((b) => b.id === profile.id);
    const candidate: StyleProfile = isBuiltin
      ? {
          ...cloneStyleProfile(profile),
          schemaVersion: CURRENT_STYLE_SCHEMA_VERSION,
          id: `custom-${Date.now().toString(36)}`,
          name: `${profile.name} (自定义)`,
          category: "custom",
        }
      : {
          ...cloneStyleProfile(profile),
          schemaVersion: profile.schemaVersion ?? CURRENT_STYLE_SCHEMA_VERSION,
          id: sanitizeStyleId(profile.id),
        };

    let savedProfile = candidate;
    if (isTauriRuntime()) {
      try {
        savedProfile = await saveInstalledStyle(candidate);
      } catch (e) {
        get().showToast("error", `保存本机样式模板 (.ods) 失败: ${String(e)}`);
        return null;
      }
    }

    const next = existing.some((s) => s.id === savedProfile.id)
      ? existing.map((s) => (s.id === savedProfile.id ? savedProfile : s))
      : [...existing, savedProfile];

    if (!isTauriRuntime()) {
      try {
        localStorage.setItem(STORAGE_CUSTOM_STYLES_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
    }

    const state = get();
    if (state.activeFileKind === "od") {
      if (state.templateSnapshot.id === savedProfile.id) {
        const hasOverrides = Object.keys(state.docOverrides).length > 0;
        if (!hasOverrides) {
          const nextSnap = cloneStyleProfile(savedProfile);
          const norm = normalizeBlocksAgainstProfile(
            state.document.blocks,
            nextSnap,
            { migrateLegacyNum: true }
          );
          const blocksChanged = norm.blocks !== state.document.blocks;
          const nextDoc = blocksChanged
            ? {
                ...state.document,
                blocks: norm.blocks,
                updatedAt: new Date().toISOString(),
              }
            : state.document;
          const nextOdXml = serializeBlocksWithLineMap(nextDoc.blocks, {
            profile: nextSnap,
          }).xml;

          set({
            customStyles: next,
            templateSnapshot: nextSnap,
            templateUpgradeBanner: null,
            document: nextDoc,
            odDocXml: nextOdXml,
            rawText: blocksChanged
              ? serializeDocumentToRawText(nextDoc, state.activeFileKind)
              : state.rawText,
            styleVersion: state.styleVersion + 1,
            ...(blocksChanged
              ? { docContentVersion: state.docContentVersion + 1 }
              : {}),
            editRevision: state.editRevision + 1,
            isDirty: true,
          });
          scheduleAutoSaveIfNeeded(get);
          get().showToast(
            "success",
            `已保存样式模板「${savedProfile.name}」并同步更新当前文档`
          );
          return savedProfile;
        }
        const conflicts = detectTemplateUpgradeConflicts(
          state.templateSnapshot,
          savedProfile,
          state.docOverrides
        );
        set({
          customStyles: next,
          templateUpgradeBanner: {
            templateId: savedProfile.id,
            templateName: savedProfile.name,
            conflicts,
          },
        });
        get().showToast(
          "info",
          `已更新模板「${savedProfile.name}」；当前文档存在局部微调，可在顶部横幅决定是否同步升级`
        );
        return savedProfile;
      }

      set({ customStyles: next });
      get().showToast("success", `已保存本机样式模板「${savedProfile.name}」(.ods)`);
      return savedProfile;
    }

    if (isNonSemanticDocument(state.activeFileKind, state.activeFileName)) {
      set({ customStyles: next });
      get().showToast("success", `已保存本机样式模板「${savedProfile.name}」(.ods)`);
      return savedProfile;
    }

    const nextSnap = cloneStyleProfile(savedProfile);
    const norm = normalizeBlocksAgainstProfile(state.document.blocks, nextSnap, {
      migrateLegacyNum: true,
    });
    const blocksChanged = norm.blocks !== state.document.blocks;
    const nextDoc: DocDocument = {
      ...state.document,
      styleProfileId: savedProfile.id,
      blocks: norm.blocks,
      updatedAt: blocksChanged ? new Date().toISOString() : state.document.updatedAt,
    };
    const nextOdXml = serializeBlocksWithLineMap(nextDoc.blocks, {
      profile: nextSnap,
    }).xml;

    set({
      customStyles: next,
      activeStyleId: savedProfile.id,
      templateSnapshot: nextSnap,
      docOverrides: {},
      document: nextDoc,
      odDocXml: nextOdXml,
      rawText: blocksChanged
        ? serializeDocumentToRawText(nextDoc, state.activeFileKind)
        : state.rawText,
      styleVersion: state.styleVersion + 1,
      ...(blocksChanged
        ? { docContentVersion: state.docContentVersion + 1 }
        : {}),
    });
    get().showToast("success", `已保存本机样式模板「${savedProfile.name}」(.ods)`);
    return savedProfile;
  },

  deleteCustomStyle: async (styleId) => {
    if (BUILTIN_STYLE_PRESETS.some((b) => b.id === styleId)) {
      get().showToast("info", "内置预置样式模板不可删除");
      return;
    }

    if (isTauriRuntime()) {
      try {
        await deleteInstalledStyle(styleId);
      } catch (e) {
        get().showToast("error", `删除本机样式模板失败: ${String(e)}`);
        return;
      }
    }

    const next = get().customStyles.filter((s) => s.id !== styleId);
    if (!isTauriRuntime()) {
      try {
        localStorage.setItem(STORAGE_CUSTOM_STYLES_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
    }

    const state = get();
    const isBoundToCurrentDoc = state.templateSnapshot.id === styleId;
    const clearBanner = state.templateUpgradeBanner?.templateId === styleId;

    // Preserve document's embedded templateSnapshot so deleting a library template NEVER breaks layout!
    set({
      customStyles: next,
      ...(clearBanner ? { templateUpgradeBanner: null } : {}),
    });

    get().showToast(
      "success",
      isBoundToCurrentDoc
        ? "已从本机模板库删除该模板（当前文档已保留内嵌样式快照，排版不受影响）"
        : "已从本机模板库删除该样式模板"
    );
  },

  importStyleOdsDialog: async () => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中导入 .ods 样式模板");
      return null;
    }
    const sourcePath = await pickImportOdsFile();
    if (!sourcePath) return null;
    try {
      const imported = await importStyleOds(sourcePath);
      const installed = await listInstalledStyles();
      const allStyles = [...BUILTIN_STYLE_PRESETS, ...installed];
      const state = get();
      const banner =
        state.activeFileKind === "od"
          ? computeTemplateUpgradeBanner(
              state.templateSnapshot,
              state.docOverrides,
              allStyles
            )
          : state.templateUpgradeBanner;

      set({
        customStyles: installed,
        stylesLoaded: true,
        templateUpgradeBanner: banner,
      });
      get().showToast("success", `已导入样式模板「${imported.name}」(.ods)`);
      return imported;
    } catch (e) {
      get().showToast("error", `导入 .ods 模板失败: ${String(e)}`);
      return null;
    }
  },

  exportStyleOdsDialog: async (profile) => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中导出 .ods 样式模板");
      return null;
    }
    const defaultName = profile.name?.trim() || profile.id || "onedoc-style";
    const targetPath = await pickExportOdsPath(defaultName);
    if (!targetPath) return null;
    try {
      const written = await exportStyleOds(normalizeProfileSchema(profile), targetPath);
      get().showToast("success", `已导出样式模板：${written}`);
      return written;
    } catch (e) {
      get().showToast("error", `导出 .ods 模板失败: ${String(e)}`);
      return null;
    }
  },

  installEmbeddedTemplate: async () => {
    const snap = normalizeProfileSchema(cloneStyleProfile(get().templateSnapshot));
    const validationErr = validateStyleProfile(snap);
    if (validationErr) {
      get().showToast("error", `内嵌模板校验失败：${validationErr}`);
      return null;
    }

    const builtinMatch = BUILTIN_STYLE_PRESETS.find((b) => b.id === snap.id);
    if (builtinMatch) {
      const snapFp = computeStyleFingerprint(snap);
      const builtinFp = computeStyleFingerprint(normalizeProfileSchema(builtinMatch));
      if (snapFp === builtinFp) {
        get().showToast("info", "当前文档使用的已是内置预置模板，无需重复安装");
        return builtinMatch;
      }
      const suffix = `-${Date.now().toString(36)}`;
      const baseId = sanitizeStyleId(snap.id).slice(
        0,
        Math.max(1, MAX_STYLE_ID_LEN - "custom-".length - suffix.length)
      );
      snap.id = sanitizeStyleId(`custom-${baseId}${suffix}`);
      snap.name = `${snap.name} (文档内嵌)`;
      snap.category = "custom";
    } else {
      snap.id = sanitizeStyleId(snap.id);
    }

    let saved = snap;
    if (isTauriRuntime()) {
      try {
        saved = await saveInstalledStyle(snap);
      } catch (e) {
        get().showToast("error", `安装内嵌模板失败: ${String(e)}`);
        return null;
      }
    }

    const existing = get().customStyles;
    const next = existing.some((s) => s.id === saved.id)
      ? existing.map((s) => (s.id === saved.id ? saved : s))
      : [...existing, saved];

    if (!isTauriRuntime()) {
      try {
        localStorage.setItem(STORAGE_CUSTOM_STYLES_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
    }

    const allStyles = [...BUILTIN_STYLE_PRESETS, ...next];
    const banner =
      get().activeFileKind === "od"
        ? computeTemplateUpgradeBanner(
            get().templateSnapshot,
            get().docOverrides,
            allStyles
          )
        : null;

    set({
      customStyles: next,
      templateUpgradeBanner: banner,
    });
    get().showToast("success", `已将文档内嵌模板「${saved.name}」安装到本机模板库`);
    return saved;
  },

  extractStyleFromDocxDialog: async (explicitPath) => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中使用 .docx 范文样式提取");
      return null;
    }
    const filePath = explicitPath ?? (await pickDocxFile());
    if (!filePath) return null;
    try {
      const base = cloneStyleProfile(get().getActiveStyle());
      const res = await extractDocxStyleProfile(filePath, base);
      const saved = await get().saveStyleProfile(res.profile);
      if (!saved) return null;
      get().showToast(
        "success",
        `已从范文提取样式：${res.summary.slice(0, 2).join("；")}`
      );
      return saved;
    } catch (e) {
      get().showToast("error", `提取样式失败: ${String(e)}`);
      return null;
    }
  },

  startAnalyzeDocxForStyle: async (docxPath) => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中执行 .docx 样式聚类分析");
      return null;
    }
    const filePath = docxPath ?? (await pickDocxFile());
    if (!filePath) return null;
    try {
      const base = cloneStyleProfile(get().getActiveStyle());
      const analysis = await analyzeDocxStyles(filePath, base);
      set({
        pendingStyleAnalysis: {
          sourcePath: filePath,
          mode: "extract",
          analysis,
        },
      });
      return analysis;
    } catch (e) {
      get().showToast("error", `分析 .docx 样式失败: ${String(e)}`);
      return null;
    }
  },

  startAnalyzeDocxForConvert: async (docxPath) => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中执行 .docx 转换分析");
      return null;
    }
    try {
      const base = cloneStyleProfile(get().getActiveStyle());
      const analysis = await analyzeDocxStyles(docxPath, base);
      set({
        pendingStyleAnalysis: {
          sourcePath: docxPath,
          mode: "convert",
          analysis,
        },
      });
      return analysis;
    } catch (e) {
      get().showToast("error", `分析 .docx 结构失败: ${String(e)}`);
      return null;
    }
  },

  clearPendingStyleAnalysis: () => set({ pendingStyleAnalysis: null }),

  confirmExtractStyleWithMapping: async (profileName, mapping) => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中安装提取的样式模板");
      return null;
    }
    const pending = get().pendingStyleAnalysis;
    if (!pending) return null;
    try {
      const mapped = await applyRoleMappingToProfile(pending.analysis, mapping);
      const isBuiltin = BUILTIN_STYLE_PRESETS.some((b) => b.id === mapped.id);
      const finalProfile: StyleProfile = {
        ...cloneStyleProfile(mapped),
        schemaVersion: CURRENT_STYLE_SCHEMA_VERSION,
        id:
          isBuiltin || !mapped.id
            ? `custom-${Date.now().toString(36)}`
            : sanitizeStyleId(mapped.id),
        name: profileName.trim() || mapped.name || "提取样式模板",
        category: "custom",
      };

      const validationErr = validateStyleProfile(finalProfile);
      if (validationErr) {
        get().showToast("error", `提取样式校验失败：${validationErr}`);
        return null;
      }

      const saved = await saveInstalledStyle(finalProfile);
      const existing = get().customStyles;
      const next = existing.some((s) => s.id === saved.id)
        ? existing.map((s) => (s.id === saved.id ? saved : s))
        : [...existing, saved];

      set({
        customStyles: next,
        pendingStyleAnalysis: null,
      });
      get().showToast("success", `已提取并安装本机样式模板「${saved.name}」(.ods)`);
      return saved;
    } catch (e) {
      get().showToast("error", `应用角色映射并安装模板失败: ${String(e)}`);
      return null;
    }
  },

  convertDocxToOd: async (docxPath, targetStyle, roleOverrides, outputName) => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中将 .docx 转换为 .od 文档");
      return null;
    }
    try {
      const targetSnap = cloneStyleProfile(normalizeProfileSchema(targetStyle));
      const imported = await importDocxToAstWithMapping(
        docxPath,
        targetSnap.id,
        roleOverrides ?? null
      );

      const prevNumbers = new Map<string, string>();
      for (const b of imported.blocks) {
        if (b.type === "heading" && b.numPrefix) {
          prevNumbers.set(b.id, b.numPrefix);
        }
      }

      const norm = normalizeBlocksAgainstProfile(imported.blocks, targetSnap, {
        migrateLegacyNum: true,
      });
      const finalBlocks = norm.blocks;

      let refHits: ChangedNumberReferenceHit[] = [];
      if (targetSnap.numbering.enabled && prevNumbers.size > 0) {
        const nextNumbers = computeHeadingNumbers(
          finalBlocks,
          targetSnap.numbering
        );
        refHits = findReferencesToChangedNumbers(
          finalBlocks,
          prevNumbers,
          nextNumbers
        );
      }

      const finalDoc: DocDocument = {
        ...imported,
        styleProfileId: targetSnap.id,
        blocks: finalBlocks,
        updatedAt: new Date().toISOString(),
      };

      const ws = get().workspacePath;
      const stem =
        getBaseName(docxPath).replace(/\.docx$/i, "") || "转换文档";
      const rawOut = (outputName?.trim() || stem).replace(/\.docx$/i, "");
      const isAbsOut = isAbsoluteFsPath(rawOut);

      let targetOdPath: string;
      if (isAbsOut) {
        targetOdPath = rawOut.toLowerCase().endsWith(".od")
          ? rawOut
          : `${rawOut}.od`;
      } else {
        const cleanFile = rawOut.replace(/[\\/:*?"<>|]/g, "_") || stem;
        const fileWithExt = cleanFile.toLowerCase().endsWith(".od")
          ? cleanFile
          : `${cleanFile}.od`;
        const baseDir = ws || getParentDir(docxPath);
        targetOdPath = baseDir ? joinFsPath(baseDir, fileWithExt) : fileWithExt;
      }

      // Guard: NEVER overwrite source .docx
      if (pathsEqual(targetOdPath, docxPath)) {
        targetOdPath = `${docxPath}.od`;
      }

      const saved = await fileSaveCoordinator.enqueue<OdSaveResult>({
        targetPath: targetOdPath,
        docId: finalDoc.id,
        revision: 0,
        intent: "manual",
        forceWrite: true,
        coalescable: false,
        execute: () =>
          writeOdFile(targetOdPath, finalDoc, targetSnap, {}, ws, null),
      });

      set({ pendingStyleAnalysis: null });
      await get().refreshFileTree();

      const outName = getBaseName(saved.path);
      await get().openFileNode({
        name: outName,
        path: saved.path,
        relativePath: outName,
        isDir: false,
        kind: "od",
      });

      set({ lastRenumberRefHits: refHits });

      if (refHits.length > 0) {
        get().showToast(
          "info",
          `已转换为 ${outName}（已按模板统一编号，注意有 ${refHits.length} 处正文交叉引用可能已过期）`
        );
      } else if (norm.legacyNumMismatches > 0) {
        get().showToast(
          "success",
          `已转换为 ${outName}（已按模板自动编号规则统一 ${norm.legacyNumMismatches} 处原标题编号）`
        );
      } else {
        get().showToast("success", `已将 .docx 转换为 OneDoc 文档：${outName}`);
      }
      return saved.path;
    } catch (e) {
      get().showToast("error", `转换 .docx 为 .od 失败: ${String(e)}`);
      return null;
    }
  },

  toggleBlockSelection: (blockId, multi = false) => {
    const prev = get().selectedBlockIds;
    if (multi) {
      const exists = prev.includes(blockId);
      set({
        selectedBlockIds: exists
          ? prev.filter((id) => id !== blockId)
          : [...prev, blockId],
      });
    } else {
      set({
        selectedBlockIds:
          prev.length === 1 && prev[0] === blockId ? [] : [blockId],
      });
    }
  },

  clearSelection: () => set({ selectedBlockIds: [] }),

  insertBlockAfterSelected: (block) => {
    const cur = get().document;
    const selected = get().selectedBlockIds;
    let insertIdx = cur.blocks.length;
    if (selected.length > 0) {
      const lastId = selected[selected.length - 1];
      const found = cur.blocks.findIndex((b) => b.id === lastId);
      if (found !== -1) {
        insertIdx = found + 1;
      }
    }
    const nextBlocks = [
      ...cur.blocks.slice(0, insertIdx),
      block,
      ...cur.blocks.slice(insertIdx),
    ];
    get().updateDocument({ ...cur, blocks: nextBlocks }, true);
    const insertedId = get().document.blocks[insertIdx]?.id ?? block.id;
    set({ selectedBlockIds: [insertedId] });
    get().requestScrollToBlock(insertedId);
  },

  updateDocument: (nextDoc, pushUndo = true) => {
    const state = get();
    const prev = state.document;
    const activeStyle = state.getActiveStyle();
    const norm = normalizeBlocksAgainstProfile(nextDoc.blocks, activeStyle, {
      migrateLegacyNum: true,
    });
    const reconciledBlocks =
      nextDoc.id === prev.id
        ? reconcileBlockIds(prev.blocks, norm.blocks)
        : norm.blocks;
    const finalDoc: DocDocument = {
      ...nextDoc,
      blocks: reconciledBlocks,
      updatedAt: new Date().toISOString(),
    };

    const undoStack = pushUndo
      ? [...state.undoStack.slice(-(MAX_UNDO_STEPS - 1)), prev]
      : state.undoStack;
    const isJson = isPlainTextJsonFile(
      state.activeFileKind,
      state.activeFileName
    );
    const nextRaw = isJson
      ? state.rawText
      : serializeDocumentToRawText(finalDoc, state.activeFileKind);
    const nextOdXml = isJson
      ? state.odDocXml
      : serializeBlocksWithLineMap(finalDoc.blocks, { profile: activeStyle }).xml;

    set({
      document: finalDoc,
      rawText: nextRaw,
      odDocXml: nextOdXml,
      odCorruptError: null,
      undoStack,
      redoStack: pushUndo ? [] : state.redoStack,
      docContentVersion: state.docContentVersion + 1,
      editRevision: state.editRevision + 1,
      isDirty: isEditableDocumentKind(state.activeFileKind)
        ? true
        : state.isDirty,
    });
    scheduleAutoSaveIfNeeded(get);
  },

  updateRawText: (text) => {
    const state = get();
    const kind = state.activeFileKind;
    const curDoc = state.document;

    if (isPlainTextJsonFile(kind, state.activeFileName)) {
      set({
        rawText: text,
        editRevision: state.editRevision + 1,
        isDirty: isEditableDocumentKind(kind) ? true : state.isDirty,
      });
      scheduleAutoSaveIfNeeded(get);
      return;
    }

    const activeStyle = state.getActiveStyle();
    const undoStack = [...state.undoStack.slice(-(MAX_UNDO_STEPS - 1)), curDoc];

    if (kind === "txt") {
      const lines = text.replace(/\r\n/g, "\n").split("\n");
      const rawBlocks: DocBlock[] = lines
        .filter((l) => l.trim().length > 0)
        .map((l, idx) => ({
          type: "paragraph",
          id: `txt-${idx}`,
          runs: [{ text: l }],
          indent: false,
        }));
      const norm = normalizeBlocksAgainstProfile(rawBlocks, activeStyle, {
        migrateLegacyNum: true,
      });
      const blocks = reconcileBlockIds(curDoc.blocks, norm.blocks);
      set({
        rawText: text,
        document: { ...curDoc, blocks, updatedAt: new Date().toISOString() },
        odDocXml: serializeBlocksWithLineMap(blocks, { profile: activeStyle })
          .xml,
        undoStack,
        redoStack: [],
        docContentVersion: state.docContentVersion + 1,
        editRevision: state.editRevision + 1,
        isDirty: isEditableDocumentKind(kind) ? true : state.isDirty,
      });
      scheduleAutoSaveIfNeeded(get);
      return;
    }

    const parsed = markdownToAst(
      text,
      curDoc.title,
      state.activeStyleId,
      curDoc.id
    );
    const norm = normalizeBlocksAgainstProfile(parsed.blocks, activeStyle, {
      migrateLegacyNum: true,
    });
    const blocks = reconcileBlockIds(curDoc.blocks, norm.blocks);
    const finalDoc: DocDocument = { ...parsed, blocks };
    set({
      rawText: text,
      document: finalDoc,
      odDocXml: serializeBlocksWithLineMap(blocks, { profile: activeStyle }).xml,
      undoStack,
      redoStack: [],
      docContentVersion: state.docContentVersion + 1,
      editRevision: state.editRevision + 1,
      isDirty: isEditableDocumentKind(kind) ? true : state.isDirty,
    });
    scheduleAutoSaveIfNeeded(get);
  },

  updateOdDocXml: (nextXml, opts) => {
    const state = get();
    const curDoc = state.document;
    const activeStyle = state.getActiveStyle();
    const existingIds = collectBaselineBlockIds(curDoc, state.pendingDiff);

    const parsed = odXmlToBlocks(nextXml, {
      numbering: activeStyle.numbering,
      profile: activeStyle,
      existingIds,
    });

    if (parsed.error) {
      const errMsg =
        parsed.errorLine !== undefined && !parsed.error.includes(`第 ${parsed.errorLine} 行`)
          ? `第 ${parsed.errorLine} 行: ${parsed.error}`
          : parsed.error;
      // Preserve user's raw XML text, mark dirty, and debounce-persist recovery draft so edits are NEVER lost
      set({
        odDocXml: nextXml,
        odCorruptError: errMsg,
        editRevision: state.editRevision + 1,
        isDirty: isEditableDocumentKind(state.activeFileKind)
          ? true
          : state.isDirty,
      });
      cancelAutoSaveTimer();
      scheduleOdRecoveryDraft(get);
      return false;
    }

    cancelOdRecoveryTimer();
    const norm = normalizeBlocksAgainstProfile(parsed.blocks, activeStyle, {
      migrateLegacyNum: true,
    });
    const reconciledBlocks = reconcileBlockIds(curDoc.blocks, norm.blocks);
    const canonicalXml = serializeBlocksWithLineMap(reconciledBlocks, {
      profile: activeStyle,
    }).xml;

    const titleBlock = reconciledBlocks.find((b) => b.type === "title");
    const nextTitle =
      titleBlock && titleBlock.type === "title" && titleBlock.text.trim()
        ? titleBlock.text
        : curDoc.title;
    const nextDoc: DocDocument = {
      ...curDoc,
      title: nextTitle,
      blocks: reconciledBlocks,
      updatedAt: new Date().toISOString(),
    };

    set({
      document: nextDoc,
      rawText: serializeDocumentToRawText(nextDoc, state.activeFileKind),
      odDocXml: opts?.normalize ? canonicalXml : nextXml,
      odCorruptError: null,
      undoStack: [...state.undoStack.slice(-(MAX_UNDO_STEPS - 1)), curDoc],
      redoStack: [],
      pendingDiff: null,
      docContentVersion: state.docContentVersion + 1,
      editRevision: state.editRevision + 1,
      isDirty: isEditableDocumentKind(state.activeFileKind)
        ? true
        : state.isDirty,
    });
    scheduleAutoSaveIfNeeded(get);
    return true;
  },

  flushOdRecoveryDraft: () => {
    cancelOdRecoveryTimer();
    const state = get();
    if (state.odCorruptError && state.odDocXml) {
      saveOdRecoveryDraftNow(
        state.activeFilePath,
        state.document.id,
        state.odDocXml,
        state.odManifest?.updatedAt ?? state.document.updatedAt,
        state.editRevision
      );
    }
  },

  restoreOdRecoveryDraft: () => {
    const draft = get().pendingOdRecoveryDraft;
    if (!draft) return;
    set({ pendingOdRecoveryDraft: null, viewMode: "source" });
    const ok = get().updateOdDocXml(draft.xml);
    get().showToast(
      ok ? "success" : "info",
      ok
        ? "已恢复上次的 doc.xml 源码草稿，可按 Ctrl+S 正式保存"
        : "已恢复上次的 doc.xml 源码草稿（仍有语法错误，请继续修复后保存）"
    );
  },

  discardOdRecoveryDraft: () => {
    cancelOdRecoveryTimer();
    const state = get();
    const draft = state.pendingOdRecoveryDraft;
    clearOdRecoveryDraft(state.activeFilePath, state.document.id);
    if (draft) {
      clearOdRecoveryDraft(draft.path, draft.docId);
    }
    set({ pendingOdRecoveryDraft: null });
    get().showToast("info", "已丢弃本地 doc.xml 恢复草稿");
  },

  undo: () => {
    const state = get();
    const stack = state.undoStack;
    if (stack.length === 0) return;
    const cur = state.document;
    const prev = stack[stack.length - 1];
    const activeStyle = state.getActiveStyle();
    const norm = normalizeBlocksAgainstProfile(prev.blocks, activeStyle, {
      migrateLegacyNum: true,
    });
    const finalPrev: DocDocument =
      norm.blocks === prev.blocks ? prev : { ...prev, blocks: norm.blocks };
    const isJson = isPlainTextJsonFile(
      state.activeFileKind,
      state.activeFileName
    );
    const nextRaw = isJson
      ? state.rawText
      : serializeDocumentToRawText(finalPrev, state.activeFileKind);
    set({
      document: finalPrev,
      rawText: nextRaw,
      odDocXml: isJson
        ? state.odDocXml
        : serializeBlocksWithLineMap(finalPrev.blocks, { profile: activeStyle })
            .xml,
      odCorruptError: null,
      undoStack: stack.slice(0, -1),
      redoStack: [...state.redoStack.slice(-(MAX_UNDO_STEPS - 1)), cur],
      pendingDiff: null,
      docContentVersion: state.docContentVersion + 1,
      editRevision: state.editRevision + 1,
      isDirty: isEditableDocumentKind(state.activeFileKind)
        ? true
        : state.isDirty,
    });
    scheduleAutoSaveIfNeeded(get);
  },

  redo: () => {
    const state = get();
    const rStack = state.redoStack;
    if (rStack.length === 0) return;
    const cur = state.document;
    const next = rStack[rStack.length - 1];
    const activeStyle = state.getActiveStyle();
    const norm = normalizeBlocksAgainstProfile(next.blocks, activeStyle, {
      migrateLegacyNum: true,
    });
    const finalNext: DocDocument =
      norm.blocks === next.blocks ? next : { ...next, blocks: norm.blocks };
    const isJson = isPlainTextJsonFile(
      state.activeFileKind,
      state.activeFileName
    );
    const nextRaw = isJson
      ? state.rawText
      : serializeDocumentToRawText(finalNext, state.activeFileKind);
    set({
      document: finalNext,
      rawText: nextRaw,
      odDocXml: isJson
        ? state.odDocXml
        : serializeBlocksWithLineMap(finalNext.blocks, { profile: activeStyle })
            .xml,
      odCorruptError: null,
      undoStack: [...state.undoStack.slice(-(MAX_UNDO_STEPS - 1)), cur],
      redoStack: rStack.slice(0, -1),
      pendingDiff: null,
      docContentVersion: state.docContentVersion + 1,
      editRevision: state.editRevision + 1,
      isDirty: isEditableDocumentKind(state.activeFileKind)
        ? true
        : state.isDirty,
    });
    scheduleAutoSaveIfNeeded(get);
  },

  applyAgentProposal: (summary, proposedBlocks, newTitle) => {
    const state = get();
    const cur = state.document;
    const activeStyle = state.getActiveStyle();
    const nextTitle = newTitle?.trim() || cur.title;

    const norm = normalizeBlocksAgainstProfile(proposedBlocks, activeStyle, {
      migrateLegacyNum: true,
    });

    // If current document is virtually empty, apply directly and record undo
    if (cur.blocks.length === 0) {
      state.updateDocument(
        {
          ...cur,
          title: nextTitle,
          blocks: norm.blocks,
        },
        true
      );
      return;
    }

    const reconciled = reconcileBlockIds(cur.blocks, norm.blocks);
    const diff = createPendingDiff(summary, cur.blocks, reconciled);
    set({
      pendingDiff: diff,
      document: newTitle ? { ...cur, title: nextTitle } : cur,
      ...(newTitle
        ? {
            editRevision: state.editRevision + 1,
            isDirty: isEditableDocumentKind(state.activeFileKind)
              ? true
              : state.isDirty,
          }
        : {}),
      viewMode: state.viewMode === "source" ? "preview" : state.viewMode,
    });
  },

  acceptDiffEntry: (key) => {
    const state = get();
    const diff = state.pendingDiff;
    if (!diff) return;
    const { nextBase, remaining } = resolveDiffEntry(diff, key, true);
    const cur = state.document;
    const activeStyle = state.getActiveStyle();
    const norm = normalizeBlocksAgainstProfile(nextBase, activeStyle, {
      migrateLegacyNum: true,
    });
    const reconciled = reconcileBlockIds(cur.blocks, norm.blocks);
    const nextDoc: DocDocument = {
      ...cur,
      blocks: reconciled,
      updatedAt: new Date().toISOString(),
    };
    set({
      undoStack: [...state.undoStack.slice(-(MAX_UNDO_STEPS - 1)), cur],
      redoStack: [],
      document: nextDoc,
      rawText: serializeDocumentToRawText(nextDoc, state.activeFileKind),
      odDocXml: serializeBlocksWithLineMap(nextDoc.blocks, {
        profile: activeStyle,
      }).xml,
      odCorruptError: null,
      pendingDiff: remaining,
      docContentVersion: state.docContentVersion + 1,
      editRevision: state.editRevision + 1,
      isDirty: isEditableDocumentKind(state.activeFileKind)
        ? true
        : state.isDirty,
    });
    scheduleAutoSaveIfNeeded(get);
  },

  rejectDiffEntry: (key) => {
    const state = get();
    const diff = state.pendingDiff;
    if (!diff) return;
    const { nextBase, remaining } = resolveDiffEntry(diff, key, false);
    const cur = state.document;
    const activeStyle = state.getActiveStyle();
    const norm = normalizeBlocksAgainstProfile(nextBase, activeStyle, {
      migrateLegacyNum: true,
    });
    const nextDoc: DocDocument = {
      ...cur,
      blocks: norm.blocks,
      updatedAt: new Date().toISOString(),
    };
    const nextOdXml = serializeBlocksWithLineMap(nextDoc.blocks, {
      profile: activeStyle,
    }).xml;
    const changed = nextOdXml !== state.odDocXml;
    set({
      document: nextDoc,
      rawText: serializeDocumentToRawText(nextDoc, state.activeFileKind),
      odDocXml: nextOdXml,
      pendingDiff: remaining,
      ...(changed
        ? {
            docContentVersion: state.docContentVersion + 1,
            editRevision: state.editRevision + 1,
          }
        : {}),
    });
  },

  acceptAllDiffs: () => {
    const state = get();
    const diff = state.pendingDiff;
    if (!diff) return;
    const cur = state.document;
    const activeStyle = state.getActiveStyle();
    const resolvedBlocks = resolveAcceptAllDiffs(diff);
    const norm = normalizeBlocksAgainstProfile(resolvedBlocks, activeStyle, {
      migrateLegacyNum: true,
    });
    const reconciled = reconcileBlockIds(cur.blocks, norm.blocks);
    const nextDoc: DocDocument = {
      ...cur,
      blocks: reconciled,
      updatedAt: new Date().toISOString(),
    };
    set({
      undoStack: [...state.undoStack.slice(-(MAX_UNDO_STEPS - 1)), cur],
      redoStack: [],
      document: nextDoc,
      rawText: serializeDocumentToRawText(nextDoc, state.activeFileKind),
      odDocXml: serializeBlocksWithLineMap(nextDoc.blocks, {
        profile: activeStyle,
      }).xml,
      odCorruptError: null,
      pendingDiff: null,
      docContentVersion: state.docContentVersion + 1,
      editRevision: state.editRevision + 1,
      isDirty: isEditableDocumentKind(state.activeFileKind)
        ? true
        : state.isDirty,
    });
    scheduleAutoSaveIfNeeded(get);
    state.showToast("success", "已应用全部 AI 修改建议");
  },

  rejectAllDiffs: () => {
    const state = get();
    const diff = state.pendingDiff;
    if (diff) {
      const keptBlocks = resolveRejectAllDiffs(diff);
      const cur = state.document;
      const activeStyle = state.getActiveStyle();
      const norm = normalizeBlocksAgainstProfile(keptBlocks, activeStyle, {
        migrateLegacyNum: true,
      });
      const nextDoc: DocDocument = {
        ...cur,
        blocks: norm.blocks,
        updatedAt: new Date().toISOString(),
      };
      const nextOdXml = serializeBlocksWithLineMap(nextDoc.blocks, {
        profile: activeStyle,
      }).xml;
      const changed = nextOdXml !== state.odDocXml;
      set({
        document: nextDoc,
        rawText: serializeDocumentToRawText(nextDoc, state.activeFileKind),
        odDocXml: nextOdXml,
        pendingDiff: null,
        ...(changed
          ? {
              docContentVersion: state.docContentVersion + 1,
              editRevision: state.editRevision + 1,
            }
          : {}),
      });
    } else {
      set({ pendingDiff: null });
    }
    state.showToast("info", "已拒绝本次 AI 修改");
  },

  openWorkspaceDialog: async () => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端打开本地文件夹");
      return;
    }
    const dir = await pickWorkspaceFolder();
    if (dir) {
      await get().loadWorkspace(dir);
    }
  },

  loadWorkspace: async (path) => {
    if (!isTauriRuntime()) return;
    const ok = await workspaceScanCoordinator.load(path);
    if (!ok || !pathsEqual(get().workspacePath, path)) return;

    // Silently migrate any legacy `.onedoc/styles/*.json` in this workspace to local `.ods` store once
    const migratedSet = loadMigratedWorkspaces();
    if (!migratedSet.has(path)) {
      try {
        const migrated = await migrateLegacyStyles([], path);
        markWorkspaceStylesMigrated(path);
        if (migrated.length > 0 && pathsEqual(get().workspacePath, path)) {
          const installed = await listInstalledStyles();
          set({ customStyles: installed, stylesLoaded: true });
          get().showToast(
            "info",
            `已将工作区中 ${migrated.length} 个旧版样式迁移至本机模板库 (.ods)`
          );
        }
      } catch (err) {
        console.error(
          "[useAppStore] Workspace legacy style migration failed:",
          err
        );
        if (pathsEqual(get().workspacePath, path)) {
          get().showToast(
            "error",
            `工作区旧版样式迁移失败（将在下次打开时重试）：${String(err)}`
          );
        }
      }
    }

    if (pathsEqual(get().workspacePath, path)) {
      storeEvents.emit("workspace:loaded", {
        workspacePath: path,
        onError: (err) => {
          console.error(
            "[useAppStore] Failed to refresh agent sessions after loading workspace:",
            err
          );
          if (pathsEqual(get().workspacePath, path)) {
            get().showToast(
              "info",
              `同步 AI 会话列表失败，请稍后重试：${String(err)}`
            );
          }
        },
      });
    }
  },

  refreshFileTree: async () => {
    const ws = get().workspacePath;
    if (!ws || !isTauriRuntime()) return;
    await workspaceScanCoordinator.refresh(ws);
  },

  setWorkspaceWatchDegraded: (degraded) => {
    if (degraded) {
      cancelAutoSaveTimer();
    }
    set((state) => {
      const affectsActiveFile =
        Boolean(degraded) &&
        state.activeFilePath !== null &&
        isWorkspaceTrackedPath(state.activeFilePath, degraded!.workspacePath);
      return {
        workspaceWatchDegraded: degraded,
        ...(affectsActiveFile ? { activeFileSyncUncertain: true } : {}),
      };
    });
  },

  retryWorkspaceWatch: () => {
    set((state) => ({
      workspaceWatchNonce: state.workspaceWatchNonce + 1,
    }));
  },

  createDemoWorkspace: async () => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中生成本地示例工作区");
      return;
    }
    const dir = await pickWorkspaceFolder();
    if (!dir) return;
    try {
      const target =
        getBaseName(dir) === "OneDoc_Demo"
          ? dir
          : joinFsPath(dir, "OneDoc_Demo");
      await createSampleWorkspace(target);
      await get().loadWorkspace(target);
      const firstNode = get().fileTree.find((n) => n.kind === "od");
      if (firstNode) {
        await get().openFileNode(firstNode);
      }
      get().showToast("success", "已创建示例工作区并生成示例 .od 与 .docx 文档");
    } catch (e) {
      get().showToast("error", `创建示例工作区失败: ${String(e)}`);
    }
  },

  requestOpenFileNode: async (node) => {
    if (node.isDir || !isTauriRuntime()) return;
    if (pathsEqual(node.path, get().activeFilePath)) return;
    if (get().isDirty || Boolean(get().odCorruptError)) {
      cancelAutoSaveTimer();
      openSwitchSeq += 1;
      set({ pendingSwitchNode: node });
      return;
    }
    const src = get();
    await get().openFileNode(node, {
      requireCleanSource: true,
      expectedSource: {
        docId: src.document.id,
        path: src.activeFilePath,
        editRevision: src.editRevision,
      },
    });
  },

  confirmSwitchFile: async (action) => {
    const target = get().pendingSwitchNode;
    if (action === "cancel" || !target) {
      openSwitchSeq += 1;
      set({ pendingSwitchNode: null });
      return;
    }
    if (action === "save") {
      const switchSeq = ++openSwitchSeq;
      const before = get();
      const expectedDocId = before.document.id;
      const expectedRevision = before.editRevision;
      const needsInteractive =
        !before.activeFilePath ||
        (before.activeFileKind === "od" && Boolean(before.odCorruptError));
      const saved = await get().saveActiveFile({
        silent: !needsInteractive,
        intent: "manual",
      });
      const after = get();
      const hasPendingSave = fileSaveCoordinator.hasPendingOrRunning(
        after.activeFilePath
      );
      const committedLatest =
        after.activeFilePath !== null &&
        lastCommittedSave !== null &&
        lastCommittedSave.docId === expectedDocId &&
        pathsEqual(lastCommittedSave.path, after.activeFilePath) &&
        lastCommittedSave.revision === after.editRevision &&
        lastCommittedSave.revision >= expectedRevision;

      if (
        switchSeq !== openSwitchSeq ||
        !saved ||
        after.isDirty ||
        Boolean(after.odCorruptError) ||
        after.document.id !== expectedDocId ||
        hasPendingSave ||
        !committedLatest
      ) {
        if (pathsEqual(after.pendingSwitchNode?.path, target.path)) {
          set({ pendingSwitchNode: null });
        }
        return;
      }
      set({ pendingSwitchNode: null });
      await get().openFileNode(target, {
        requireCleanSource: true,
        expectedSource: {
          docId: after.document.id,
          path: after.activeFilePath,
          editRevision: after.editRevision,
        },
      });
      return;
    }

    const src = get();
    set({ pendingSwitchNode: null });
    await get().openFileNode(target, {
      requireCleanSource: false,
      expectedSource: {
        docId: src.document.id,
        path: src.activeFilePath,
        editRevision: src.editRevision,
      },
    });
  },

  openFileNode: async (node, opts) => {
    if (node.isDir || !isTauriRuntime()) return;
    const mySeq = ++openSwitchSeq;
    const startState = get();
    const expectedSource = opts?.expectedSource ?? {
      docId: startState.document.id,
      path: startState.activeFilePath,
      editRevision: startState.editRevision,
    };
    const requireCleanSource = Boolean(opts?.requireCleanSource);

    const verifyReadyToCommit = (): boolean => {
      if (mySeq !== openSwitchSeq) {
        return false;
      }
      const latest = get();
      const sameDoc = latest.document.id === expectedSource.docId;
      const samePath =
        expectedSource.path === null
          ? latest.activeFilePath === null
          : pathsEqual(latest.activeFilePath, expectedSource.path);
      const sameRev = latest.editRevision === expectedSource.editRevision;
      const cleanSatisfied =
        !requireCleanSource ||
        (!latest.isDirty &&
          !latest.odCorruptError &&
          !fileSaveCoordinator.hasPendingOrRunning(latest.activeFilePath));
      if (!sameDoc || !samePath || !sameRev || !cleanSatisfied) {
        get().showToast(
          "info",
          "当前文档在切换期间产生了新的未保存编辑，已中止切换以保留修改"
        );
        return false;
      }
      cancelAutoSaveTimer();
      cancelOdRecoveryTimer();
      lastCommittedSave = null;
      return true;
    };

    try {
      // Pure-source OneDoc .od container
      if (node.kind === "od" || node.path.toLowerCase().endsWith(".od")) {
        const payload = await readOdFile(node.path);
        const templateSnapshot = normalizeProfileSchema(payload.templateSnapshot);
        const docOverrides = filterDocumentOverrides(payload.docOverrides ?? {});
        const effectiveStyle = computeCachedEffectiveStyle(
          templateSnapshot,
          docOverrides
        );

        let loadedDoc = payload.document;
        let loadedXml = payload.docXml;
        const corruptError: string | null = payload.error ?? null;
        let legacyNumMismatches = 0;

        if (!corruptError) {
          const existingIds = new Set(payload.document.blocks.map((b) => b.id));
          const parsed = odXmlToBlocks(payload.docXml, {
            numbering: effectiveStyle.numbering,
            profile: effectiveStyle,
            existingIds,
          });
          if (!parsed.error) {
            const norm = normalizeBlocksAgainstProfile(
              parsed.blocks,
              effectiveStyle,
              { migrateLegacyNum: true }
            );
            const reconciled = reconcileBlockIds(
              payload.document.blocks,
              norm.blocks
            );
            legacyNumMismatches = norm.legacyNumMismatches;
            loadedDoc = {
              ...payload.document,
              blocks: reconciled,
            };
            loadedXml = serializeBlocksWithLineMap(reconciled, {
              profile: effectiveStyle,
            }).xml;
          } else {
            const norm = normalizeBlocksAgainstProfile(
              payload.document.blocks,
              effectiveStyle,
              { migrateLegacyNum: true }
            );
            legacyNumMismatches = norm.legacyNumMismatches;
            loadedDoc = {
              ...payload.document,
              blocks: norm.blocks,
            };
            loadedXml = serializeBlocksWithLineMap(norm.blocks, {
              profile: effectiveStyle,
            }).xml;
          }
        }

        if (!verifyReadyToCommit()) {
          return;
        }

        // Check whether a newer unsaved source-mode recovery draft exists for this .od file
        const existingDraft = readOdRecoveryDraft(
          payload.path,
          payload.manifest.docId
        );
        let pendingDraft: OdRecoveryDraft | null = null;
        if (existingDraft) {
          const diskTs = Date.parse(payload.manifest.updatedAt || "");
          const draftTs = Date.parse(existingDraft.savedAt || "");
          const isNewer =
            existingDraft.xml !== payload.docXml &&
            (Number.isNaN(diskTs) || (!Number.isNaN(draftTs) && draftTs > diskTs));
          if (isNewer) {
            pendingDraft = existingDraft;
          } else {
            clearOdRecoveryDraft(payload.path, payload.manifest.docId);
          }
        }

        const banner = computeTemplateUpgradeBanner(
          templateSnapshot,
          docOverrides,
          get().getAllStyles()
        );

        set((state) => ({
          activeFilePath: payload.path,
          activeFileName: node.name,
          activeFileKind: "od",
          activeFileDeletedOnDisk: false,
          activeFileSyncUncertain: false,
          document: loadedDoc,
          rawText: astToMarkdown(loadedDoc),
          activeStyleId: templateSnapshot.id,
          templateSnapshot,
          docOverrides,
          odManifest: payload.manifest,
          odDocXml: loadedXml,
          odAssets: payload.assets ?? {},
          odCorruptError: corruptError,
          pendingOdRecoveryDraft: pendingDraft,
          templateUpgradeBanner: banner,
          lastRenumberRefHits: [],
          viewMode: corruptError ? "source" : state.viewMode,
          pendingDiff: null,
          pendingSwitchNode: null,
          selectedBlockIds: [],
          undoStack: [],
          redoStack: [],
          lintReport: null,
          docContentVersion: state.docContentVersion + 1,
          styleVersion: state.styleVersion + 1,
          editRevision: state.editRevision + 1,
          isDirty: false,
        }));
        storeEvents.emit("document:switched", { docKey: payload.path });

        if (pendingDraft) {
          get().showToast(
            "info",
            corruptError
              ? "检测到上次未修复完成的 doc.xml 源码恢复草稿（比磁盘文件更新），可选择恢复草稿继续修复"
              : "检测到更新的 doc.xml 本地恢复草稿，可选择恢复草稿或丢弃"
          );
        } else if (corruptError) {
          get().showToast(
            "error",
            `doc.xml 存在语法错误，已自动切换至源码模式供修复：${corruptError}`
          );
        } else if (legacyNumMismatches > 0) {
          get().showToast(
            "info",
            `已打开 ${node.name}，并按当前自动编号规则统一 ${legacyNumMismatches} 处旧版标题编号`
          );
        } else if (payload.warnings.length > 0) {
          get().showToast(
            "info",
            `打开 ${node.name} 存在 ${payload.warnings.length} 条提示：${payload.warnings[0]}`
          );
        }
        return;
      }

      const res = await readWorkspaceFile(node.path);
      if (res.kind === "docx") {
        if (!verifyReadyToCommit()) {
          return;
        }
        set((state) => ({
          activeFilePath: res.path,
          activeFileName: res.name,
          activeFileKind: "docx",
          activeFileDeletedOnDisk: false,
          activeFileSyncUncertain: false,
          document: createEmptyExternalDoc("docx", res.name, state.activeStyleId),
          rawText: "",
          docOverrides: {},
          odManifest: null,
          odDocXml: "",
          odAssets: {},
          odCorruptError: null,
          pendingOdRecoveryDraft: null,
          templateUpgradeBanner: null,
          lastRenumberRefHits: [],
          pendingDiff: null,
          pendingSwitchNode: null,
          selectedBlockIds: [],
          undoStack: [],
          redoStack: [],
          lintReport: null,
          docContentVersion: state.docContentVersion + 1,
          editRevision: state.editRevision + 1,
          isDirty: false,
        }));
        storeEvents.emit("document:switched", { docKey: res.path });
        return;
      }

      if (res.kind === "pdf") {
        if (!verifyReadyToCommit()) {
          return;
        }
        set((state) => ({
          activeFilePath: res.path,
          activeFileName: res.name,
          activeFileKind: "pdf",
          activeFileDeletedOnDisk: false,
          activeFileSyncUncertain: false,
          document: createEmptyExternalDoc("pdf", res.name, state.activeStyleId),
          rawText: res.content,
          docOverrides: {},
          odManifest: null,
          odDocXml: "",
          odAssets: {},
          odCorruptError: null,
          pendingOdRecoveryDraft: null,
          templateUpgradeBanner: null,
          lastRenumberRefHits: [],
          pendingDiff: null,
          pendingSwitchNode: null,
          selectedBlockIds: [],
          undoStack: [],
          redoStack: [],
          lintReport: null,
          docContentVersion: state.docContentVersion + 1,
          editRevision: state.editRevision + 1,
          isDirty: false,
        }));
        storeEvents.emit("document:switched", { docKey: res.path });
        return;
      }

      if (res.kind === "txt") {
        const isJson = res.name.toLowerCase().endsWith(".json");
        const activeStyle = get().getActiveStyle();
        let doc: DocDocument;
        let nextOdXml = "";
        if (isJson) {
          doc = createEmptyExternalDoc("json", res.name, get().activeStyleId);
        } else {
          const lines = res.content.replace(/\r\n/g, "\n").split("\n");
          const rawBlocks: DocBlock[] = lines
            .filter((l) => l.trim().length > 0)
            .map((l, idx) => ({
              type: "paragraph",
              id: `txt-${idx}`,
              runs: [{ text: l }],
              indent: false,
            }));
          const norm = normalizeBlocksAgainstProfile(rawBlocks, activeStyle, {
            migrateLegacyNum: true,
          });
          doc = {
            id: createUniqueDocId("txt"),
            title: res.name.replace(/\.txt$/i, ""),
            styleProfileId: get().activeStyleId,
            updatedAt: new Date().toISOString(),
            blocks: norm.blocks,
          };
          nextOdXml = serializeBlocksWithLineMap(doc.blocks, {
            profile: activeStyle,
          }).xml;
        }
        if (!verifyReadyToCommit()) {
          return;
        }
        set((state) => ({
          activeFilePath: res.path,
          activeFileName: res.name,
          activeFileKind: "txt",
          activeFileDeletedOnDisk: false,
          activeFileSyncUncertain: false,
          document: doc,
          rawText: res.content,
          viewMode: "source",
          odManifest: null,
          odDocXml: nextOdXml,
          odAssets: {},
          odCorruptError: null,
          pendingOdRecoveryDraft: null,
          templateUpgradeBanner: null,
          lastRenumberRefHits: [],
          pendingDiff: null,
          pendingSwitchNode: null,
          selectedBlockIds: [],
          undoStack: [],
          redoStack: [],
          lintReport: null,
          docContentVersion: state.docContentVersion + 1,
          editRevision: state.editRevision + 1,
          isDirty: false,
        }));
        storeEvents.emit("document:switched", { docKey: res.path });
        return;
      }

      // Markdown
      const activeStyle = get().getActiveStyle();
      const parsedMd = markdownToAst(
        res.content,
        res.name.replace(/\.(md|markdown)$/i, ""),
        get().activeStyleId
      );
      const normMd = normalizeBlocksAgainstProfile(parsedMd.blocks, activeStyle, {
        migrateLegacyNum: true,
      });
      const doc: DocDocument = { ...parsedMd, blocks: normMd.blocks };
      if (!verifyReadyToCommit()) {
        return;
      }
      set((state) => ({
        activeFilePath: res.path,
        activeFileName: res.name,
        activeFileKind: "md",
        activeFileDeletedOnDisk: false,
        activeFileSyncUncertain: false,
        document: doc,
        rawText: res.content,
        odManifest: null,
        odDocXml: serializeBlocksWithLineMap(doc.blocks, {
          profile: activeStyle,
        }).xml,
        odAssets: {},
        odCorruptError: null,
        pendingOdRecoveryDraft: null,
        templateUpgradeBanner: null,
        lastRenumberRefHits: [],
        pendingDiff: null,
        pendingSwitchNode: null,
        selectedBlockIds: [],
        undoStack: [],
        redoStack: [],
        lintReport: null,
        docContentVersion: state.docContentVersion + 1,
        editRevision: state.editRevision + 1,
        isDirty: false,
      }));
      storeEvents.emit("document:switched", { docKey: res.path });
    } catch (e) {
      if (mySeq === openSwitchSeq) {
        get().showToast("error", `读取文件失败: ${String(e)}`);
        void get().refreshFileTree();
      }
    }
  },

  createNewDocumentFile: async (rawName, kind = "od") => {
    const cleanBase = rawName.trim().replace(/[\\/:*?"<>|]/g, "_") || "新文档";
    const isExplicitJson =
      kind === "txt" && cleanBase.toLowerCase().endsWith(".json");
    const ext =
      kind === "od" ? ".od" : kind === "md" ? ".md" : ".txt";
    const fileName =
      isExplicitJson || cleanBase.toLowerCase().endsWith(ext)
        ? cleanBase
        : `${cleanBase}${ext}`;

    const before = get();
    const ws = before.workspacePath;
    const willWriteToDisk = Boolean(ws && isTauriRuntime());
    const source = {
      docId: before.document.id,
      path: before.activeFilePath,
      editRevision: before.editRevision,
    };
    const createSwitchSeq = willWriteToDisk ? ++openSwitchSeq : openSwitchSeq;

    const verifyReadyToActivateCreatedFile = (
      createdName: string,
      createdOnDisk: boolean
    ): boolean => {
      const latest = get();
      const sameSeq = createSwitchSeq === openSwitchSeq;
      const sameDoc = latest.document.id === source.docId;
      const samePath =
        source.path === null
          ? latest.activeFilePath === null
          : pathsEqual(latest.activeFilePath, source.path);
      const sameRev = latest.editRevision === source.editRevision;
      const cleanSatisfied =
        !latest.isDirty &&
        !latest.odCorruptError &&
        !fileSaveCoordinator.hasPendingOrRunning(latest.activeFilePath);
      if (!sameSeq || !sameDoc || !samePath || !sameRev || !cleanSatisfied) {
        const hasUnsavedOrPending =
          latest.isDirty ||
          Boolean(latest.odCorruptError) ||
          fileSaveCoordinator.hasPendingOrRunning(latest.activeFilePath);
        get().showToast(
          "info",
          createdOnDisk
            ? hasUnsavedOrPending
              ? `已创建文件 ${createdName}，但当前文档有未保存修改，暂未切换`
              : `已创建文件 ${createdName}，因当前文档状态已变更，暂未切换`
            : hasUnsavedOrPending
            ? "当前文档有未保存修改，请先保存或另存后再新建文档"
            : "当前文档状态已变更，暂未新建文档"
        );
        return false;
      }
      if (!createdOnDisk) {
        openSwitchSeq += 1;
      }
      cancelAutoSaveTimer();
      cancelOdRecoveryTimer();
      lastCommittedSave = null;
      return true;
    };

    const allStyles = before.getAllStyles();
    const baseStyle =
      allStyles.find((s) => s.id === before.activeStyleId) ??
      before.templateSnapshot ??
      BUILTIN_STYLE_PRESETS[0];
    const templateSnap = cloneStyleProfile(normalizeProfileSchema(baseStyle));
    const docTitle = cleanBase.replace(/\.(od|md|txt|json)$/i, "");

    const rawNewDoc: DocDocument = {
      id: createUniqueDocId("doc"),
      title: docTitle,
      styleProfileId: templateSnap.id,
      updatedAt: new Date().toISOString(),
      blocks: [
        {
          type: "title",
          id: "ttl1",
          text: docTitle,
        },
        {
          type: "heading",
          id: "s1",
          level: 1,
          text: "引言",
        },
        {
          type: "paragraph",
          id: "p1",
          runs: [
            {
              text: "在此开始撰写正文内容，或使用右侧 AI Agent 快速生成大纲与全文。",
            },
          ],
        },
      ],
    };
    const normNew = normalizeBlocksAgainstProfile(
      rawNewDoc.blocks,
      templateSnap,
      { migrateLegacyNum: true }
    );
    const newDoc: DocDocument = { ...rawNewDoc, blocks: normNew.blocks };
    const canonicalNewXml = serializeBlocksWithLineMap(newDoc.blocks, {
      profile: templateSnap,
    }).xml;

    if (kind === "od") {
      if (ws && isTauriRuntime()) {
        const fullPath = joinFsPath(ws, fileName);
        try {
          const saved = await fileSaveCoordinator.enqueue<OdSaveResult>({
            targetPath: fullPath,
            docId: newDoc.id,
            revision: 0,
            intent: "manual",
            forceWrite: true,
            coalescable: false,
            execute: () =>
              writeOdFile(fullPath, newDoc, templateSnap, {}, ws, null, null, {
                createNew: true,
              }),
          });
          await get().refreshFileTree();
          if (!verifyReadyToActivateCreatedFile(fileName, true)) {
            return;
          }
          const savedNorm = normalizeBlocksAgainstProfile(
            saved.document.blocks,
            templateSnap,
            { migrateLegacyNum: true }
          );
          const reconciled = reconcileBlockIds(
            newDoc.blocks,
            savedNorm.blocks
          );
          const finalSavedDoc: DocDocument = {
            ...saved.document,
            blocks: reconciled,
          };
          const finalSavedXml = serializeBlocksWithLineMap(reconciled, {
            profile: templateSnap,
          }).xml;
          set((state) => ({
            activeFilePath: saved.path,
            activeFileName: fileName,
            activeFileKind: "od",
            activeFileDeletedOnDisk: false,
            activeFileSyncUncertain: false,
            document: finalSavedDoc,
            rawText: astToMarkdown(finalSavedDoc),
            activeStyleId: templateSnap.id,
            templateSnapshot: templateSnap,
            docOverrides: {},
            odManifest: saved.manifest,
            odDocXml: finalSavedXml,
            odAssets: saved.assets,
            odCorruptError: null,
            pendingOdRecoveryDraft: null,
            templateUpgradeBanner: null,
            lastRenumberRefHits: [],
            pendingDiff: null,
            pendingSwitchNode: null,
            selectedBlockIds: [],
            undoStack: [],
            redoStack: [],
            lintReport: null,
            docContentVersion: state.docContentVersion + 1,
            styleVersion: state.styleVersion + 1,
            editRevision: state.editRevision + 1,
            isDirty: false,
          }));
          storeEvents.emit("document:switched", { docKey: saved.path });
          get().showToast("success", `已创建文档 ${fileName}`);
        } catch (e) {
          get().showToast("error", `创建 .od 文档失败: ${String(e)}`);
        }
      } else {
        if (!verifyReadyToActivateCreatedFile(fileName, false)) {
          return;
        }
        set((state) => ({
          activeFilePath: null,
          activeFileName: fileName,
          activeFileKind: "od",
          activeFileDeletedOnDisk: false,
          activeFileSyncUncertain: false,
          document: newDoc,
          rawText: astToMarkdown(newDoc),
          activeStyleId: templateSnap.id,
          templateSnapshot: templateSnap,
          docOverrides: {},
          odManifest: null,
          odDocXml: canonicalNewXml,
          odAssets: {},
          odCorruptError: null,
          pendingOdRecoveryDraft: null,
          templateUpgradeBanner: null,
          lastRenumberRefHits: [],
          pendingDiff: null,
          pendingSwitchNode: null,
          selectedBlockIds: [],
          undoStack: [],
          redoStack: [],
          lintReport: null,
          docContentVersion: state.docContentVersion + 1,
          styleVersion: state.styleVersion + 1,
          editRevision: state.editRevision + 1,
          isDirty: false,
        }));
      }
      return;
    }

    const raw = isExplicitJson
      ? "{}\n"
      : kind === "md"
      ? astToMarkdown(newDoc)
      : `${newDoc.title}\n\n在此开始撰写纯文本内容。\n`;
    const fileDoc = isExplicitJson
      ? createEmptyExternalDoc("json", fileName, templateSnap.id)
      : newDoc;
    const fileOdXml = isExplicitJson ? "" : canonicalNewXml;

    if (ws && isTauriRuntime()) {
      const fullPath = joinFsPath(ws, fileName);
      try {
        await fileSaveCoordinator.enqueue<void>({
          targetPath: fullPath,
          docId: fileDoc.id,
          revision: 0,
          intent: "manual",
          forceWrite: true,
          coalescable: false,
          execute: () => writeTextFile(fullPath, raw, { createNew: true }),
        });
        await get().refreshFileTree();
        if (!verifyReadyToActivateCreatedFile(fileName, true)) {
          return;
        }
        set((state) => ({
          activeFilePath: fullPath,
          activeFileName: fileName,
          activeFileKind: kind,
          activeFileDeletedOnDisk: false,
          activeFileSyncUncertain: false,
          document: fileDoc,
          rawText: raw,
          viewMode: kind === "txt" ? "source" : state.viewMode,
          activeStyleId: templateSnap.id,
          templateSnapshot: templateSnap,
          docOverrides: {},
          odManifest: null,
          odDocXml: fileOdXml,
          odAssets: {},
          odCorruptError: null,
          pendingOdRecoveryDraft: null,
          templateUpgradeBanner: null,
          lastRenumberRefHits: [],
          pendingDiff: null,
          pendingSwitchNode: null,
          selectedBlockIds: [],
          undoStack: [],
          redoStack: [],
          lintReport: null,
          docContentVersion: state.docContentVersion + 1,
          styleVersion: state.styleVersion + 1,
          editRevision: state.editRevision + 1,
          isDirty: false,
        }));
        storeEvents.emit("document:switched", { docKey: fullPath });
        get().showToast("success", `已创建文件 ${fileName}`);
      } catch (e) {
        get().showToast("error", `创建文件失败: ${String(e)}`);
      }
    } else {
      if (!verifyReadyToActivateCreatedFile(fileName, false)) {
        return;
      }
      set((state) => ({
        activeFilePath: null,
        activeFileName: fileName,
        activeFileKind: kind,
        activeFileDeletedOnDisk: false,
        activeFileSyncUncertain: false,
        document: fileDoc,
        rawText: raw,
        viewMode: kind === "txt" ? "source" : state.viewMode,
        activeStyleId: templateSnap.id,
        templateSnapshot: templateSnap,
        docOverrides: {},
        odManifest: null,
        odDocXml: fileOdXml,
        odAssets: {},
        odCorruptError: null,
        pendingOdRecoveryDraft: null,
        templateUpgradeBanner: null,
        lastRenumberRefHits: [],
        pendingDiff: null,
        pendingSwitchNode: null,
        selectedBlockIds: [],
        undoStack: [],
        redoStack: [],
        lintReport: null,
        docContentVersion: state.docContentVersion + 1,
        styleVersion: state.styleVersion + 1,
        editRevision: state.editRevision + 1,
        isDirty: false,
      }));
    }
  },

  writeManagedOdFile: async ({
    targetPath,
    doc,
    templateSnapshot,
    docOverrides,
    workspaceRoot,
    createNew,
  }) => {
    return fileSaveCoordinator.enqueue<OdSaveResult>({
      targetPath,
      docId: doc.id,
      revision: 0,
      intent: "manual",
      forceWrite: true,
      coalescable: false,
      execute: () =>
        writeOdFile(
          targetPath,
          doc,
          templateSnapshot,
          docOverrides ?? {},
          workspaceRoot ?? null,
          null,
          null,
          createNew ? { createNew: true } : undefined
        ),
    });
  },

  importDocxAsActiveDocument: async (docxPath) => {
    await get().convertDocxToOd(docxPath, get().getActiveStyle());
  },

  saveActiveFile: async (opts) => {
    cancelAutoSaveTimer();
    const silent = Boolean(opts?.silent);
    const intent: SaveWriteIntent = opts?.intent ?? "manual";
    const stateAtStart = get();
    const wasDeletedOnDisk = stateAtStart.activeFileDeletedOnDisk;
    const saveRevision = stateAtStart.editRevision;
    const {
      activeFilePath,
      activeFileKind,
      document,
      rawText,
      templateSnapshot,
      docOverrides,
      workspacePath,
      odCorruptError,
      odAssets,
    } = stateAtStart;

    if (activeFileKind === "od" && odCorruptError) {
      get().flushOdRecoveryDraft();
      if (!silent) {
        get().showToast(
          "info",
          "doc.xml 尚有语法错误，暂无法写入 .od；已将当前源码保存为本地恢复草稿，修复语法后即可正式保存"
        );
      }
      return false;
    }

    if (!isTauriRuntime()) {
      if (!silent) {
        await get().exportActiveDocx();
      }
      return false;
    }

    if (!activeFilePath) {
      if (silent || intent === "auto") return false;
      if (activeFileKind === "od") {
        const candidate = resolveExportOutputPath(
          undefined,
          workspacePath,
          `${document.title || "未命名文档"}.od`
        );
        const savePath = await pickSaveOdPath(candidate.path);
        if (!savePath) return false;

        // Re-check document identity & corrupt state after modal picker resolves
        const afterPick = get();
        if (
          afterPick.document.id !== document.id ||
          afterPick.activeFilePath !== null ||
          afterPick.activeFileKind !== "od"
        ) {
          return false;
        }
        if (afterPick.odCorruptError) {
          get().flushOdRecoveryDraft();
          get().showToast(
            "info",
            "doc.xml 尚有语法错误，暂无法写入 .od；已将当前源码保存为本地恢复草稿，修复语法后即可正式保存"
          );
          return false;
        }

        const initialDoc = afterPick.document;
        const initialRev = afterPick.editRevision;
        const initialTemplate = afterPick.templateSnapshot;
        const initialOverrides = afterPick.docOverrides;
        const initialWs = afterPick.workspacePath;
        const initialAssets = afterPick.odAssets;

        const res = await fileSaveCoordinator.enqueue<{
          ok: boolean;
          fileName?: string;
        }>({
          targetPath: savePath,
          docId: initialDoc.id,
          revision: initialRev,
          intent: "manual",
          forceWrite: true,
          execute: async () => {
            const beforeWrite = get();
            const canUpgrade =
              beforeWrite.activeFilePath === null &&
              beforeWrite.activeFileKind === "od" &&
              beforeWrite.document.id === initialDoc.id &&
              !beforeWrite.odCorruptError &&
              beforeWrite.editRevision >= initialRev;

            const writeDoc = canUpgrade ? beforeWrite.document : initialDoc;
            const writeRev = canUpgrade ? beforeWrite.editRevision : initialRev;
            const writeTemplate = canUpgrade
              ? beforeWrite.templateSnapshot
              : initialTemplate;
            const writeOverrides = canUpgrade
              ? beforeWrite.docOverrides
              : initialOverrides;
            const writeWs = canUpgrade ? beforeWrite.workspacePath : initialWs;
            const writeAssets = canUpgrade ? beforeWrite.odAssets : initialAssets;

            try {
              const saved = await writeOdFile(
                savePath,
                writeDoc,
                writeTemplate,
                writeOverrides,
                writeWs,
                null,
                writeAssets
              );
              const fileName = getBaseName(saved.path);
              const latest = get();
              const commit = evaluateSaveCommit(
                {
                  targetPath: saved.path,
                  docId: writeDoc.id,
                  editRevision: writeRev,
                  isSaveAs: true,
                },
                {
                  activeFilePath: latest.activeFilePath,
                  activeFileKind: latest.activeFileKind,
                  docId: latest.document.id,
                  editRevision: latest.editRevision,
                  odCorruptError: latest.odCorruptError,
                }
              );

              if (commit.canClearRecoveryDraft) {
                cancelOdRecoveryTimer();
                clearOdRecoveryDraft(null, writeDoc.id);
                clearOdRecoveryDraft(saved.path, saved.document.id);
              }

              if (commit.canBindSaveAsPath) {
                if (commit.canClearDirtyAndDeleted) {
                  const activeStyle = latest.getActiveStyle();
                  const norm = normalizeBlocksAgainstProfile(
                    saved.document.blocks,
                    activeStyle,
                    { migrateLegacyNum: true }
                  );
                  const reconciled = reconcileBlockIds(
                    writeDoc.blocks,
                    norm.blocks
                  );
                  const nextDoc: DocDocument = {
                    ...saved.document,
                    blocks: reconciled,
                  };
                  const nextXml = serializeBlocksWithLineMap(reconciled, {
                    profile: activeStyle,
                  }).xml;

                  set((state) => ({
                    activeFilePath: saved.path,
                    activeFileName: fileName,
                    activeFileDeletedOnDisk: false,
                    activeFileSyncUncertain: false,
                    document: nextDoc,
                    odManifest: saved.manifest,
                    odDocXml: nextXml,
                    odAssets: saved.assets,
                    odCorruptError: null,
                    pendingOdRecoveryDraft: null,
                    docContentVersion: state.docContentVersion + 1,
                    isDirty: false,
                    lastSavedAt: new Date().toISOString(),
                  }));
                  lastCommittedSave = {
                    docId: writeDoc.id,
                    path: saved.path,
                    revision: writeRev,
                  };
                } else {
                  // Same document continued editing while Save As was in flight:
                  // bind path and EXPLICITLY mark isDirty: true (committed revision < latest editRevision),
                  // keeping corrupt state & recovery timer/drafts intact (retargeted to new path).
                  updateOdRecoveryTimerPath(writeDoc.id, saved.path);
                  set({
                    activeFilePath: saved.path,
                    activeFileName: fileName,
                    activeFileDeletedOnDisk: false,
                    activeFileSyncUncertain: false,
                    odManifest: saved.manifest,
                    odAssets: { ...latest.odAssets, ...saved.assets },
                    isDirty: true,
                    lastSavedAt: new Date().toISOString(),
                  });
                  scheduleAutoSaveIfNeeded(get);
                }
                storeEvents.emit("document:switched", { docKey: saved.path });
              }

              return { ok: true, fileName };
            } catch (e) {
              get().showToast("error", `保存 .od 失败: ${String(e)}`);
              return { ok: false };
            }
          },
        });

        if (!res.ok) return false;
        await get().refreshFileTree();
        get().showToast("success", `已保存 ${res.fileName ?? ""}`);
        return true;
      }
      const exported = await get().exportActiveDocx();
      return Boolean(exported);
    }

    if (activeFileKind === "docx" || activeFileKind === "pdf") {
      if (!silent) {
        get().showToast("info", "只读文件不支持覆盖保存，请使用导出或转换为 .od 功能");
      }
      return false;
    }

    if (
      intent === "auto" &&
      !canExecuteQueuedAutoSave(
        {
          ...stateAtStart,
          docId: document.id,
          isTauri: isTauriRuntime(),
        },
        {
          targetPath: activeFilePath,
          docId: document.id,
          kind: activeFileKind,
        }
      )
    ) {
      return false;
    }

    if (activeFileKind === "od") {
      const targetPath = activeFilePath;
      const initialDoc = document;
      const initialRev = saveRevision;
      const initialTemplate = templateSnapshot;
      const initialOverrides = docOverrides;
      const initialWs = workspacePath;
      const initialAssets = odAssets;
      const initialDeleted = wasDeletedOnDisk;

      const res = await fileSaveCoordinator.enqueue<{
        ok: boolean;
        warnings?: string[];
        shouldRefreshTree?: boolean;
      }>({
        targetPath,
        docId: initialDoc.id,
        revision: initialRev,
        intent,
        forceWrite: intent === "manual" && initialDeleted,
        beforeExecute:
          intent === "auto"
            ? () => {
                const now = get();
                const allowed = canExecuteQueuedAutoSave(
                  {
                    ...now,
                    docId: now.document.id,
                    isTauri: isTauriRuntime(),
                  },
                  {
                    targetPath,
                    docId: initialDoc.id,
                    kind: "od",
                  }
                );
                return allowed
                  ? { allow: true }
                  : { allow: false, result: { ok: false } };
              }
            : undefined,
        execute: async () => {
          const beforeWrite = get();
          const canUpgrade =
            beforeWrite.activeFilePath !== null &&
            pathsEqual(beforeWrite.activeFilePath, targetPath) &&
            beforeWrite.activeFileKind === "od" &&
            beforeWrite.document.id === initialDoc.id &&
            !beforeWrite.odCorruptError &&
            beforeWrite.editRevision >= initialRev;

          const writeDoc = canUpgrade ? beforeWrite.document : initialDoc;
          const writeRev = canUpgrade ? beforeWrite.editRevision : initialRev;
          const writeTemplate = canUpgrade
            ? beforeWrite.templateSnapshot
            : initialTemplate;
          const writeOverrides = canUpgrade
            ? beforeWrite.docOverrides
            : initialOverrides;
          const writeWs = canUpgrade ? beforeWrite.workspacePath : initialWs;
          const writeAssets = canUpgrade ? beforeWrite.odAssets : initialAssets;
          const writeWasDeleted =
            initialDeleted || (canUpgrade && beforeWrite.activeFileDeletedOnDisk);

          try {
            const saved = await writeOdFile(
              targetPath,
              writeDoc,
              writeTemplate,
              writeOverrides,
              writeWs,
              targetPath,
              writeAssets
            );

            const latest = get();
            const commit = evaluateSaveCommit(
              {
                targetPath,
                docId: writeDoc.id,
                editRevision: writeRev,
              },
              {
                activeFilePath: latest.activeFilePath,
                activeFileKind: latest.activeFileKind,
                docId: latest.document.id,
                editRevision: latest.editRevision,
                odCorruptError: latest.odCorruptError,
              }
            );
            const autoBlockedDuringWrite =
              intent === "auto" &&
              (latest.activeFileDeletedOnDisk ||
                latest.activeFileSyncUncertain);

            if (commit.canClearRecoveryDraft && !autoBlockedDuringWrite) {
              cancelOdRecoveryTimer();
              clearOdRecoveryDraft(targetPath, writeDoc.id);
            }

            if (commit.canClearDirtyAndDeleted && !autoBlockedDuringWrite) {
              const assetsUnchanged =
                (saved.assetsWritten === 0 && saved.assetsRemoved === 0) ||
                buildAssetsCacheKey(saved.assets) ===
                  buildAssetsCacheKey(latest.odAssets);
              if (saved.docXml === latest.odDocXml && assetsUnchanged) {
                set({
                  odManifest: saved.manifest,
                  odCorruptError: null,
                  pendingOdRecoveryDraft: null,
                  activeFileDeletedOnDisk: false,
                  activeFileSyncUncertain: false,
                  isDirty: false,
                  lastSavedAt: new Date().toISOString(),
                });
              } else {
                const latestStyle = latest.getActiveStyle();
                const norm = normalizeBlocksAgainstProfile(
                  saved.document.blocks,
                  latestStyle,
                  { migrateLegacyNum: true }
                );
                const reconciled = reconcileBlockIds(
                  latest.document.blocks,
                  norm.blocks
                );
                const nextXml =
                  saved.docXml === latest.odDocXml
                    ? latest.odDocXml
                    : serializeBlocksWithLineMap(reconciled, {
                        profile: latestStyle,
                      }).xml;
                const nextDoc =
                  saved.docXml === latest.odDocXml
                    ? latest.document
                    : { ...saved.document, blocks: reconciled };
                const contentChanged =
                  nextXml !== latest.odDocXml || !assetsUnchanged;
                set({
                  document: nextDoc,
                  odManifest: saved.manifest,
                  odDocXml: nextXml,
                  odAssets: saved.assets,
                  odCorruptError: null,
                  pendingOdRecoveryDraft: null,
                  activeFileDeletedOnDisk: false,
                  activeFileSyncUncertain: false,
                  isDirty: false,
                  lastSavedAt: new Date().toISOString(),
                  ...(contentChanged
                    ? { docContentVersion: latest.docContentVersion + 1 }
                    : {}),
                });
              }
              lastCommittedSave = {
                docId: writeDoc.id,
                path: targetPath,
                revision: writeRev,
              };
            } else if (commit.sameDocument && commit.sameActiveFile) {
              // User continued editing the same document while save was in flight
              // (or deletion/uncertainty tripped during an auto-save):
              // preserve isDirty: true, activeFileDeletedOnDisk, activeFileSyncUncertain,
              // pendingOdRecoveryDraft & active recovery timer/drafts!
              set({
                odManifest: saved.manifest,
                odAssets: { ...latest.odAssets, ...saved.assets },
                isDirty: true,
                lastSavedAt: new Date().toISOString(),
              });
              scheduleAutoSaveIfNeeded(get);
            }

            return {
              ok: true,
              warnings: saved.warnings,
              shouldRefreshTree:
                writeWasDeleted &&
                ((commit.canClearDirtyAndDeleted && !autoBlockedDuringWrite) ||
                  !commit.sameActiveFile),
            };
          } catch (e) {
            get().showToast("error", `保存 .od 失败: ${String(e)}`);
            return { ok: false };
          }
        },
      });

      if (!res.ok) return false;
      if (res.shouldRefreshTree) {
        await get().refreshFileTree();
      }
      if (!silent) {
        if (res.warnings && res.warnings.length > 0) {
          get().showToast(
            "info",
            `已保存 ${get().activeFileName}（提示：${res.warnings[0]}）`
          );
        } else {
          get().showToast("success", `已保存 ${get().activeFileName}`);
        }
      }
      return true;
    }

    const targetPath = activeFilePath;
    const initialDocId = document.id;
    const initialKind = activeFileKind;
    const initialRev = saveRevision;
    const initialRawText = rawText;
    const initialDeleted = wasDeletedOnDisk;

    const textRes = await fileSaveCoordinator.enqueue<{
      ok: boolean;
      shouldRefreshTree?: boolean;
    }>({
      targetPath,
      docId: initialDocId,
      revision: initialRev,
      intent,
      forceWrite: intent === "manual" && initialDeleted,
      beforeExecute:
        intent === "auto"
          ? () => {
              const now = get();
              const allowed = canExecuteQueuedAutoSave(
                {
                  ...now,
                  docId: now.document.id,
                  isTauri: isTauriRuntime(),
                },
                {
                  targetPath,
                  docId: initialDocId,
                  kind: initialKind,
                }
              );
              return allowed
                ? { allow: true }
                : { allow: false, result: { ok: false } };
            }
          : undefined,
      execute: async () => {
        const beforeWrite = get();
        const canUpgrade =
          beforeWrite.activeFilePath !== null &&
          pathsEqual(beforeWrite.activeFilePath, targetPath) &&
          beforeWrite.activeFileKind === initialKind &&
          beforeWrite.document.id === initialDocId &&
          beforeWrite.editRevision >= initialRev;

        const writeRawText = canUpgrade ? beforeWrite.rawText : initialRawText;
        const writeRev = canUpgrade ? beforeWrite.editRevision : initialRev;
        const writeWasDeleted =
          initialDeleted || (canUpgrade && beforeWrite.activeFileDeletedOnDisk);

        try {
          await writeTextFile(targetPath, writeRawText);
          const latest = get();
          const commit = evaluateSaveCommit(
            {
              targetPath,
              docId: initialDocId,
              editRevision: writeRev,
            },
            {
              activeFilePath: latest.activeFilePath,
              activeFileKind: latest.activeFileKind,
              docId: latest.document.id,
              editRevision: latest.editRevision,
              odCorruptError: latest.odCorruptError,
            }
          );
          const autoBlockedDuringWrite =
            intent === "auto" &&
            (latest.activeFileDeletedOnDisk || latest.activeFileSyncUncertain);

          if (commit.canClearDirtyAndDeleted && !autoBlockedDuringWrite) {
            set({
              isDirty: false,
              activeFileDeletedOnDisk: false,
              activeFileSyncUncertain: false,
              lastSavedAt: new Date().toISOString(),
            });
            lastCommittedSave = {
              docId: initialDocId,
              path: targetPath,
              revision: writeRev,
            };
          } else if (commit.sameDocument && commit.sameActiveFile) {
            set({
              isDirty: true,
              lastSavedAt: new Date().toISOString(),
            });
            scheduleAutoSaveIfNeeded(get);
          }
          return {
            ok: true,
            shouldRefreshTree:
              writeWasDeleted &&
              ((commit.canClearDirtyAndDeleted && !autoBlockedDuringWrite) ||
                !commit.sameActiveFile),
          };
        } catch (e) {
          get().showToast("error", `保存失败: ${String(e)}`);
          return { ok: false };
        }
      },
    });

    if (!textRes.ok) return false;
    if (textRes.shouldRefreshTree) {
      await get().refreshFileTree();
    }
    if (!silent) {
      get().showToast("success", `已保存 ${get().activeFileName}`);
    }
    return true;
  },

  exportActiveDocx: async (explicitPath) => {
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中执行原生 .docx 编译导出");
      return null;
    }
    const { document, workspacePath, activeFileKind, activeFilePath } = get();
    const style = get().getActiveStyle();

    const candidate = resolveExportOutputPath(
      explicitPath,
      workspacePath,
      `${document.title || "OneDoc导出"}.docx`
    );
    const outputPath = candidate.isExplicit
      ? candidate.path
      : await pickSaveDocxPath(candidate.path);

    if (!outputPath) return null;
    try {
      const odPath = activeFileKind === "od" ? activeFilePath : null;
      const written = await exportDocx(
        document,
        style,
        outputPath,
        workspacePath,
        odPath
      );
      await get().refreshFileTree();
      get().showToast("success", `已编译导出规范 Word 文档：${written}`);
      return written;
    } catch (e) {
      get().showToast("error", `导出 .docx 失败: ${String(e)}`);
      return null;
    }
  },

  exportActivePdf: async (explicitPath) => {
    if (!isTauriRuntime()) {
      get().triggerPrintFallback();
      const res: PdfExportResult = {
        ok: false,
        fallbackPrint: true,
        message: "当前处于浏览器预览模式，已触发系统打印导出 PDF",
      };
      get().showToast("info", res.message);
      return res;
    }
    const { document, workspacePath, activeFileKind, activeFilePath } = get();
    const style = get().getActiveStyle();

    const candidate = resolveExportOutputPath(
      explicitPath,
      workspacePath,
      `${document.title || "OneDoc导出"}.pdf`
    );
    const outputPath = candidate.isExplicit
      ? candidate.path
      : await pickSavePdfPath(candidate.path);

    if (!outputPath) return null;
    try {
      const odPath = activeFileKind === "od" ? activeFilePath : null;
      const res = await exportPdf(
        document,
        style,
        outputPath,
        workspacePath,
        null,
        odPath
      );
      if (res.ok) {
        await get().refreshFileTree();
        get().showToast("success", res.message || `已导出 PDF 文档：${res.outputPath}`);
      } else if (res.fallbackPrint) {
        get().triggerPrintFallback();
        if (typeof window !== "undefined" && typeof window.print === "function") {
          window.setTimeout(() => window.print(), 60);
        }
        get().showToast("info", res.message);
      } else {
        get().showToast("error", res.message || "导出 PDF 失败");
      }
      return res;
    } catch (e) {
      get().showToast("error", `导出 PDF 失败: ${String(e)}`);
      return {
        ok: false,
        message: String(e),
      };
    }
  },

  exportActiveRedlineDocx: async (explicitPath) => {
    const diff = get().pendingDiff;
    if (!diff) {
      get().showToast("info", "当前没有待审核的修订对比 (Diff)");
      return null;
    }
    if (!isTauriRuntime()) {
      get().showToast("info", "请在 Tauri 桌面端中导出带修订痕迹的 .docx 文档");
      return null;
    }
    const { document, workspacePath, activeFileKind, activeFilePath } = get();
    const style = get().getActiveStyle();

    const candidate = resolveExportOutputPath(
      explicitPath,
      workspacePath,
      `${document.title || "OneDoc导出"}_修订对比.docx`
    );
    const outputPath = candidate.isExplicit
      ? candidate.path
      : await pickSaveDocxPath(candidate.path);

    if (!outputPath) return null;
    try {
      const baseDoc: DocDocument = { ...document, blocks: diff.baseBlocks };
      const proposedDoc: DocDocument = { ...document, blocks: diff.proposedBlocks };
      const odPath = activeFileKind === "od" ? activeFilePath : null;
      const written = await exportDocxRedline(
        baseDoc,
        proposedDoc,
        style,
        outputPath,
        "OneDoc AI",
        odPath
      );
      await get().refreshFileTree();
      get().showToast("success", `已导出修订对比 Word 文档：${written}`);
      return written;
    } catch (e) {
      get().showToast("error", `导出修订对比 .docx 失败: ${String(e)}`);
      return null;
    }
  },

  attachContextFile: (file) => {
    const exists = get().attachedFiles.some((f) => f.path === file.path);
    if (!exists) {
      set({ attachedFiles: [...get().attachedFiles, file] });
    }
  },

  detachContextFile: (path) => {
    set({
      attachedFiles: get().attachedFiles.filter((f) => f.path !== path),
    });
  },

  addMessage: (msg) => set({ messages: [...get().messages, msg] }),

  updateMessage: (id, patch) =>
    set({
      messages: get().messages.map((m) => (m.id === id ? { ...m, ...patch } : m)),
    }),

  setMessages: (messages) => set({ messages }),

  clearMessages: () => set({ messages: [] }),

  setSessions: (sessions) => set({ sessions }),

  setActiveSessionId: (activeSessionId) => set({ activeSessionId }),

  setAgentRunning: (isAgentRunning, requestId = null) =>
    set({ isAgentRunning, activeRequestId: requestId }),

  setPiSidecarStatus: (piSidecarStatus) => set({ piSidecarStatus }),

  setQueuedSteerCount: (queuedSteerCount) => set({ queuedSteerCount }),

  setProviderCatalog: (providerCatalog, authFilePath) =>
    set({ providerCatalog, authFilePath }),

  setAuthFlow: (updater) =>
    set((state) => ({
      authFlow: typeof updater === "function" ? updater(state.authFlow) : updater,
    })),
  };
});
