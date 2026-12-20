const NON_PURE_LIB_EXACT = new Set([
  "src/lib/odPreviewController.ts",
  "src/lib/providerUtils.ts",
]);

// Match public entrypoints by full module path to keep viewer internals private.
const CANVAS_ENTRYPOINTS = new Set([
  "src/components/preview/PagedPreview.tsx",
  "src/components/docx/DocxPreviewPane.tsx",
  "src/components/docx/PdfPreviewPane.tsx",
  "src/components/docx/RenderEngineSelector.tsx",
  "src/components/docx/useDocxViewport.ts",
]);
const PDF_VIEWER_CONSUMERS = new Set(["canvas", "docx", "style-studio"]);

function componentFeature(file) {
  return /^src\/components\/([^/]+)\//.exec(file)?.[1];
}

function isForbiddenFeatureImport(from, target) {
  const sourceFeature = componentFeature(from);
  const targetFeature = componentFeature(target);
  if (!targetFeature || sourceFeature === targetFeature || targetFeature === "common") return false;
  if (targetFeature === "pdf") {
    return target !== "src/components/pdf/PdfJsSurface.tsx" || !PDF_VIEWER_CONSUMERS.has(sourceFeature);
  }
  if (!sourceFeature) return false;
  return sourceFeature !== "canvas" || !CANVAS_ENTRYPOINTS.has(target);
}

function isStoreFile(file) {
  return file.startsWith("src/store/");
}

function isAgentFile(file) {
  return file.startsWith("src/lib/agent/");
}

function isComponentFile(file) {
  return file.startsWith("src/components/") || file === "src/App.tsx";
}

function isCommonComponentFile(file) {
  return file.startsWith("src/components/common/");
}

function isTauriBridgeFile(file) {
  return file.startsWith("src/lib/tauri/");
}

function isTypesFile(file) {
  return file.startsWith("src/types/");
}

export function isPureLibFile(file) {
  return (
    file.startsWith("src/lib/") &&
    !NON_PURE_LIB_EXACT.has(file) &&
    !isAgentFile(file) &&
    !isTauriBridgeFile(file)
  );
}

/** Apply the same import rules to type-only and runtime dependencies. */
export function importViolation(from, target) {
  if (isStoreFile(from)) {
    if (isAgentFile(target)) return "store-no-agent";
    if (isComponentFile(target)) return "store-no-components";
  }
  if (isPureLibFile(from)) {
    if (isStoreFile(target)) return "pure-lib-no-store";
    if (isTauriBridgeFile(target)) return "pure-lib-no-tauri";
  }
  if (isCommonComponentFile(from)) {
    if (isStoreFile(target)) return "common-no-store";
    if (isComponentFile(target) && !isCommonComponentFile(target)) {
      return "common-no-feature-components";
    }
  }
  if (isTypesFile(from) && !isTypesFile(target)) return "types-no-upward";
  if (isForbiddenFeatureImport(from, target)) return "no-cross-feature";
  return null;
}
