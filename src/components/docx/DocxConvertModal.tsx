import { useEffect, useMemo, useState } from "react";
import {
  FileOutput,
  Layers,
  Loader2,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import { useAppStore } from "../../store/useAppStore";
import { setPendingConvertOutputName } from "./StyleRoleMappingModal";

interface DocxConvertModalProps {
  open: boolean;
  filePath: string;
  fileName: string;
  onClose: () => void;
}

type StyleSourceMode = "template" | "analyze";

function stripDocxExtension(name: string): string {
  const trimmed = name.trim();
  const stripped = trimmed.replace(/\.docx$/i, "");
  return stripped || "转换文档";
}

export function DocxConvertModal({
  open,
  filePath,
  fileName,
  onClose,
}: DocxConvertModalProps) {
  const customStyles = useAppStore((s) => s.customStyles);
  const workspacePath = useAppStore((s) => s.workspacePath);
  const convertDocxToOd = useAppStore((s) => s.convertDocxToOd);
  const startAnalyzeDocxForConvert = useAppStore(
    (s) => s.startAnalyzeDocxForConvert
  );
  const showToast = useAppStore((s) => s.showToast);

  const [outputName, setOutputName] = useState(() =>
    stripDocxExtension(fileName)
  );
  const [sourceMode, setSourceMode] = useState<StyleSourceMode>("template");
  const [selectedStyleId, setSelectedStyleId] = useState<string>(
    () => BUILTIN_STYLE_PRESETS[0].id
  );
  const [busy, setBusy] = useState(false);

  const allStyles = useMemo(
    () => [...BUILTIN_STYLE_PRESETS, ...customStyles],
    [customStyles]
  );

  useEffect(() => {
    if (!open) return;
    setOutputName(stripDocxExtension(fileName));
    setSourceMode("template");
    setBusy(false);

    const state = useAppStore.getState();
    const styles = state.getAllStyles();
    const matched = styles.find((s) => s.id === state.activeStyleId);
    setSelectedStyleId(matched?.id ?? styles[0]?.id ?? BUILTIN_STYLE_PRESETS[0].id);
  }, [open, filePath, fileName]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, onClose]);

  const selectedStyle = useMemo(
    () => allStyles.find((s) => s.id === selectedStyleId) ?? allStyles[0],
    [allStyles, selectedStyleId]
  );

  if (!open) return null;

  const cleanOutputStem = outputName.trim().replace(/\.od$/i, "");
  const previewOdName = `${cleanOutputStem || stripDocxExtension(fileName)}.od`;

  const handleConfirmTemplateConvert = async () => {
    const cleanName = outputName.trim();
    if (!cleanName) {
      showToast("info", "请输入目标 .od 文档文件名");
      return;
    }
    if (!selectedStyle) {
      showToast("error", "未找到可用的目标样式模板");
      return;
    }

    setBusy(true);
    try {
      const createdPath = await convertDocxToOd(
        filePath,
        selectedStyle,
        undefined,
        cleanName
      );
      if (createdPath) {
        onClose();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleStartAnalyzeAndMap = async () => {
    setBusy(true);
    setPendingConvertOutputName(filePath, outputName.trim() || null);
    try {
      const analysis = await startAnalyzeDocxForConvert(filePath);
      if (analysis) {
        onClose();
      } else {
        setPendingConvertOutputName(filePath, null);
      }
    } catch {
      setPendingConvertOutputName(filePath, null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      onClick={() => !busy && onClose()}
      className="no-print fixed inset-0 z-50 bg-zinc-950/40 backdrop-blur-[2px] flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl bg-white rounded-2xl border border-zinc-200/90 shadow-[0_24px_64px_-16px_rgba(15,23,42,0.24)] flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-zinc-200/80 bg-[#FAFAFB] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-zinc-900 text-white flex items-center justify-center shrink-0">
              <FileOutput className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-zinc-900 truncate">
                转为 OneDoc (.od) 文档
              </h2>
              <p className="text-[11.5px] text-zinc-500 truncate mt-0.5">
                源文件：{fileName}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            title="关闭 (Esc)"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 hover:bg-zinc-200/60 disabled:opacity-40 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5">
          {/* Output filename */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-zinc-800">
                新 .od 文档名称
              </label>
              <span className="text-[11px] text-zinc-400">
                {workspacePath ? "保存到当前工作区" : "保存到源文件同目录"}
              </span>
            </div>
            <div className="flex items-center bg-white border border-zinc-200/90 rounded-lg focus-within:border-indigo-400 focus-within:ring-2 focus-within:ring-indigo-500/10 overflow-hidden transition-all">
              <input
                type="text"
                disabled={busy}
                value={outputName}
                onChange={(e) => setOutputName(e.target.value)}
                placeholder="输入新文档名称"
                className="flex-1 min-w-0 px-3 py-2 text-xs text-zinc-900 placeholder:text-zinc-400 bg-transparent outline-none select-text"
              />
              <span className="px-2.5 py-2 text-xs font-mono font-medium text-zinc-500 bg-zinc-50 border-l border-zinc-200/75 select-none shrink-0">
                .od
              </span>
            </div>
            <p className="text-[11px] text-zinc-500">
              将生成新文件：
              <code className="ml-1 px-1.5 py-0.5 rounded bg-zinc-100 text-zinc-700 font-mono text-[10.5px]">
                {previewOdName}
              </code>
            </p>
          </div>

          {/* Style source radio cards */}
          <div className="space-y-2.5">
            <div className="text-xs font-semibold text-zinc-800">
              选择目标样式来源
            </div>

            {/* Option 1: Apply existing template */}
            <div
              onClick={() => !busy && setSourceMode("template")}
              className={`p-3.5 rounded-xl border transition-all cursor-pointer space-y-3 ${
                sourceMode === "template"
                  ? "border-indigo-400 bg-indigo-50/35 ring-2 ring-indigo-500/10"
                  : "border-zinc-200/85 bg-white hover:border-zinc-300"
              }`}
            >
              <div className="flex items-start gap-2.5">
                <input
                  type="radio"
                  name="docx-convert-style-source"
                  checked={sourceMode === "template"}
                  onChange={() => setSourceMode("template")}
                  disabled={busy}
                  className="mt-0.5 accent-indigo-600 cursor-pointer"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900">
                    <Layers className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                    <span>方式 1：套用已有模板（内置 / 已安装 .ods）</span>
                  </div>
                  <p className="text-[11px] text-zinc-500 mt-0.5 leading-relaxed">
                    直接提取正文结构并绑定选定模板的版心、字体与编号规范，一步创建可编辑 .od 文档。
                  </p>
                </div>
              </div>

              {sourceMode === "template" && (
                <div
                  className="pl-6 space-y-2"
                  onClick={(e) => e.stopPropagation()}
                >
                  <select
                    disabled={busy}
                    value={selectedStyle?.id ?? ""}
                    onChange={(e) => setSelectedStyleId(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs text-zinc-900 bg-white border border-zinc-200/90 rounded-lg outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/10 cursor-pointer"
                  >
                    <optgroup label={`内置预置 (${BUILTIN_STYLE_PRESETS.length})`}>
                      {BUILTIN_STYLE_PRESETS.map((st) => (
                        <option key={st.id} value={st.id}>
                          {st.name}
                        </option>
                      ))}
                    </optgroup>
                    {customStyles.length > 0 && (
                      <optgroup label={`已安装模板 .ods (${customStyles.length})`}>
                        {customStyles.map((st) => (
                          <option key={st.id} value={st.id}>
                            {st.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>

                  {selectedStyle && (
                    <div className="flex items-center flex-wrap gap-2 text-[11px] text-zinc-500 bg-white/85 px-2.5 py-1.5 rounded-lg border border-zinc-200/70 tabular-nums">
                      <span>
                        正文：{selectedStyle.typography.body.fontZh}{" "}
                        {selectedStyle.typography.body.sizePt}pt
                      </span>
                      <span className="text-zinc-300">·</span>
                      <span>
                        纸张：{selectedStyle.page.size}
                      </span>
                      <span className="text-zinc-300">·</span>
                      <span>
                        编号规范：
                        {selectedStyle.numbering.enabled
                          ? "自动编号"
                          : "未启用"}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Option 2: Smart analyze own style & confirm role mapping */}
            <div
              onClick={() => !busy && setSourceMode("analyze")}
              className={`p-3.5 rounded-xl border transition-all cursor-pointer ${
                sourceMode === "analyze"
                  ? "border-indigo-400 bg-indigo-50/35 ring-2 ring-indigo-500/10"
                  : "border-zinc-200/85 bg-white hover:border-zinc-300"
              }`}
            >
              <div className="flex items-start gap-2.5">
                <input
                  type="radio"
                  name="docx-convert-style-source"
                  checked={sourceMode === "analyze"}
                  onChange={() => setSourceMode("analyze")}
                  disabled={busy}
                  className="mt-0.5 accent-indigo-600 cursor-pointer"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900">
                    <Sparkles className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                    <span>方式 2：智能提取本 .docx 自身样式并确认角色映射</span>
                  </div>
                  <p className="text-[11px] text-zinc-500 mt-0.5 leading-relaxed">
                    自动聚类分析原文档各层级标题、正文、引用与题注排版特征，经您人工核对角色映射后生成高保真 .od 文档（可选同步安装为本机 .ods 模板）。
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Non-destructive boundary notice */}
          <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-zinc-50 border border-zinc-200/80 text-[11.5px] text-zinc-600">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>原 .docx 文件保持不变，将在当前工作区生成全新的 .od 文档</span>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 bg-[#FAFAFB] border-t border-zinc-200/80 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-200/60 disabled:opacity-45 transition-colors cursor-pointer"
          >
            取消
          </button>

          {sourceMode === "template" ? (
            <button
              type="button"
              disabled={busy || !outputName.trim()}
              onClick={() => void handleConfirmTemplateConvert()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 disabled:opacity-45 disabled:pointer-events-none text-white shadow-xs transition-colors cursor-pointer"
            >
              {busy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileOutput className="w-3.5 h-3.5" />
              )}
              <span>{busy ? "正在生成 .od..." : "创建 .od 文档"}</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleStartAnalyzeAndMap()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-700 disabled:opacity-45 disabled:pointer-events-none text-white shadow-xs transition-colors cursor-pointer"
            >
              {busy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span>{busy ? "正在分析 .docx 结构..." : "分析并确认映射"}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
