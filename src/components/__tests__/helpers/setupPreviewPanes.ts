import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import {
  createPdfJsViewerModuleMock,
  createTauriModuleMock,
  pdfViewerMocks,
  resetPdfViewerMocks,
} from "./pdfViewerMocks";
import { useAppStore } from "../../../store/useAppStore";

// Import this setup before the Store or preview components in each pane suite.
vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: pdfViewerMocks.convertFileSrc,
}));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
  default: "/assets/pdf.worker.min.mjs",
}));
vi.mock("pdfjs-dist/web/pdf_viewer.css", () => ({}));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: pdfViewerMocks.globalWorkerOptions,
  getDocument: pdfViewerMocks.getDocument,
}));
vi.mock("pdfjs-dist/web/pdf_viewer.mjs", () => createPdfJsViewerModuleMock());
vi.mock("docx-preview", () => ({
  renderAsync: pdfViewerMocks.approxMocks.renderAsync,
}));
vi.mock("../../../lib/paginator", () => ({
  waitForDocxResources: pdfViewerMocks.approxMocks.waitForDocxResources,
  paginateDocxContainer: pdfViewerMocks.approxMocks.paginateDocxContainer,
}));
vi.mock("../../../lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/tauri")>();
  return createTauriModuleMock(actual);
});
vi.mock("../../../lib/tauri/runtime", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../lib/tauri/runtime")>(),
  isTauriRuntime: pdfViewerMocks.tauriMocks.isTauriRuntime,
}));

const INITIAL_STORE_STATE = useAppStore.getState();

beforeEach(() => {
  resetPdfViewerMocks();
  useAppStore.setState(
    { ...INITIAL_STORE_STATE, renderEnginePreference: "auto" },
    true
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
