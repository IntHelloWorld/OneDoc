import { Loader2, RefreshCw } from "lucide-react";
import type { StudioPreviewVariant } from "./studioPreviewDoc";

export interface StudioPreviewChoice {
  variant: StudioPreviewVariant;
  refreshSequence: number;
  blocked: boolean;
  choose: (variant: StudioPreviewVariant) => void;
}

interface Props {
  choice?: StudioPreviewChoice;
  result: {
    displayedVariant: StudioPreviewVariant | null;
    refreshing: boolean;
    stale: boolean;
    error: string | null;
    refresh: () => void;
  };
  notice?: string | null;
  disabled?: boolean;
  side?: "B";
}

const labels = { compact: "新建效果", specimen: "排版样张" } as const;

export function StudioPreviewControls({ choice, result, notice, disabled, side }: Props) {
  const { displayedVariant, refreshing, stale, error } = result;
  const blocked = Boolean(disabled || choice?.blocked || notice);
  const previous = choice && displayedVariant && displayedVariant !== choice.variant;
  return (
    <div className="shrink-0 border-b border-slate-200 bg-white text-xs">
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5">
        <div className="flex items-center gap-2">
          {side && (
            <span aria-label="B 模板预览"
              className="flex h-4 w-4 items-center justify-center rounded bg-blue-600 font-mono text-[11px] font-semibold text-white">
              B
            </span>
          )}
          {choice ? (
            <div role="group" aria-label="预览内容" className="flex rounded-lg bg-slate-100 p-0.5">
              {(["compact", "specimen"] as const).map(mode => (
                <button type="button" key={mode} aria-pressed={choice.variant === mode}
                  data-testid={"studio-preview-" + mode}
                  disabled={blocked}
                  title={mode === "compact" ? "查看用此模板新建的文档" : "仅预览样例文字，不会保存到模板"}
                  onClick={() => choice.choose(mode)}
                  className="rounded-md px-2 py-1.5 font-medium text-slate-600 hover:text-blue-700 aria-pressed:bg-white aria-pressed:text-blue-700 aria-pressed:shadow-sm disabled:opacity-50">
                  {labels[mode]}
                </button>
              ))}
            </div>
          ) : <span className="font-semibold">{side ? "模板预览" : "当前文档"}</span>}
        </div>
        <div className="flex items-center gap-2">
          {!notice && refreshing ? (
            <span role="status" data-testid="studio-b-updating-indicator"
              className="flex items-center gap-1 text-[11px] text-blue-600">
              <Loader2 className="h-3 w-3 animate-spin" />正在更新
            </span>
          ) : !notice && stale ? (
            <span role="status" className="text-[11px] font-medium text-amber-700">待更新</span>
          ) : null}
          <button type="button" data-testid="studio-refresh-preview"
            disabled={blocked || refreshing}
            onClick={result.refresh}
            className="flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1.5 text-blue-700 hover:bg-blue-50 disabled:text-slate-400">
            <RefreshCw className="h-3.5 w-3.5" />{error ? "重试预览" : "更新预览"}
          </button>
        </div>
      </div>
      {notice ? (
        <div role="status" className="bg-slate-50 px-3 py-1 text-[11px] text-slate-600">{notice}</div>
      ) : (
        <>
          {error && <div role="alert" className="max-h-20 overflow-auto break-words bg-red-50 px-3 py-1.5 text-red-700">
            预览失败，{error}
          </div>}
          {previous && (
            <div role="status" className="bg-amber-50 px-3 py-1 text-[11px] text-amber-800">
              仍显示上次的{labels[displayedVariant]}
            </div>
          )}
        </>
      )}
    </div>
  );
}
