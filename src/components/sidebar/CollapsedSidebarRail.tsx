import {
  FilePlus,
  FolderOpen,
  FolderTree,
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
    <aside className="w-[46px] shrink-0 bg-[#FAFAFB] border-r border-zinc-200/75 flex flex-col items-center py-2.5 gap-1.5 h-full select-none">
      <button
        type="button"
        onClick={onExpand}
        title="展开工作区侧边栏"
        className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-200/60 transition-colors cursor-pointer"
      >
        <PanelLeftOpen className="w-4 h-4" />
      </button>

      <div className="w-5 h-px bg-zinc-200/80 my-0.5" />

      <button
        type="button"
        onClick={() => onSelectTab("files")}
        title="工作区文件"
        className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
          sidebarTab === "files"
            ? "bg-white text-zinc-900 shadow-2xs ring-1 ring-zinc-200"
            : "text-zinc-500 hover:text-zinc-900 hover:bg-zinc-200/60"
        }`}
      >
        <FolderTree className="w-4 h-4" />
      </button>
      <button
        type="button"
        onClick={() => onSelectTab("outline")}
        title="文档大纲"
        className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
          sidebarTab === "outline"
            ? "bg-white text-indigo-600 shadow-2xs ring-1 ring-zinc-200"
            : "text-zinc-500 hover:text-zinc-900 hover:bg-zinc-200/60"
        }`}
      >
        <ListTree className="w-4 h-4" />
      </button>
      <button
        type="button"
        onClick={() => onSelectTab("lint")}
        title="合规定检"
        className={`relative p-1.5 rounded-lg transition-colors cursor-pointer ${
          sidebarTab === "lint"
            ? "bg-white text-indigo-600 shadow-2xs ring-1 ring-zinc-200"
            : "text-zinc-500 hover:text-zinc-900 hover:bg-zinc-200/60"
        }`}
      >
        <ShieldCheck className="w-4 h-4" />
        {lintIssueCount > 0 && (
          <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-amber-500" />
        )}
      </button>

      <div className="w-5 h-px bg-zinc-200/80 my-0.5" />

      <button
        type="button"
        onClick={onCreateNew}
        title="新建文档"
        className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-200/60 transition-colors cursor-pointer"
      >
        <FilePlus className="w-4 h-4" />
      </button>
      <button
        type="button"
        onClick={onOpenWorkspace}
        title="打开本地工作区"
        className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-200/60 transition-colors cursor-pointer"
      >
        <FolderOpen className="w-4 h-4" />
      </button>
      <button
        type="button"
        onClick={onAnalyzeDocxStyle}
        title="从 .docx 范文提取样式"
        className="p-1.5 rounded-lg text-zinc-500 hover:text-indigo-600 hover:bg-indigo-50/70 transition-colors cursor-pointer"
      >
        <Wand2 className="w-4 h-4" />
      </button>
      <button
        type="button"
        onClick={onRefresh}
        title="刷新文件列表"
        className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-200/60 transition-colors cursor-pointer"
      >
        <RefreshCw className="w-4 h-4" />
      </button>
    </aside>
  );
}
