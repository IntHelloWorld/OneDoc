import type { DocDocument } from "./document";

export type FileKind = "od" | "onedoc" | "docx" | "md" | "txt" | "pdf" | "dir";

export interface FileTreeNode {
  name: string;
  path: string;
  relativePath: string;
  isDir: boolean;
  kind: FileKind | string;
  size?: number;
  children?: FileTreeNode[];
}

export interface WorkspaceFileContent {
  path: string;
  name: string;
  kind: FileKind | string;
  content: string;
  document?: DocDocument;
}

export interface WorkspaceSearchHit {
  path: string;
  relativePath: string;
  name: string;
  kind: string;
  lineNumber: number;
  snippet: string;
  matchCount: number;
}

export type ViewMode = "preview" | "docx_preview" | "split" | "source";
