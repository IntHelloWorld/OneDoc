import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { RenderEngineKind } from "../../types/document";
import type {
  FileTreeNode,
  WorkspaceFileContent,
  WorkspaceSearchHit,
  WorkspaceWatchStatus,
} from "../../types/workspace";

export type { WorkspaceWatchStatus };

export interface WorkspaceChangedPayload {
  rootPath: string;
  watchId: number;
}

export interface WorkspaceWatchErrorPayload {
  rootPath: string;
  watchId: number;
  kind: string;
  message: string;
}

export async function scanWorkspace(rootPath: string): Promise<FileTreeNode[]> {
  return invoke<FileTreeNode[]>("scan_workspace", { rootPath });
}

export async function watchWorkspace(rootPath: string): Promise<number> {
  return invoke<number>("watch_workspace", { rootPath });
}

export async function unwatchWorkspace(watchId: number): Promise<boolean> {
  return invoke<boolean>("unwatch_workspace", { watchId });
}

export async function getWorkspaceWatchStatus(
  watchId: number
): Promise<WorkspaceWatchStatus> {
  return invoke<WorkspaceWatchStatus>("get_workspace_watch_status", { watchId });
}

export async function subscribeWorkspaceChanged(
  handler: (payload: WorkspaceChangedPayload) => void
): Promise<UnlistenFn> {
  return listen<WorkspaceChangedPayload>("workspace-changed", (ev) => {
    handler(ev.payload);
  });
}

export async function subscribeWorkspaceWatchError(
  handler: (payload: WorkspaceWatchErrorPayload) => void
): Promise<UnlistenFn> {
  return listen<WorkspaceWatchErrorPayload>("workspace-watch-error", (ev) => {
    handler(ev.payload);
  });
}

export async function readWorkspaceFile(
  path: string
): Promise<WorkspaceFileContent> {
  return invoke<WorkspaceFileContent>("read_workspace_file", { path });
}

export async function readTextFile(path: string): Promise<string> {
  return invoke<string>("read_text_file", { path });
}

export async function writeTextFile(
  path: string,
  content: string,
  opts?: { createNew?: boolean }
): Promise<void> {
  return invoke<void>("write_text_file", {
    path,
    content,
    createNew: opts?.createNew ?? false,
  });
}

export async function readFileBase64(path: string): Promise<string> {
  return invoke<string>("read_file_base64", { path });
}

export async function deleteWorkspaceFile(
  workspaceRoot: string,
  filePath: string
): Promise<void> {
  return invoke<void>("delete_workspace_file", { workspaceRoot, filePath });
}

export async function searchWorkspace(
  rootPath: string,
  query: string,
  maxResults?: number,
  caseSensitive?: boolean
): Promise<WorkspaceSearchHit[]> {
  return invoke<WorkspaceSearchHit[]>("search_workspace", {
    rootPath,
    query,
    maxResults: maxResults ?? null,
    caseSensitive: caseSensitive ?? null,
  });
}

export async function createSampleWorkspace(
  targetDir: string
): Promise<string> {
  return invoke<string>("create_sample_workspace", { targetDir });
}

export async function openExternalUrl(url: string): Promise<void> {
  return invoke<void>("open_external_url", { url });
}

export async function openLocalFile(
  path: string,
  app?: RenderEngineKind
): Promise<void> {
  return invoke<void>("open_local_file", app ? { path, app } : { path });
}
