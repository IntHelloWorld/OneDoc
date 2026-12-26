import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { normalizeFsPath } from "../../../src/lib/pathUtils.ts";

const HELPERS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HELPERS_DIR, "..", "..", "..");
const TAURI_DIR_URL = `${pathToFileURL(
  path.join(REPO_ROOT, "src", "lib", "tauri")
).href}/`;

// ============================================================================
// In-Memory Browser Storage & Controllable Tauri Bridge Harness for Real Store
// ============================================================================

class MemoryStorage {
  constructor() {
    this.map = new Map();
  }
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null;
  }
  setItem(key, value) {
    this.map.set(String(key), String(value));
  }
  removeItem(key) {
    this.map.delete(String(key));
  }
  key(index) {
    return [...this.map.keys()][index] ?? null;
  }
}

export const memoryStorage = new MemoryStorage();
globalThis.localStorage = memoryStorage;
globalThis.window = { __TAURI_INTERNALS__: {} };

export const bridgeState = {
  isTauri: true,
  scanWorkspace: async () => [],
  readOdFile: async () => {
    throw new Error("readOdFile not configured");
  },
  multiBodySession: async () => {
    throw new Error("multiBodySession not configured");
  },
  readWorkspaceFile: async () => {
    throw new Error("readWorkspaceFile not configured");
  },
  writeOdFile: async () => {
    throw new Error("writeOdFile not configured");
  },
  writeTextFile: async () => {},
  pickSaveOdPath: async () => null,
  importDocxToAstWithMapping: async () => {
    throw new Error("importDocxToAstWithMapping not configured");
  },
  exportDocx: async (_doc, _style, outputPath) => outputPath,
  refreshAgentSessions: async () => {},
  switchDocumentSessionCalls: [],
  recoveryDrafts: new Map(),
};

export function recoveryPathKey(p) {
  return `path:${normalizeFsPath(p)}`;
}

export function recoveryDocKey(docId) {
  return `doc:${String(docId).trim()}`;
}

bridgeState.saveRecoveryDraft = async (draft) => {
  const stored = { ...draft };
  const key =
    stored.path && stored.path.trim()
      ? recoveryPathKey(stored.path)
      : recoveryDocKey(stored.docId);
  bridgeState.recoveryDrafts.set(key, stored);
  return stored;
};

bridgeState.loadRecoveryDraft = async (filePath, docId) => {
  if (filePath && String(filePath).trim()) {
    const found = bridgeState.recoveryDrafts.get(recoveryPathKey(filePath));
    if (found) return { ...found };
  }
  if (docId && String(docId).trim()) {
    const found = bridgeState.recoveryDrafts.get(recoveryDocKey(docId));
    if (found) return { ...found };
  }
  return null;
};

bridgeState.clearRecoveryDraft = async (filePath, docId) => {
  let removed = false;
  if (filePath && String(filePath).trim()) {
    removed =
      bridgeState.recoveryDrafts.delete(recoveryPathKey(filePath)) || removed;
  }
  if (docId && String(docId).trim()) {
    removed =
      bridgeState.recoveryDrafts.delete(recoveryDocKey(docId)) || removed;
  }
  return removed;
};

globalThis.__ONEDOC_TEST_BRIDGE__ = bridgeState;

if (!globalThis.__ONEDOC_WORKSPACE_SYNC_HOOKS__) {
  globalThis.__ONEDOC_WORKSPACE_SYNC_HOOKS__ = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        (specifier.startsWith("./") || specifier.startsWith("../")) &&
        context.parentURL?.startsWith("file:")
      ) {
        const parentDir = path.dirname(fileURLToPath(context.parentURL));
        const candidate = path.resolve(parentDir, specifier);
        if (!path.extname(candidate)) {
          for (const ext of [".ts", ".tsx", ".js", ".mjs"]) {
            const withExt = `${candidate}${ext}`;
            if (fs.existsSync(withExt)) {
              return {
                url: pathToFileURL(withExt).href,
                shortCircuit: true,
              };
            }
          }
          for (const idx of ["index.ts", "index.tsx", "index.js", "index.mjs"]) {
            const dirIdx = path.join(candidate, idx);
            if (fs.existsSync(dirIdx)) {
              return {
                url: pathToFileURL(dirIdx).href,
                shortCircuit: true,
              };
            }
          }
        }
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url.startsWith(TAURI_DIR_URL)) {
        return {
          format: "module",
          shortCircuit: true,
          source: `
            const b = () => globalThis.__ONEDOC_TEST_BRIDGE__;
            export const isTauriRuntime = () => Boolean(b().isTauri);
            export const scanWorkspace = (...args) => b().scanWorkspace(...args);
            export const readOdFile = (...args) => b().readOdFile(...args);
            export const multiBodySession = (...args) => b().multiBodySession(...args);
            export const multiBodyOutput = async () => { throw new Error("Unexpected multi-body output"); };
            export const readWorkspaceFile = (...args) => b().readWorkspaceFile(...args);
            export const writeOdFile = (...args) => b().writeOdFile(...args);
            export const writeTextFile = (...args) => b().writeTextFile(...args);
            export const pickSaveOdPath = (...args) => b().pickSaveOdPath(...args);
            export const analyzeDocxStyles = async () => { throw new Error("unused"); };
            export const applyRoleMappingToProfile = async () => { throw new Error("unused"); };
            export const checkInstalledFonts = async () => [];
            export const compileOdPreviewBase64 = async () => "";
            export const createSampleWorkspace = async () => "";
            export const listDotxTemplates = async () => [];
            export const importDotxTemplate = async () => { throw new Error("unused"); };
            export const deleteDotxTemplate = async () => false;
            export const installEmbeddedDotxFromOd = async () => { throw new Error("unused"); };
            export const updateDotxHeadingNumberingMode = async () => { throw new Error("unused"); };
            export const exportDotxEditCopy = async () => { throw new Error("unused"); };
            export const reloadDotxEditCopy = async () => { throw new Error("unused"); };
            export const commitDotxUpgrade = async () => { throw new Error("unused"); };
            export const cancelDotxEditCopy = async () => false;
            export const updateDotxTemplatePayload = async () => { throw new Error("unused"); };
            export const saveDocumentAsDotxTemplate = async () => { throw new Error("unused"); };
            export const auditDotxTemplateLeak = async () => { throw new Error("unused"); };
            export const saveStudioTemplate = async () => { throw new Error("unused"); };
            export const exportOdtplTemplate = async () => "";
            export const exportDocx = (...args) => b().exportDocx(...args);
            export const exportDocxRedline = async () => "";
            export const exportPdf = async () => ({ ok: false, message: "unused" });
            export const extractDocxStyleProfile = async () => { throw new Error("unused"); };
            export const extractDocxText = async () => { throw new Error("Unexpected DOCX extraction"); };
            export const extractOdText = async () => { throw new Error("Unexpected OD extraction"); };
            export const extractPdfText = async () => { throw new Error("Unexpected PDF extraction"); };
            export const readTextFile = async () => { throw new Error("Unexpected file read"); };
            export const searchWorkspace = async () => { throw new Error("Unexpected workspace search"); };
            export const importDocxToAstWithMapping = (...args) => b().importDocxToAstWithMapping(...args);
            export const pickDocxFile = async () => null;
            export const pickImportDotxFile = async () => null;
            export const pickSaveDocxPath = async () => null;
            export const pickSaveOdtplPath = async () => null;
            export const pickSavePdfPath = async () => null;
            export const pickWorkspaceFolder = async () => null;
            export const saveRecoveryDraft = (...args) => b().saveRecoveryDraft(...args);
            export const loadRecoveryDraft = (...args) => b().loadRecoveryDraft(...args);
            export const clearRecoveryDraft = (...args) => b().clearRecoveryDraft(...args);
          `,
        };
      }
      return nextLoad(url, context);
    },
  });
}

export const { useAppStore } = await import(
  "../../../src/store/useAppStore.ts"
);
export const { storeEvents } = await import(
  "../../../src/store/services/storeEvents.ts"
);
if (!globalThis.__ONEDOC_WORKSPACE_SYNC_EVENTS__) {
  globalThis.__ONEDOC_WORKSPACE_SYNC_EVENTS__ = true;
  storeEvents.on("workspace:loaded", ({ onError }) => {
    void bridgeState.refreshAgentSessions().catch((err) => onError?.(err));
  });
  storeEvents.on("document:switched", ({ docKey }) => {
    bridgeState.switchDocumentSessionCalls.push(docKey);
  });
}
export const { BUILTIN_STYLE_PRESETS, cloneStyleProfile } = await import(
  "../../../src/presets/stylePresets.ts"
);
export const { serializeBlocksWithLineMap } = await import(
  "../../../src/lib/odxml/index.ts"
);

export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function makeFileNode(name, filePath, relativePath, kind = "md", size = 100) {
  return {
    name,
    path: filePath,
    relativePath,
    isDir: false,
    kind,
    size,
  };
}

export function makeDirNode(name, dirPath, relativePath, children = []) {
  return {
    name,
    path: dirPath,
    relativePath,
    isDir: true,
    kind: "dir",
    children,
  };
}

export function makeOdPayload(filePath, docId, paragraphText, assets = {}) {
  const style = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  const doc = {
    id: docId,
    title: "测试文档",
    styleProfileId: style.id,
    updatedAt: "2026-11-29T10:00:00Z",
    blocks: [
      {
        type: "paragraph",
        id: "p1",
        runs: [{ text: paragraphText }],
      },
    ],
  };
  const docXml = serializeBlocksWithLineMap(doc.blocks, { profile: style }).xml;
  return {
    path: filePath,
    manifest: {
      format: "onedoc-document",
      schemaVersion: 1,
      docId,
      title: doc.title,
      templateId: style.id,
      templateName: style.name,
      templateHash: "hash-test",
      updatedAt: doc.updatedAt,
    },
    document: doc,
    docXml,
    templateSnapshot: style,
    docOverrides: {},
    assets,
    warnings: [],
    error: null,
  };
}

export function makeOdSaveResult(filePath, doc, templateSnapshot, assets = {}) {
  const docXml = serializeBlocksWithLineMap(doc.blocks, {
    profile: templateSnapshot,
  }).xml;
  return {
    path: filePath,
    manifest: {
      format: "onedoc-document",
      schemaVersion: 1,
      docId: doc.id,
      title: doc.title,
      templateId: templateSnapshot.id,
      templateName: templateSnapshot.name,
      templateHash: "hash-saved",
      updatedAt: new Date().toISOString(),
    },
    docXml,
    document: structuredClone(doc),
    assets: { ...assets },
    assetsWritten: Object.keys(assets).length,
    assetsRemoved: 0,
    warnings: [],
  };
}

export function getParagraphText(doc) {
  const p = doc.blocks.find((b) => b.type === "paragraph");
  return p ? p.runs.map((r) => r.text).join("") : "";
}

export function resetStoreHarness() {
  memoryStorage.clear();
  bridgeState.isTauri = true;
  bridgeState.scanWorkspace = async () => [];
  bridgeState.readOdFile = async () => {
    throw new Error("readOdFile not configured");
  };
  bridgeState.multiBodySession = async () => {
    throw new Error("multiBodySession not configured");
  };
  bridgeState.readWorkspaceFile = async () => {
    throw new Error("readWorkspaceFile not configured");
  };
  bridgeState.writeOdFile = async () => {
    throw new Error("writeOdFile not configured");
  };
  bridgeState.writeTextFile = async () => {};
  bridgeState.pickSaveOdPath = async () => null;
  bridgeState.importDocxToAstWithMapping = async () => {
    throw new Error("importDocxToAstWithMapping not configured");
  };
  bridgeState.exportDocx = async (_doc, _style, outputPath) => outputPath;
  bridgeState.refreshAgentSessions = async () => {};
  bridgeState.switchDocumentSessionCalls = [];
  bridgeState.recoveryDrafts.clear();

  useAppStore.setState({
    workspacePath: null,
    fileTree: [],
    workspaceScanError: null,
    workspaceWatchDegraded: null,
    activeFilePath: null,
    activeFileName: "welcome.od",
    activeFileKind: "welcome",
    activeNativeTemplate: null,
    selectedBlockIds: [],
    activeFileDeletedOnDisk: false,
    activeFileSyncUncertain: false,
    odCorruptError: null,
    pendingOdRecoveryDraft: null,
    pendingSwitchNode: null,
    isDirty: false,
    autoSaveEnabled: true,
    toast: null,
  });
}
