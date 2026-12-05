import {
  FilePlus,
  Folder,
  FolderOpen,
  ListTree,
  PanelLeftOpen,
  RefreshCw,
  ShieldCheck,
  Wand2,
} from "lucide-react";

export interface CollapsedSidebarRailProps {
  sidebarTab: "files" | "outline" | "lint";
  lintIssueCount: number;
  onExpand: () => void;
  onSelectTab: (tab: "files" | "outline" | "lint") => void;
  onCreateNew: () => void;
  onOpenWorkspace: () => void;
  onAnalyzeDocxStyle: () => void;
  onRefresh: () => void;
}

export function CollapsedSidebarRail({
  sidebarTab,
  lintIssueCount,
  onExpand,
  onSelectTab,
  onCreateNew,
  onOpenWorkspace,
  onAnalyzeDocxStyle,
  onRefresh,
}: CollapsedSidebarRailProps) {
  return (
    <aside className="w-[46px] shrink-0 bg-[var(--surface-shell)] border-r border-[var(--border-hairline)] flex flex-col items-center py-2.5 gap-1.5 h-full select-none">
      <button
        type="button"
        onClick={onExpand}
        title="展开工作区侧边栏"
        className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
      >
        <PanelLeftOpen className="w-4 h-4" strokeWidth={1.5} />
      </button>

      <div className="w-5 h-px bg-[var(--border-hairline)] my-0.5" />

      <button
        type="button"
        onClick={() => onSelectTab("files")}
        title="工作区文件"
        className={`p-1.5 rounded-lg transition-colors duration-150 cursor-pointer ${
          sidebarTab === "files"
            ? "bg-[#EEF1F5] text-[#0F172A]"
            : "text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5]"
        }`}
      >
        <Folder className="w-4 h-4" strokeWidth={1.5} />
      </button>
      <button
        type="button"
        onClick={() => onSelectTab("outline")}
        title="文档大纲"
        className={`p-1.5 rounded-lg transition-colors duration-150 cursor-pointer ${
          sidebarTab === "outline"
            ? "bg-[#EEF1F5] text-[#0F172A]"
            : "text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5]"
        }`}
      >
        <ListTree className="w-4 h-4" strokeWidth={1.5} />
      </button>
      <button
        type="button"
        onClick={() => onSelectTab("lint")}
        title="合规定检"
        className={`relative p-1.5 rounded-lg transition-colors duration-150 cursor-pointer ${
          sidebarTab === "lint"
            ? "bg-[#EEF1F5] text-[#0F172A]"
            : "text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5]"
        }`}
      >
        <ShieldCheck className="w-4 h-4" strokeWidth={1.5} />
        {lintIssueCount > 0 && (
          <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-[#D97706]" />
        )}
      </button>

      <div className="w-5 h-px bg-[var(--border-hairline)] my-0.5" />

      <button
        type="button"
        onClick={onCreateNew}
        title="新建文档"
        className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
      >
        <FilePlus className="w-4 h-4" strokeWidth={1.5} />
      </button>
      <button
        type="button"
        onClick={onOpenWorkspace}
        title="打开本地工作区"
        className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
      >
        <FolderOpen className="w-4 h-4" strokeWidth={1.5} />
      </button>
      <button
        type="button"
        onClick={onAnalyzeDocxStyle}
        title="从 .docx 范文提取样式"
        className="p-1.5 rounded-lg text-[#64748B] hover:text-[#2563EB] hover:bg-[#EFF6FF] transition-colors duration-150 cursor-pointer"
      >
        <Wand2 className="w-4 h-4" strokeWidth={1.5} />
      </button>
      <button
        type="button"
        onClick={onRefresh}
        title="刷新文件列表"
        className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors duration-150 cursor-pointer"
      >
        <RefreshCw className="w-4 h-4" strokeWidth={1.5} />
      </button>
    </aside>
  );
}
