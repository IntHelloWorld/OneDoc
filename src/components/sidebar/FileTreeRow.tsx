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
import type { DisplayFileTreeNode } from "../../lib/workspace";
import type { AttachedContextFile } from "../../types/agent";
import type { FileTreeNode } from "../../types/workspace";

export function KindBadge({
  kind,
  deleted,
}: {
  kind: string;
  active?: boolean;
  deleted?: boolean;
}) {
  const map: Record<string, { label: string; cls: string }> = {
    od: {
      label: ".od",
      cls: "bg-[#EFF6FF] text-[#2563EB]",
    },
    docx: {
      label: ".docx",
      cls: "bg-[#F1F5F9] text-[#334155]",
    },
    pdf: {
      label: ".pdf",
      cls: "bg-[#FFF1F2] text-[#E11D48]",
    },
    md: {
      label: ".md",
      cls: "bg-[#F8FAFC] text-[#475569]",
    },
    txt: {
      label: ".txt",
      cls: "bg-[#F8FAFC] text-[#475569]",
    },
  };
  const info = map[kind] ?? {
    label: ".file",
    cls: "bg-[#F8FAFC] text-[#64748B]",
  };
  const cls = deleted ? "bg-[#FDECEE] text-[#C2253A]" : info.cls;
  return (
    <span
      className={`font-mono text-[10px] font-medium px-1.5 py-[2px] rounded leading-none shrink-0 ${cls}`}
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
          className={`group w-full flex items-center gap-1.5 px-2 py-1.5 text-xs rounded-lg transition-colors duration-150 cursor-pointer ${
            isDeleted
              ? "text-[#C2253A] hover:bg-[#FDECEE]/75"
              : "text-[#0F172A] hover:bg-[#EEF1F5]/75"
          }`}
        >
          {expanded ? (
            <ChevronDown
              className={`w-3.5 h-3.5 shrink-0 ${
                isDeleted ? "text-[#C2253A]" : "text-[#64748B]"
              }`}
              strokeWidth={1.5}
            />
          ) : (
            <ChevronRight
              className={`w-3.5 h-3.5 shrink-0 ${
                isDeleted ? "text-[#C2253A]" : "text-[#64748B]"
              }`}
              strokeWidth={1.5}
            />
          )}
          {expanded ? (
            <FolderOpen
              className={`w-3.5 h-3.5 transition-colors shrink-0 ${
                isDeleted
                  ? "text-[#C2253A]"
                  : "text-[#64748B] group-hover:text-[#0F172A]"
              }`}
              strokeWidth={1.5}
            />
          ) : (
            <Folder
              className={`w-3.5 h-3.5 transition-colors shrink-0 ${
                isDeleted
                  ? "text-[#C2253A]"
                  : "text-[#64748B] group-hover:text-[#0F172A]"
              }`}
              strokeWidth={1.5}
            />
          )}
          <span
            className={`truncate font-medium ${
              isDeleted
                ? "line-through text-[#C2253A] decoration-[#C2253A]/80"
                : ""
            }`}
          >
            {node.name}
          </span>
        </button>

        {expanded && node.children && node.children.length > 0 && (
          <div className="ml-3.5 pl-2 border-l border-[rgba(15,23,42,0.06)] space-y-0.5 mt-0.5">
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
      className={`group flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-lg text-xs transition-colors duration-150 cursor-pointer ${
        isDeleted
          ? "bg-[#FDECEE] text-[#C2253A] font-medium hover:bg-[#FADADD]"
          : isActive
          ? "bg-[#EEF1F5] text-[#0F172A] font-semibold"
          : "text-[#475569] hover:bg-[#EEF1F5]/70 hover:text-[#0F172A]"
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
                ? "text-[#C2253A]"
                : isActive
                ? "text-[#0F172A]"
                : "text-[#64748B] group-hover:text-[#0F172A]"
            }`}
            strokeWidth={1.5}
          />
        ) : node.kind === "docx" ? (
          <FileType2
            className={`w-3.5 h-3.5 shrink-0 ${
              isDeleted
                ? "text-[#C2253A]"
                : isActive
                ? "text-[#0F172A]"
                : "text-[#64748B] group-hover:text-[#0F172A]"
            }`}
            strokeWidth={1.5}
          />
        ) : node.kind === "pdf" ? (
          <FileText
            className={`w-3.5 h-3.5 shrink-0 ${
              isDeleted
                ? "text-[#C2253A]"
                : isActive
                ? "text-[#0F172A]"
                : "text-[#64748B] group-hover:text-[#0F172A]"
            }`}
            strokeWidth={1.5}
          />
        ) : (
          <FileText
            className={`w-3.5 h-3.5 shrink-0 ${
              isDeleted
                ? "text-[#C2253A]"
                : isActive
                ? "text-[#0F172A]"
                : "text-[#64748B] group-hover:text-[#0F172A]"
            }`}
            strokeWidth={1.5}
          />
        )}
        <span
          className={`truncate ${
            isDeleted
              ? "line-through text-[#C2253A] decoration-[#C2253A]/80"
              : ""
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
            className={`px-1 py-0.5 rounded transition-all duration-150 cursor-pointer ${
              isAttached
                ? "opacity-100 bg-[#EFF6FF] text-[#2563EB] font-mono text-[10px] font-semibold"
                : "opacity-0 group-hover:opacity-100 p-1 text-[#64748B] hover:text-[#2563EB] hover:bg-white"
            }`}
          >
            {isAttached ? "@" : <Paperclip className="w-3 h-3" strokeWidth={1.5} />}
          </button>
        )}
        <KindBadge kind={node.kind} active={isActive} deleted={isDeleted} />
      </div>
    </div>
  );
}

export const FileTreeRow = memo(FileTreeRowImpl, areFileTreeRowPropsEqual);
