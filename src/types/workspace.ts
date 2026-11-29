export type FileKind = "od" | "docx" | "md" | "txt" | "pdf" | "dir";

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

export interface WorkspaceWatchStatus {
  watchId: number;
  active: boolean;
  state: string;
  rootPath?: string;
  reason?: string;
}

export type ViewMode = "preview" | "docx_preview" | "split" | "source";
