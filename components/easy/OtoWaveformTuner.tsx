import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Play, RotateCcw, Square, X } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import type { ParsedOtoEntry } from '../../packages/engine-renderer/src/voicebank/otoParser';

interface OtoWaveformTunerProps {
  audioContext: AudioContext;
  wavBytes: Uint8Array;
  entry: ParsedOtoEntry;
  originalEntry: ParsedOtoEntry;
  onChange: (next: ParsedOtoEntry) => void;
  onClose?: () => void;
}

type HandleId = 'offset' | 'overlap' | 'preutter' | 'consonant' | 'cutoff';

const TEXT = {
  ko: {
    title: '파형 oto.ini 미세 조정',
    hint: '파형 위 세로 선을 드래그하거나 숫자를 직접 입력하세요.',
    playFull: '전체 재생',
    playOffset: '오프셋부터',
    stop: '정지',
    reset: '초기화',
    close: '닫기',
    offset: '오프셋 (ms)',
    overlap: '오버랩 (ms)',
    preutter: '선행발성 (ms)',
    consonant: '고정 범위 (ms)',
    cutoff: '컷오프 (ms)',
    cutoffNote: '음수 = 오프셋 기준 길이 (UTAU 표준)',
  },
  en: {
    title: 'Waveform oto.ini Fine-Tuner',
    hint: 'Drag vertical markers directly on the waveform or adjust exact values below.',
    playFull: 'Play full',
    playOffset: 'From offset',
    stop: 'Stop',
    reset: 'Reset',
    close: 'Close',
    offset: 'Offset (ms)',
    overlap: 'Overlap (ms)',
    preutter: 'Preutter (ms)',
    consonant: 'Consonant (ms)',
    cutoff: 'Cutoff (ms)',
    cutoffNote: 'Negative = length from offset (UTAU convention)',
  },
  ja: {
    title: '波形 oto.ini 微調整',
    hint: '波形上の縦線をドラッグするか、下の数値を直接入力してください。',
    playFull: '全体再生',
    playOffset: 'オフセットから',
    stop: '停止',
    reset: '初期化',
    close: '閉じる',
    offset: '左ブランク (ms)',
    overlap: 'オーバーラップ (ms)',
    preutter: '先行発声 (ms)',
    consonant: '固定範囲 (ms)',
    cutoff: '右ブランク (ms)',
    cutoffNote: '負の値 = オフセットからの長さ (UTAU標準)',
  },
} as const;

const round1 = (v: number) => Math.round(v * 10) / 10;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function getCutoffEndMs(entry: ParsedOtoEntry, durationMs: number): number {
  if (entry.cutoffMs < 0) return clamp(entry.offsetMs - entry.cutoffMs, entry.offsetMs, durationMs);
  return clamp(durationMs - entry.cutoffMs, entry.offsetMs, durationMs);
}

const HANDLE_COLORS: Record<HandleId, string> = {
  offset: '#2563eb',    // blue
  overlap: '#16a34a',   // green
  preutter: '#dc2626',  // red
  consonant: '#d946ef', // magenta
  cutoff: '#0284c7',    // sky/blue
};

const CANVAS_H = 152;
const CANVAS_W = 640;

export const OtoWaveformTuner: React.FC<OtoWaveformTunerProps> = ({
  audioContext,
  wavBytes,
  entry,
  originalEntry,
  onChange,
  onClose,
}) => {
  const { language } = useLanguage();
  const t = TEXT[language];

  const [audioBuffer, setAudioBuffer] = useState<AudioBuffer | null>(null);
  const [decodeErr, setDecodeErr] = useState<string | null>(null);
  const [dragging, setDragging] = useState<HandleId | null>(null);
  const [playingMode, setPlayingMode] = useState<'full' | 'offset' | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const svgWrapRef = useRef<HTMLDivElement>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);

  const stop = () => {
    try {
      sourceRef.current?.stop();
    } catch { /* ignore */ }
    sourceRef.current = null;
    setPlayingMode(null);
  };

  useEffect(() => {
    let alive = true;
    setDecodeErr(null);
    void audioContext.decodeAudioData(wavBytes.slice().buffer).then(
      buf => { if (alive) setAudioBuffer(buf); },
      err => { if (alive) setDecodeErr(err instanceof Error ? err.message : String(err)); },
    );
    return () => {
      alive = false;
      stop();
    };
  }, [audioContext, wavBytes]);

  const durationMs = useMemo(() => (audioBuffer ? audioBuffer.duration * 1000 : 1000), [audioBuffer]);

  const absPositions = useMemo(() => {
    const offset = clamp(entry.offsetMs, 0, durationMs);
    const cutoffEnd = getCutoffEndMs(entry, durationMs);
    return {
      offset,
      overlap: clamp(offset + entry.overlapMs, 0, durationMs),
      preutter: clamp(offset + entry.preutterMs, 0, durationMs),
      consonant: clamp(offset + entry.consonantMs, offset, durationMs),
      cutoff: cutoffEnd,
    };
  }, [entry, durationMs]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !audioBuffer) return;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    canvas.width = CANVAS_W * dpr;
    canvas.height = CANVAS_H * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

    // Center line
    const midY = CANVAS_H / 2;
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(CANVAS_W, midY);
    ctx.stroke();

    // Waveform peaks
    const data = audioBuffer.getChannelData(0);
    const step = data.length / CANVAS_W;
    ctx.fillStyle = '#475569';
    for (let x = 0; x < CANVAS_W; x++) {
      const i0 = Math.floor(x * step);
      const i1 = Math.min(data.length, Math.max(i0 + 1, Math.floor((x + 1) * step)));
      let min = 1;
      let max = -1;
      for (let i = i0; i < i1; i++) {
        const s = data[i];
        if (s < min) min = s;
        if (s > max) max = s;
      }
      const yTop = midY - max * (midY - 12);
      const yBot = midY - min * (midY - 12);
      ctx.fillRect(x, yTop, 1, Math.max(1, yBot - yTop));
    }

    // Regions (UTAU shading)
    const toX = (ms: number) => (clamp(ms, 0, durationMs) / Math.max(1, durationMs)) * CANVAS_W;
    const xOff = toX(absPositions.offset);
    const xCons = toX(absPositions.consonant);
    const xCut = toX(absPositions.cutoff);

    // Left blank
    ctx.fillStyle = 'rgba(37, 99, 235, 0.16)';
    ctx.fillRect(0, 0, xOff, CANVAS_H);
    // Fixed consonant region
    ctx.fillStyle = 'rgba(217, 70, 239, 0.16)';
    ctx.fillRect(xOff, 0, Math.max(0, xCons - xOff), CANVAS_H);
    // Right blank
    ctx.fillStyle = 'rgba(2, 132, 199, 0.16)';
    ctx.fillRect(xCut, 0, Math.max(0, CANVAS_W - xCut), CANVAS_H);

    // Lines
    const markers: Array<{ id: HandleId; x: number }> = [
      { id: 'offset', x: xOff },
      { id: 'consonant', x: xCons },
      { id: 'cutoff', x: xCut },
      { id: 'overlap', x: toX(absPositions.overlap) },
      { id: 'preutter', x: toX(absPositions.preutter) },
    ];
    for (const m of markers) {
      ctx.strokeStyle = HANDLE_COLORS[m.id];
      ctx.lineWidth = dragging === m.id ? 2.5 : 1.75;
      ctx.beginPath();
      ctx.moveTo(m.x, 0);
      ctx.lineTo(m.x, CANVAS_H);
      ctx.stroke();
    }
  }, [audioBuffer, absPositions, durationMs, dragging]);

  const applyDragAtClientX = (handle: HandleId, clientX: number) => {
    const rect = svgWrapRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const ms = clamp(((clientX - rect.left) / rect.width) * durationMs, 0, durationMs);
    const next: ParsedOtoEntry = { ...entry };
    if (handle === 'offset') {
      const oldCutoffEnd = getCutoffEndMs(entry, durationMs);
      const newOffset = round1(clamp(ms, 0, oldCutoffEnd - 10));
      next.offsetMs = newOffset;
      next.cutoffMs = round1(-(oldCutoffEnd - newOffset));
    } else if (handle === 'overlap') {
      next.overlapMs = round1(ms - entry.offsetMs);
    } else if (handle === 'preutter') {
      next.preutterMs = round1(ms - entry.offsetMs);
    } else if (handle === 'consonant') {
      next.consonantMs = round1(Math.max(0, ms - entry.offsetMs));
    } else if (handle === 'cutoff') {
      const newEnd = clamp(ms, entry.offsetMs + 10, durationMs);
      next.cutoffMs = round1(-(newEnd - entry.offsetMs));
    }
    onChange(next);
  };

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: PointerEvent) => applyDragAtClientX(dragging, e.clientX);
    const onUp = () => setDragging(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  });

  const handlePlay = async (mode: 'full' | 'offset') => {
    if (playingMode === mode) {
      stop();
      return;
    }
    if (!audioBuffer) return;
    stop();
    if (audioContext.state === 'suspended') await audioContext.resume();
    const src = audioContext.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(audioContext.destination);
    src.onended = () => {
      if (sourceRef.current === src) {
        sourceRef.current = null;
        setPlayingMode(null);
      }
    };
    sourceRef.current = src;
    setPlayingMode(mode);
    if (mode === 'offset') {
      const startSec = clamp(absPositions.offset / 1000, 0, Math.max(0, audioBuffer.duration - 0.01));
      const endSec = clamp(absPositions.cutoff / 1000, startSec + 0.01, audioBuffer.duration);
      src.start(0, startSec, endSec - startSec);
    } else {
      src.start(0);
    }
  };

  const pct = (ms: number) => `${(clamp(ms, 0, durationMs) / Math.max(1, durationMs)) * 100}%`;

  const handleFields: Array<{ id: HandleId; label: string; value: number; onNum: (v: number) => void }> = [
    { id: 'offset', label: t.offset, value: entry.offsetMs, onNum: v => onChange({ ...entry, offsetMs: round1(clamp(v, 0, durationMs)) }) },
    { id: 'overlap', label: t.overlap, value: entry.overlapMs, onNum: v => onChange({ ...entry, overlapMs: round1(v) }) },
    { id: 'preutter', label: t.preutter, value: entry.preutterMs, onNum: v => onChange({ ...entry, preutterMs: round1(v) }) },
    { id: 'consonant', label: t.consonant, value: entry.consonantMs, onNum: v => onChange({ ...entry, consonantMs: round1(Math.max(0, v)) }) },
    { id: 'cutoff', label: t.cutoff, value: entry.cutoffMs, onNum: v => onChange({ ...entry, cutoffMs: round1(v) }) },
  ];

  const isModified =
    entry.offsetMs !== originalEntry.offsetMs ||
    entry.overlapMs !== originalEntry.overlapMs ||
    entry.preutterMs !== originalEntry.preutterMs ||
    entry.consonantMs !== originalEntry.consonantMs ||
    entry.cutoffMs !== originalEntry.cutoffMs;

  return (
    <div data-testid="oto-waveform-tuner" className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-xs font-black text-indigo-800">{t.title}</span>
            <span className="truncate rounded bg-white px-2 py-0.5 font-mono text-[10px] font-bold text-slate-700 border border-indigo-100">
              {entry.filename} = {entry.alias}
            </span>
          </div>
          <p className="text-[10px] font-bold text-slate-500">{t.hint}</p>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handlePlay('full')}
            disabled={!audioBuffer}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] font-black text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            {playingMode === 'full' ? <Square size={10} /> : <Play size={10} />}
            {playingMode === 'full' ? t.stop : t.playFull}
          </button>
          <button
            type="button"
            onClick={() => void handlePlay('offset')}
            disabled={!audioBuffer}
            className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-600 px-2 py-1 text-[10px] font-black text-white hover:bg-indigo-700 disabled:opacity-40"
          >
            {playingMode === 'offset' ? <Square size={10} /> : <Play size={10} />}
            {playingMode === 'offset' ? t.stop : t.playOffset}
          </button>
          <button
            type="button"
            disabled={!isModified}
            onClick={() => onChange({ ...originalEntry })}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] font-black text-slate-600 hover:bg-slate-50 disabled:opacity-40"
          >
            <RotateCcw size={10} /> {t.reset}
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label={t.close}
              className="rounded-md p-1 text-slate-400 hover:bg-white hover:text-slate-700"
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      {decodeErr ? (
        <p className="rounded-lg bg-rose-50 px-3 py-2 text-[11px] font-bold text-rose-600">{decodeErr}</p>
      ) : (
        <div
          ref={svgWrapRef}
          className="relative select-none touch-none overflow-hidden rounded-lg border border-slate-300 bg-slate-50"
          style={{ height: `${CANVAS_H}px` }}
        >
          <canvas ref={canvasRef} className="block h-full w-full" />
          {(['offset', 'overlap', 'preutter', 'consonant', 'cutoff'] as HandleId[]).map((id, idx) => {
            const left = pct(absPositions[id]);
            const tagTop = idx % 2 === 0 ? 4 : 22;
            const shortLabel = id === 'offset' ? 'OFF' : id === 'overlap' ? 'OVL' : id === 'preutter' ? 'PRE' : id === 'consonant' ? 'CON' : 'CUT';
            return (
              <button
                key={id}
                type="button"
                data-testid={`oto-handle-${id}`}
                onPointerDown={e => {
                  e.preventDefault();
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                  setDragging(id);
                }}
                title={`${handleFields.find(f => f.id === id)?.label ?? id}`}
                className="group absolute top-0 bottom-0 -ml-2 w-4 cursor-ew-resize bg-transparent focus:outline-none"
                style={{ left }}
              >
                <span
                  className="pointer-events-none absolute left-1/2 -translate-x-1/2 rounded px-1 py-0.5 text-[8px] font-black text-white shadow-sm"
                  style={{ top: `${tagTop}px`, backgroundColor: HANDLE_COLORS[id] }}
                >
                  {shortLabel}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        {handleFields.map(f => (
          <label key={f.id} className="space-y-0.5">
            <span className="flex items-center gap-1 text-[10px] font-black text-slate-600">
              <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: HANDLE_COLORS[f.id] }} />
              {f.label}
            </span>
            <input
              type="number"
              step={0.5}
              value={f.value}
              onChange={e => {
                const n = Number(e.target.value);
                if (Number.isFinite(n)) f.onNum(n);
              }}
              className="w-full rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] font-bold text-slate-700 outline-none focus:border-indigo-400"
            />
          </label>
        ))}
      </div>
      <p className="text-[10px] font-bold text-slate-400">{t.cutoffNote} · {durationMs.toFixed(1)} ms</p>
    </div>
  );
};

export default OtoWaveformTuner;
