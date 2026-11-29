import type { FileKind, FileTreeNode } from "../../types/workspace.ts";
import {
  dirNamesEqualForPath,
  getRelativeSegmentsWithinRoot,
  joinFsPath,
  normalizeFsPath,
  pathsEqual,
} from "../pathUtils.ts";
import type { DisplayFileTreeNode } from "./types.ts";

export function collectFilePathsFromTree(
  nodes: FileTreeNode[],
  out: Set<string> = new Set()
): Set<string> {
  for (const node of nodes) {
    if (node.isDir) {
      if (node.children) {
        collectFilePathsFromTree(node.children, out);
      }
    } else {
      out.add(normalizeFsPath(node.path));
    }
  }
  return out;
}

export function areFileTreesEqual(
  a: FileTreeNode[],
  b: FileTreeNode[]
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const na = a[i];
    const nb = b[i];
    if (
      na.name !== nb.name ||
      na.path !== nb.path ||
      na.relativePath !== nb.relativePath ||
      na.isDir !== nb.isDir ||
      na.kind !== nb.kind ||
      (na.size ?? null) !== (nb.size ?? null)
    ) {
      return false;
    }
    if (!areFileTreesEqual(na.children ?? [], nb.children ?? [])) {
      return false;
    }
  }
  return true;
}

function treeContainsNormalizedPath(
  nodes: DisplayFileTreeNode[],
  targetNorm: string
): boolean {
  for (const node of nodes) {
    if (!node.isDir && normalizeFsPath(node.path) === targetNorm) {
      return true;
    }
    if (
      node.children &&
      treeContainsNormalizedPath(node.children, targetNorm)
    ) {
      return true;
    }
  }
  return false;
}

function insertSortedNodes(
  nodes: DisplayFileTreeNode[],
  inserted: DisplayFileTreeNode
): DisplayFileTreeNode[] {
  const next = [...nodes, inserted];
  next.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    const an = a.name.toLowerCase();
    const bn = b.name.toLowerCase();
    return an < bn ? -1 : an > bn ? 1 : 0;
  });
  return next;
}

function insertGhostDeletedNode(
  nodes: DisplayFileTreeNode[],
  relSegs: string[],
  parentPath: string,
  relPrefix: string,
  ghostFile: DisplayFileTreeNode
): DisplayFileTreeNode[] {
  if (relSegs.length === 0) return nodes;
  if (relSegs.length === 1) {
    const targetNorm = normalizeFsPath(ghostFile.path);
    if (
      nodes.some((n) => !n.isDir && normalizeFsPath(n.path) === targetNorm)
    ) {
      return nodes;
    }
    return insertSortedNodes(nodes, ghostFile);
  }

  const [dirName, ...rest] = relSegs;
  const dirPath = joinFsPath(parentPath, dirName);
  const nextRel = relPrefix ? `${relPrefix}/${dirName}` : dirName;

  // Platform-aware directory matching: case-insensitive on Windows, case-sensitive on POSIX
  const existingIdx = nodes.findIndex(
    (n) =>
      n.isDir &&
      (pathsEqual(n.path, dirPath) ||
        dirNamesEqualForPath(parentPath, n.name, dirName))
  );

  if (existingIdx !== -1) {
    const existingDir = nodes[existingIdx];
    const updatedChild = insertGhostDeletedNode(
      existingDir.children ?? [],
      rest,
      existingDir.path,
      existingDir.relativePath || nextRel,
      ghostFile
    );
    return nodes.map((n, idx) =>
      idx === existingIdx ? { ...n, children: updatedChild } : n
    );
  }

  const ghostDir: DisplayFileTreeNode = {
    name: dirName,
    path: dirPath,
    relativePath: nextRel,
    isDir: true,
    kind: "dir",
    deletedOnDisk: true,
    children: insertGhostDeletedNode(
      [],
      rest,
      dirPath,
      nextRel,
      ghostFile
    ),
  };
  return insertSortedNodes(nodes, ghostDir);
}

export function buildDisplayFileTree(
  fileTree: FileTreeNode[],
  workspacePath: string | null,
  activeFilePath: string | null,
  activeFileName: string,
  activeFileKind: FileKind | "welcome",
  activeFileDeletedOnDisk: boolean
): DisplayFileTreeNode[] {
  if (
    !activeFileDeletedOnDisk ||
    !workspacePath ||
    !activeFilePath ||
    activeFileKind === "welcome"
  ) {
    return fileTree;
  }

  const relSegs = getRelativeSegmentsWithinRoot(activeFilePath, workspacePath);
  if (!relSegs || relSegs.length === 0) {
    return fileTree;
  }

  const normFile = normalizeFsPath(activeFilePath);
  if (treeContainsNormalizedPath(fileTree, normFile)) {
    return fileTree;
  }

  const relPath = relSegs.join("/");
  const displayName = relSegs[relSegs.length - 1] || activeFileName;
  const ghostFile: DisplayFileTreeNode = {
    name: displayName,
    path: activeFilePath,
    relativePath: relPath,
    isDir: false,
    kind: activeFileKind,
    deletedOnDisk: true,
  };

  return insertGhostDeletedNode(
    fileTree,
    relSegs,
    workspacePath,
    "",
    ghostFile
  );
}
