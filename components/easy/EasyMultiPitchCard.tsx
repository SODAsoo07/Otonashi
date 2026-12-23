import React from 'react';
import { X } from 'lucide-react';
import { generateMultiPitchSuggestions, type MultiPitchEntry } from '../../packages/engine-renderer/src/voicebank/prefixMap';
import type { EasyBankFormat } from './recipe';

interface PitchOption {
  label: string;
  hz: number;
}

interface EasyMultiPitchCardProps {
  multiPitchEnabled: boolean;
  multiPitchPitches: MultiPitchEntry[];
  targetHz: number;
  recommendedBasePitchHz: number;
  addPitchHz: string;
  onAddPitchHzChange: (hz: string) => void;
  pitchOptions: PitchOption[];
  format: EasyBankFormat;
  singlePitchEstimate: Record<EasyBankFormat, { files: number; mb: number }>;
  timbreExportCount: number;
  onUpdateMultiPitch: (enabled: boolean, pitches: MultiPitchEntry[]) => void;
  onApplyPreset: (count: 2 | 3) => void;
  onSelectPreviewPitch: (hz: number) => void;
  labels: {
    title: string;
    clear: string;
    enable: string;
    auto2: string;
    auto3: string;
    add: string;
    maxHint: string;
    heavyWarn: string;
    estimate: (files: number, mb: string) => string;
  };
}

export const EasyMultiPitchCard: React.FC<EasyMultiPitchCardProps> = ({
  multiPitchEnabled,
  multiPitchPitches,
  targetHz,
  recommendedBasePitchHz,
  addPitchHz,
  onAddPitchHzChange,
  pitchOptions,
  format,
  singlePitchEstimate,
  timbreExportCount,
  onUpdateMultiPitch,
  onApplyPreset,
  onSelectPreviewPitch,
  labels,
}) => {
  const est = singlePitchEstimate[format];
  const pitchCount = multiPitchEnabled ? Math.max(2, multiPitchPitches.length) : 1;
  const layerCount = pitchCount * (1 + timbreExportCount);
  const estFiles = est.files * layerCount + 4;
  const estMb = est.mb * layerCount;
  const heavy = estFiles >= 900 || estMb >= 120;

  return (
    <div data-testid="easy-multipitch-card" className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-black text-slate-600">{labels.title}</span>
        <div className="flex items-center gap-1.5">
          {multiPitchPitches.length > 0 && (
            <button
              type="button"
              data-testid="easy-multipitch-clear"
              onClick={() => onUpdateMultiPitch(false, [])}
              className="rounded px-1.5 py-0.5 text-[10px] font-bold text-slate-400 hover:bg-rose-50 hover:text-rose-600"
            >
              {labels.clear}
            </button>
          )}
          {multiPitchEnabled && (
            <span className="rounded-full bg-indigo-100 px-1.5 py-0.5 text-[10px] font-black text-indigo-700">
              {multiPitchPitches.length}
            </span>
          )}
        </div>
      </div>
      <label className="flex items-center gap-2 text-[11px] font-bold text-slate-700">
        <input
          type="checkbox"
          data-testid="easy-multipitch-enable"
          checked={multiPitchEnabled}
          onChange={e => {
            if (e.target.checked) {
              const base = multiPitchPitches.length >= 2
                ? multiPitchPitches
                : generateMultiPitchSuggestions(recommendedBasePitchHz, 2);
              onUpdateMultiPitch(true, base);
            } else {
              onUpdateMultiPitch(false, multiPitchPitches);
            }
          }}
        />
        {labels.enable}
      </label>
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          data-testid="easy-multipitch-auto-2"
          onClick={() => onApplyPreset(2)}
          className="rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1 text-[10px] font-black text-indigo-700 hover:bg-indigo-100"
        >
          {labels.auto2}
        </button>
        <button
          type="button"
          data-testid="easy-multipitch-auto-3"
          onClick={() => onApplyPreset(3)}
          className="rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1 text-[10px] font-black text-indigo-700 hover:bg-indigo-100"
        >
          {labels.auto3}
        </button>
      </div>
      {multiPitchPitches.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {multiPitchPitches.map(p => {
            const active = Math.abs(targetHz - p.hz) < 1;
            return (
              <span
                key={p.label}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-black ${active ? 'border-indigo-400 bg-indigo-100 text-indigo-800' : 'border-slate-200 bg-slate-50 text-slate-600'}`}
              >
                <button
                  type="button"
                  onClick={() => onSelectPreviewPitch(p.hz)}
                  title={`${p.hz} Hz`}
                >
                  {p.label}
                </button>
                <button
                  type="button"
                  data-testid={`easy-multipitch-remove-${p.label}`}
                  onClick={() => onUpdateMultiPitch(multiPitchEnabled, multiPitchPitches.filter(x => x.label !== p.label))}
                  className="ml-0.5 rounded-full p-0.5 text-slate-400 hover:bg-rose-100 hover:text-rose-600"
                  aria-label={`Remove ${p.label}`}
                >
                  <X size={10} />
                </button>
              </span>
            );
          })}
        </div>
      )}
      {multiPitchPitches.length < 4 && (
        <div className="flex items-center gap-1.5">
          <select
            data-testid="easy-multipitch-add-select"
            value={addPitchHz}
            onChange={e => onAddPitchHzChange(e.target.value)}
            className="min-w-0 flex-1 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-1 text-[10px] font-bold text-slate-700"
          >
            {pitchOptions.map(p => <option key={p.label} value={p.hz}>{p.label} ({p.hz} Hz)</option>)}
          </select>
          <button
            type="button"
            data-testid="easy-multipitch-add-btn"
            onClick={() => {
              const hit = pitchOptions.find(p => Math.abs(p.hz - Number(addPitchHz)) < 0.5);
              if (!hit) return;
              const next = [...multiPitchPitches, { label: hit.label, hz: hit.hz, suffix: `_${hit.label}` }];
              onUpdateMultiPitch(next.length >= 2, next);
            }}
            className="shrink-0 rounded-md border border-slate-300 bg-white px-2 py-1 text-[10px] font-black text-slate-700 hover:bg-slate-50"
          >
            {labels.add}
          </button>
        </div>
      )}
      {(multiPitchEnabled || timbreExportCount > 0) && (
        <p className={`rounded-lg px-2 py-1 text-[10px] font-bold ${heavy ? 'bg-amber-50 text-amber-800' : 'bg-slate-50 text-slate-600'}`}>
          {labels.estimate(estFiles, estMb.toFixed(1))}
          {heavy ? ` · ${labels.heavyWarn}` : ''}
        </p>
      )}
      <p className="text-[10px] font-bold leading-snug text-slate-400">
        {labels.maxHint}
      </p>
    </div>
  );
};

export default EasyMultiPitchCard;
