import React from 'react';
import { Palette } from 'lucide-react';
import type { TimbrePreset, TimbreSetConfig } from '../../packages/engine-renderer/src/voicebank/timbrePresets';

interface EasyTimbreSetCardProps {
  timbreSet: TimbreSetConfig;
  allTimbrePresets: TimbrePreset[];
  timbreExportCount: number;
  timbreLabel: (preset: TimbrePreset) => string;
  onToggleEnable: (enabled: boolean) => void;
  onTogglePresetId: (id: string) => void;
  onOpenAdvanced?: () => void;
  labels: {
    title: string;
    enable: string;
    editAdvanced: string;
  };
}

export const EasyTimbreSetCard: React.FC<EasyTimbreSetCardProps> = ({
  timbreSet,
  allTimbrePresets,
  timbreExportCount,
  timbreLabel,
  onToggleEnable,
  onTogglePresetId,
  onOpenAdvanced,
  labels,
}) => (
  <div data-testid="easy-timbre-set-card" className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
    <div className="flex items-center justify-between gap-2">
      <span className="flex items-center gap-1 text-[11px] font-black text-slate-600">
        <Palette size={12} className="text-indigo-500" /> {labels.title}
      </span>
      {timbreExportCount > 0 && (
        <span className="rounded-full bg-indigo-100 px-1.5 py-0.5 text-[10px] font-black text-indigo-700">
          +{timbreExportCount}
        </span>
      )}
    </div>
    <label className="flex items-center gap-2 text-[11px] font-bold text-slate-700">
      <input
        type="checkbox"
        data-testid="easy-timbre-enable"
        checked={timbreSet.enabled && timbreSet.selectedPresetIds.length > 0}
        onChange={e => onToggleEnable(e.target.checked)}
      />
      {labels.enable}
    </label>
    <div className="flex flex-wrap gap-1.5">
      {allTimbrePresets.map(p => {
        const checked = timbreSet.selectedPresetIds.includes(p.id);
        return (
          <label
            key={p.id}
            className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-black transition-colors ${checked ? 'border-indigo-300 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-slate-50 text-slate-500'}`}
          >
            <input
              type="checkbox"
              data-testid={`easy-timbre-toggle-${p.id}`}
              checked={checked}
              onChange={() => onTogglePresetId(p.id)}
              className="h-3 w-3 accent-indigo-600"
            />
            {timbreLabel(p)}
          </label>
        );
      })}
    </div>
    {onOpenAdvanced && (
      <button
        type="button"
        data-testid="easy-timbre-open-advanced"
        onClick={onOpenAdvanced}
        className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 py-1.5 text-[10px] font-black text-indigo-700 hover:bg-indigo-100"
      >
        <Palette size={11} /> {labels.editAdvanced}
      </button>
    )}
  </div>
);

export default EasyTimbreSetCard;
