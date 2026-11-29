import type {
  CatalogModelInfo,
  ModelApiProtocol,
  ThinkingLevel,
} from "../../types/agent";

export const INPUT_CLASS =
  "w-full px-3 py-2 text-xs text-zinc-900 placeholder:text-zinc-400 bg-white border border-zinc-200/90 rounded-lg outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/10 transition-all select-text";

export const SELECT_CLASS =
  "w-full px-2.5 py-2 text-xs text-zinc-900 bg-white border border-zinc-200/90 rounded-lg outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/10 transition-all cursor-pointer";

export interface InferenceControlsProps {
  models?: CatalogModelInfo[];
  model: string;
  thinkingLevel: ThinkingLevel;
  temperature: number;
  modelPlaceholder?: string;
  onModelChange: (modelId: string, api?: ModelApiProtocol) => void;
  onThinkingChange: (level: ThinkingLevel) => void;
  onTemperatureChange: (temp: number) => void;
}

export function InferenceControls({
  models,
  model,
  thinkingLevel,
  temperature,
  modelPlaceholder,
  onModelChange,
  onThinkingChange,
  onTemperatureChange,
}: InferenceControlsProps) {
  const hasCatalogModels = Boolean(models && models.length > 0);
  const isModelInCatalog = Boolean(
    models && models.some((m) => m.id === model)
  );

  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
      <div>
        <label className="block text-[11px] font-medium text-zinc-600 mb-1.5">
          模型 (Model ID)
        </label>
        {hasCatalogModels && models ? (
          <select
            value={isModelInCatalog ? model : ""}
            onChange={(e) => {
              const found = models.find((item) => item.id === e.target.value);
              if (found) {
                onModelChange(found.id, found.api);
              }
            }}
            className={SELECT_CLASS}
          >
            {!isModelInCatalog && (
              <option value="">自定义: {model || "未选择"}</option>
            )}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.id})
              </option>
            ))}
          </select>
        ) : (
          <input
            type="text"
            value={model}
            onChange={(e) => onModelChange(e.target.value)}
            placeholder={modelPlaceholder || "claude-sonnet-4-5"}
            className={`${INPUT_CLASS} font-mono`}
          />
        )}
      </div>

      <div>
        <label className="block text-[11px] font-medium text-zinc-600 mb-1.5">
          深度思考 (Thinking)
        </label>
        <select
          value={thinkingLevel}
          onChange={(e) => onThinkingChange(e.target.value as ThinkingLevel)}
          className={SELECT_CLASS}
        >
          <option value="off">关闭 (Off)</option>
          <option value="low">轻量 (Low)</option>
          <option value="medium">均衡 (Medium)</option>
          <option value="high">深度 (High)</option>
        </select>
      </div>

      <div>
        <div className="flex items-center justify-between mb-1.5">
          <label className="text-[11px] font-medium text-zinc-600">
            随机度 (Temperature)
          </label>
          <span className="text-[11px] font-mono font-medium text-zinc-700 bg-white border border-zinc-200/80 px-1.5 py-0.5 rounded tabular-nums">
            {temperature.toFixed(1)}
          </span>
        </div>
        <div className="pt-1.5">
          <input
            type="range"
            min={0}
            max={1}
            step={0.1}
            value={temperature}
            onChange={(e) => onTemperatureChange(Number(e.target.value))}
            className="w-full accent-indigo-600 cursor-pointer"
          />
        </div>
      </div>
    </div>
  );
}
