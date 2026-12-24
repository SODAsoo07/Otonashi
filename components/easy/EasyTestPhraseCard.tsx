import React from 'react';
import { Loader2, Music, Play, Square } from 'lucide-react';
import type { TestPhrasePresetId } from '../../packages/engine-renderer/src/voicebank/testPhrase';

interface EasyTestPhraseCardProps {
  title: string;
  lyrics: string;
  languageLabel: string;
  prepared: boolean;
  isPlaying: boolean;
  isRendering: boolean;
  hidden?: boolean;
  className?: string;
  presetId: TestPhrasePresetId;
  customLyrics: string;
  cpvPreviewStyle: boolean;
  onPlay: () => void;
  onPresetChange: (id: TestPhrasePresetId) => void;
  onCustomLyricsChange: (lyrics: string) => void;
  onCpvPreviewStyleChange: (val: boolean) => void;
  labels: {
    play: string;
    stop: string;
    rendering: string;
    presets: Record<TestPhrasePresetId, string>;
    customPlaceholder: string;
    cpvPreviewLabel: string;
  };
}

export const EasyTestPhraseCard: React.FC<EasyTestPhraseCardProps> = ({
  title,
  lyrics,
  languageLabel,
  prepared,
  isPlaying,
  isRendering,
  hidden = false,
  className,
  presetId,
  customLyrics,
  cpvPreviewStyle,
  onPlay,
  onPresetChange,
  onCustomLyricsChange,
  onCpvPreviewStyleChange,
  labels,
}) => (
  <div data-testid="easy-test-phrase" className={`${className ?? 'mb-4'} space-y-2 rounded-2xl border border-indigo-200/80 bg-indigo-50/60 px-4 py-3 ${hidden ? 'hidden' : ''}`}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5 text-xs font-black text-indigo-800">
          <Music size={14} className="shrink-0 text-indigo-500" />
          <span>{title}</span>
          <span className="rounded-full bg-white/80 px-1.5 py-0.5 text-[10px] font-bold text-indigo-600">{languageLabel}</span>
        </div>
        <p data-testid="easy-test-phrase-lyrics" className="mt-0.5 truncate text-[11px] font-bold text-slate-600">{lyrics}</p>
      </div>
      <button
        type="button"
        data-testid="easy-test-phrase-play"
        disabled={!prepared}
        onClick={onPlay}
        className={`flex shrink-0 items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-black shadow-sm transition-colors disabled:opacity-40 ${isPlaying || isRendering ? 'bg-rose-600 text-white hover:bg-rose-700' : 'bg-indigo-600 text-white hover:bg-indigo-700'}`}
      >
        {isRendering ? <Loader2 size={14} className="animate-spin" /> : isPlaying ? <Square size={12} /> : <Play size={13} />}
        {isRendering ? labels.rendering : isPlaying ? labels.stop : labels.play}
      </button>
    </div>
    <div className="flex flex-wrap items-center gap-2 border-t border-indigo-200/60 pt-2">
      <select
        data-testid="easy-test-phrase-preset"
        value={presetId}
        onChange={e => onPresetChange(e.target.value as TestPhrasePresetId)}
        className="rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 outline-none focus:border-indigo-400"
      >
        {(['twinkle', 'consonants', 'vowels', 'custom'] as TestPhrasePresetId[]).map(id => (
          <option key={id} value={id}>{labels.presets[id]}</option>
        ))}
      </select>
      {presetId === 'custom' && (
        <input
          data-testid="easy-test-phrase-custom"
          type="text"
          value={customLyrics}
          onChange={e => onCustomLyricsChange(e.target.value)}
          placeholder={labels.customPlaceholder}
          className="min-w-[160px] flex-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 outline-none focus:border-indigo-400"
        />
      )}
      <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-[11px] font-bold text-indigo-800">
        <input
          data-testid="easy-test-phrase-cpv"
          type="checkbox"
          checked={cpvPreviewStyle}
          onChange={e => onCpvPreviewStyleChange(e.target.checked)}
        />
        {labels.cpvPreviewLabel}
      </label>
    </div>
  </div>
);

export default EasyTestPhraseCard;
