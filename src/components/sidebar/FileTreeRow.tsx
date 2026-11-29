import { memo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileText,
  FileType2,
  Folder,
  FolderOpen,
  Paperclip,
} from "lucide-react";
import { normalizeFsPath, pathsEqual } from "../../lib/pathUtils";
import type { DisplayFileTreeNode } from "../../lib/workspaceSync";
import type { AttachedContextFile } from "../../types/agent";
import type { FileTreeNode } from "../../types/workspace";

export function KindBadge({
  kind,
  active,
  deleted,
}: {
  kind: string;
  active?: boolean;
  deleted?: boolean;
}) {
  const map: Record<string, { label: string; cls: string }> = {
    od: {
      label: "OD",
      cls: active
        ? "bg-indigo-600 text-white border-indigo-600 shadow-2xs"
        : "bg-indigo-50 text-indigo-700 border-indigo-200/80",
    },
    docx: {
      label: "DOCX",
      cls: "bg-zinc-100 text-zinc-600 border-zinc-200/75",
    },
    md: {
      label: "MD",
      cls: "bg-zinc-100 text-zinc-600 border-zinc-200/75",
    },
    txt: {
      label: "TXT",
      cls: "bg-zinc-100 text-zinc-500 border-zinc-200/70",
    },
    pdf: {
      label: "PDF",
      cls: active
        ? "bg-rose-100/90 text-rose-700 border-rose-200/80"
        : "bg-rose-50/80 text-rose-600/90 border-rose-200/60",
    },
  };
  const info = map[kind] ?? {
    label: "FILE",
    cls: "bg-zinc-100 text-zinc-500 border-zinc-200/70",
  };
  const cls = deleted
    ? "bg-rose-100/80 text-rose-600 border-rose-200/80"
    : info.cls;
  return (
    <span
      className={`text-[9px] font-medium tracking-wide px-1.5 py-[2px] rounded-md border leading-none shrink-0 ${cls}`}
    >
      {info.label}
    </span>
  );
}

export function nodeMatchesFilter(
  n: DisplayFileTreeNode,
  filter: string
): boolean {
  if (!filter.trim()) return true;
  const f = filter.trim().toLowerCase();
  if (n.name.toLowerCase().includes(f)) return true;
  return Boolean(n.children?.some((child) => nodeMatchesFilter(child, f)));
}

export interface FileTreeRowProps {
  node: DisplayFileTreeNode;
  depth: number;
  filter: string;
  activeFilePath: string | null;
  attachedPathSet: ReadonlySet<string>;
  onOpenFile: (node: FileTreeNode) => void;
  onAttachFile: (file: AttachedContextFile) => void;
  onDetachFile: (path: string) => void;
}

function areFileTreeRowPropsEqual(
  prev: FileTreeRowProps,
  next: FileTreeRowProps
): boolean {
  if (
    prev.node !== next.node ||
    prev.depth !== next.depth ||
    prev.filter !== next.filter ||
    prev.onOpenFile !== next.onOpenFile ||
    prev.onAttachFile !== next.onAttachFile ||
    prev.onDetachFile !== next.onDetachFile
  ) {
    return false;
  }

  if (!prev.node.isDir) {
    const prevActive =
      prev.activeFilePath !== null &&
      pathsEqual(prev.activeFilePath, prev.node.path);
    const nextActive =
      next.activeFilePath !== null &&
      pathsEqual(next.activeFilePath, next.node.path);
    if (prevActive !== nextActive) return false;

    const normPath = normalizeFsPath(prev.node.path);
    const prevAttached = prev.attachedPathSet.has(normPath);
    const nextAttached = next.attachedPathSet.has(normPath);
    return prevAttached === nextAttached;
  }

  return (
    prev.activeFilePath === next.activeFilePath &&
    prev.attachedPathSet === next.attachedPathSet
  );
}

function FileTreeRowImpl({
  node,
  depth,
  filter,
  activeFilePath,
  attachedPathSet,
  onOpenFile,
  onAttachFile,
  onDetachFile,
}: FileTreeRowProps) {
  const [expanded, setExpanded] = useState(true);

  if (!nodeMatchesFilter(node, filter)) return null;

  const isDeleted = Boolean(node.deletedOnDisk);

  if (node.isDir) {
    return (
      <div>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          title={
            isDeleted
              ? `${node.path}（目录已在磁盘上被外部删除或移动）`
              : node.path
          }
          className={`group w-full flex items-center gap-1.5 px-2 py-1.5 text-xs rounded-lg transition-colors cursor-pointer ${
            isDeleted
              ? "text-rose-600 hover:bg-rose-50/70"
              : "text-zinc-700 hover:bg-zinc-200/50 hover:text-zinc-900"
          }`}
        >
          {expanded ? (
            <ChevronDown
              className={`w-3.5 h-3.5 shrink-0 ${
                isDeleted ? "text-rose-400" : "text-zinc-400"
              }`}
            />
          ) : (
            <ChevronRight
              className={`w-3.5 h-3.5 shrink-0 ${
                isDeleted ? "text-rose-400" : "text-zinc-400"
              }`}
            />
          )}
          {expanded ? (
            <FolderOpen
              className={`w-3.5 h-3.5 transition-colors shrink-0 ${
                isDeleted
                  ? "text-rose-400"
                  : "text-zinc-400 group-hover:text-zinc-600"
              }`}
            />
          ) : (
            <Folder
              className={`w-3.5 h-3.5 transition-colors shrink-0 ${
                isDeleted
                  ? "text-rose-400"
                  : "text-zinc-400 group-hover:text-zinc-600"
              }`}
            />
          )}
          <span
            className={`truncate font-medium ${
              isDeleted ? "line-through text-rose-600 decoration-rose-500/80" : ""
            }`}
          >
            {node.name}
          </span>
        </button>

        {expanded && node.children && node.children.length > 0 && (
          <div className="ml-3.5 pl-2 border-l border-zinc-200/80 space-y-0.5 mt-0.5">
            {node.children.map((child) => (
              <FileTreeRow
                key={child.path}
                node={child}
                depth={depth + 1}
                filter={filter}
                activeFilePath={activeFilePath}
                attachedPathSet={attachedPathSet}
                onOpenFile={onOpenFile}
                onAttachFile={onAttachFile}
                onDetachFile={onDetachFile}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  const isActive =
    activeFilePath !== null && pathsEqual(activeFilePath, node.path);
  const isAttached = attachedPathSet.has(normalizeFsPath(node.path));

  return (
    <div
      className={`group flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-lg text-xs transition-colors cursor-pointer ${
        isDeleted
          ? "bg-rose-50/85 text-rose-600 font-medium hover:bg-rose-100/70"
          : isActive
          ? "bg-zinc-200/65 text-zinc-900 font-medium"
          : "text-zinc-600 hover:bg-zinc-200/45 hover:text-zinc-900"
      }`}
      onClick={() => onOpenFile(node)}
      title={
        isDeleted ? `${node.path}（已在磁盘上被外部删除或移动）` : node.path
      }
    >
      <div className="flex items-center gap-2 min-w-0">
        {node.kind === "od" ? (
          <FileCode2
            className={`w-3.5 h-3.5 shrink-0 ${
              isDeleted
                ? "text-rose-500"
                : isActive
                ? "text-indigo-600"
                : "text-indigo-500/85 group-hover:text-indigo-600"
            }`}
          />
        ) : node.kind === "docx" ? (
          <FileType2
            className={`w-3.5 h-3.5 shrink-0 ${
              isDeleted
                ? "text-rose-500"
                : isActive
                ? "text-zinc-800"
                : "text-zinc-400 group-hover:text-zinc-600"
            }`}
          />
        ) : node.kind === "pdf" ? (
          <FileText
            className={`w-3.5 h-3.5 shrink-0 ${
              isDeleted
                ? "text-rose-500"
                : isActive
                ? "text-rose-600"
                : "text-rose-400 group-hover:text-rose-600"
            }`}
          />
        ) : (
          <FileText
            className={`w-3.5 h-3.5 shrink-0 ${
              isDeleted
                ? "text-rose-500"
                : isActive
                ? "text-zinc-800"
                : "text-zinc-400 group-hover:text-zinc-600"
            }`}
          />
        )}
        <span
          className={`truncate ${
            isDeleted ? "line-through text-rose-600 decoration-rose-500/80" : ""
          }`}
        >
          {node.name}
        </span>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {!isDeleted && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (isAttached) {
                onDetachFile(node.path);
              } else {
                onAttachFile({
                  path: node.path,
                  name: node.name,
                  kind: node.kind,
                });
              }
            }}
            title={
              isAttached
                ? "已引用到 Agent 上下文（点击取消引用）"
                : "附加为 Agent 参考资料 (@引用)"
            }
            className={`p-1 rounded-md transition-all cursor-pointer ${
              isAttached
                ? "opacity-100 text-indigo-600 bg-indigo-50/90 border border-indigo-200/70"
                : "opacity-0 group-hover:opacity-100 text-zinc-400 hover:text-indigo-600 hover:bg-white"
            }`}
          >
            <Paperclip className="w-3 h-3" />
          </button>
        )}
        <KindBadge kind={node.kind} active={isActive} deleted={isDeleted} />
      </div>
    </div>
  );
}

export const FileTreeRow = memo(FileTreeRowImpl, areFileTreeRowPropsEqual);
