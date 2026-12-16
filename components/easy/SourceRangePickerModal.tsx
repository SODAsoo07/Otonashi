import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Play, Scissors, Square, X } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import { otoCutoffEndMs, parseOtoIni } from '../../packages/engine-renderer/src/voicebank/otoParser';

interface SourceRangePickerModalProps {
  audioContext: AudioContext;
  monitorGainValue?: number;
  title: string;
  fileName: string;
  buffer: AudioBuffer;
  /** 'vowel' snaps pasted oto lines to vowel (consonant..cutoff); 'consonant' snaps to (offset..preutterance). */
  kind: 'vowel' | 'consonant';
  onApply: (trimmed: { name: string; samples: Float32Array; sampleRate: number }) => void;
  onClose: () => void;
}

const TEXT = {
  ko: {
    subtitle: '파형 위에서 드래그하거나 숫자를 입력해 사용할 구간을 직접 고를 수 있습니다.',
    startMs: '시작 (ms)',
    endMs: '끝 (ms)',
    lengthMs: '선택 길이',
    otoLabel: 'OTO 라인으로 자동 맞추기 (선택)',
    otoPlaceholder: '예: a.wav=あ,100,60,-400,10,5',
    otoApply: '구간 적용',
    otoInvalid: '유효한 oto.ini 줄을 찾지 못했습니다.',
    preview: '선택 구간 듣기',
    stop: '정지',
    apply: '이 구간 적용',
    cancel: '취소',
  },
  en: {
    subtitle: 'Drag handles on the waveform or enter exact milliseconds to pick the segment to use.',
    startMs: 'Start (ms)',
    endMs: 'End (ms)',
    lengthMs: 'Selection',
    otoLabel: 'Snap from an oto.ini line (optional)',
    otoPlaceholder: 'e.g. a.wav=a,100,60,-400,10,5',
    otoApply: 'Snap',
    otoInvalid: 'No valid oto.ini entry found.',
    preview: 'Preview selection',
    stop: 'Stop',
    apply: 'Apply range',
    cancel: 'Cancel',
  },
  ja: {
    subtitle: '波形上でドラッグするかミリ秒を入力して、使用する区間を手動で指定できます。',
    startMs: '開始 (ms)',
    endMs: '終了 (ms)',
    lengthMs: '選択長',
    otoLabel: 'oto.ini の行から自動設定 (任意)',
    otoPlaceholder: '例: a.wav=あ,100,60,-400,10,5',
    otoApply: '反映',
    otoInvalid: '有効な oto.ini の行が見つかりませんでした。',
    preview: '選択区間を試聴',
    stop: '停止',
    apply: 'この区間を適用',
    cancel: 'キャンセル',
  },
} as const;

const monoFromBuffer = (buffer: AudioBuffer): Float32Array => {
  const out = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i] += d[i] / buffer.numberOfChannels;
  }
  return out;
};

const SourceRangePickerModal: React.FC<SourceRangePickerModalProps> = ({
  audioContext,
  monitorGainValue = 1,
  title,
  fileName,
  buffer,
  kind,
  onApply,
  onClose,
}) => {
  const { language } = useLanguage();
  const t = TEXT[language];
  const sr = buffer.sampleRate;
  const durationMs = Math.max(10, Math.round((buffer.length / sr) * 1000));
  const mono = useMemo(() => monoFromBuffer(buffer), [buffer]);

  const [startMs, setStartMs] = useState(0);
  const [endMs, setEndMs] = useState(durationMs);
  const [otoLineText, setOtoLineText] = useState('');
  const [otoError, setOtoError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragModeRef = useRef<'start' | 'end' | 'range' | null>(null);
  const srcRef = useRef<AudioBufferSourceNode | null>(null);

  const stopPreview = useCallback(() => {
    if (srcRef.current) {
      try { srcRef.current.stop(); } catch { /* already stopped */ }
      srcRef.current = null;
    }
    setPlaying(false);
  }, []);

  useEffect(() => () => stopPreview(), [stopPreview]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Draw waveform + shaded active selection + start/end handles
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, w, h);

    const x0 = Math.round((startMs / durationMs) * w);
    const x1 = Math.round((endMs / durationMs) * w);

    // Highlight selected window
    ctx.fillStyle = 'rgba(99, 102, 241, 0.14)';
    ctx.fillRect(x0, 0, Math.max(2, x1 - x0), h);

    // Center line
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    // Waveform peaks per pixel column
    const samplesPerPx = Math.max(1, mono.length / w);
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x < w; x++) {
      const s0 = Math.floor(x * samplesPerPx);
      const s1 = Math.min(mono.length, Math.max(s0 + 1, Math.floor((x + 1) * samplesPerPx)));
      let minV = 0;
      let maxV = 0;
      for (let i = s0; i < s1; i++) {
        const v = mono[i];
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
      const yTop = h / 2 - maxV * (h * 0.44);
      const yBot = h / 2 - minV * (h * 0.44);
      ctx.moveTo(x + 0.5, yTop);
      ctx.lineTo(x + 0.5, yBot);
    }
    ctx.stroke();

    // Start handle (indigo) & End handle (rose)
    ctx.strokeStyle = '#4f46e5';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x0 + 0.5, 0);
    ctx.lineTo(x0 + 0.5, h);
    ctx.stroke();

    ctx.strokeStyle = '#e11d48';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x1 + 0.5, 0);
    ctx.lineTo(x1 + 0.5, h);
    ctx.stroke();
  }, [mono, startMs, endMs, durationMs]);

  const msFromClientX = (clientX: number): number => {
    const canvas = canvasRef.current;
    if (!canvas) return 0;
    const rect = canvas.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return Math.round(frac * durationMs);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const ms = msFromClientX(e.clientX);
    const dStart = Math.abs(ms - startMs);
    const dEnd = Math.abs(ms - endMs);
    const grabTol = Math.max(15, durationMs * 0.04);
    if (dStart <= grabTol && dStart <= dEnd) {
      dragModeRef.current = 'start';
    } else if (dEnd <= grabTol) {
      dragModeRef.current = 'end';
    } else {
      dragModeRef.current = 'range';
      setStartMs(ms);
      setEndMs(Math.min(durationMs, ms + 20));
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragModeRef.current) return;
    const ms = msFromClientX(e.clientX);
    if (dragModeRef.current === 'start') {
      setStartMs(Math.max(0, Math.min(endMs - 20, ms)));
    } else if (dragModeRef.current === 'end' || dragModeRef.current === 'range') {
      setEndMs(Math.min(durationMs, Math.max(startMs + 20, ms)));
    }
  };

  const onPointerUp = () => {
    dragModeRef.current = null;
  };

  const applyOtoSnap = () => {
    const entries = parseOtoIni(otoLineText);
    if (entries.length === 0) {
      setOtoError(t.otoInvalid);
      return;
    }
    setOtoError(null);
    const entry = entries[0];
    if (kind === 'consonant') {
      const s = Math.max(0, Math.round(entry.offsetMs));
      const e = Math.min(durationMs, Math.round(entry.offsetMs + Math.max(25, entry.preutterMs + 5)));
      setStartMs(Math.min(s, Math.max(0, e - 20)));
      setEndMs(Math.max(s + 20, e));
    } else {
      const s = Math.max(0, Math.round(
        entry.consonantMs > 0
          ? Math.max(entry.offsetMs + entry.consonantMs, entry.offsetMs + entry.preutterMs)
          : entry.offsetMs,
      ));
      const cutEnd = Math.round(otoCutoffEndMs(entry, durationMs));
      const e = Math.min(durationMs, Math.max(s + 40, cutEnd));
      setStartMs(Math.min(s, Math.max(0, durationMs - 40)));
      setEndMs(e);
    }
  };

  const handlePreview = async () => {
    if (playing) { stopPreview(); return; }
    if (audioContext.state === 'suspended') await audioContext.resume();
    const s0 = Math.max(0, Math.min(mono.length - 1, Math.round((startMs / 1000) * sr)));
    const s1 = Math.max(s0 + 1, Math.min(mono.length, Math.round((endMs / 1000) * sr)));
    const slice = mono.slice(s0, s1);
    const audioBuf = audioContext.createBuffer(1, slice.length, sr);
    audioBuf.copyToChannel(slice, 0);
    const src = audioContext.createBufferSource();
    src.buffer = audioBuf;
    const g = audioContext.createGain();
    g.gain.value = monitorGainValue;
    src.connect(g);
    g.connect(audioContext.destination);
    src.onended = () => { if (srcRef.current === src) { srcRef.current = null; setPlaying(false); } };
    src.start();
    srcRef.current = src;
    setPlaying(true);
  };

  const handleApply = () => {
    stopPreview();
    const s0 = Math.max(0, Math.min(mono.length - 1, Math.round((startMs / 1000) * sr)));
    const s1 = Math.max(s0 + 1, Math.min(mono.length, Math.round((endMs / 1000) * sr)));
    const slice = mono.slice(s0, s1);
    const fade = Math.min(Math.round(0.004 * sr), Math.floor(slice.length / 4));
    for (let i = 0; i < fade; i++) {
      const w = i / fade;
      slice[i] *= w;
      slice[slice.length - 1 - i] *= w;
    }
    const base = fileName.replace(/\.wav$/i, '');
    onApply({ name: `${base}_${startMs}-${endMs}ms.wav`, samples: slice, sampleRate: sr });
    onClose();
  };

  return (
    <div
      data-testid="easy-range-picker-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-4">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-black text-slate-800">
              <Scissors size={16} className="text-indigo-500" /> {title} · <span className="font-mono text-xs text-slate-500">{fileName}</span>
            </h3>
            <p className="mt-1 text-[11px] font-bold text-slate-500">{t.subtitle}</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700">
            <X size={16} />
          </button>
        </div>

        <div className="space-y-4 p-5">
          <div className="overflow-hidden rounded-xl border border-slate-200">
            <canvas
              ref={canvasRef}
              width={640}
              height={130}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              className="block h-32 w-full cursor-ew-resize touch-none select-none"
            />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <label className="block space-y-1">
              <span className="text-[10px] font-black text-indigo-600">{t.startMs}</span>
              <input
                type="number"
                min={0}
                max={Math.max(0, endMs - 20)}
                value={startMs}
                onChange={e => setStartMs(Math.max(0, Math.min(endMs - 20, Number(e.target.value) || 0)))}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs font-bold text-slate-800"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[10px] font-black text-rose-600">{t.endMs}</span>
              <input
                type="number"
                min={Math.min(durationMs, startMs + 20)}
                max={durationMs}
                value={endMs}
                onChange={e => setEndMs(Math.min(durationMs, Math.max(startMs + 20, Number(e.target.value) || durationMs)))}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs font-bold text-slate-800"
              />
            </label>
            <div className="flex flex-col justify-end rounded-lg bg-slate-50 px-3 py-1.5">
              <span className="text-[10px] font-bold text-slate-400">{t.lengthMs}</span>
              <span className="font-mono text-xs font-black text-slate-700">{Math.max(0, endMs - startMs)} ms</span>
            </div>
          </div>

          <div className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <span className="text-[10px] font-black text-slate-500">{t.otoLabel}</span>
            <div className="flex gap-2">
              <input
                type="text"
                value={otoLineText}
                onChange={e => setOtoLineText(e.target.value)}
                placeholder={t.otoPlaceholder}
                className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-[11px] font-bold text-slate-700"
              />
              <button
                type="button"
                onClick={applyOtoSnap}
                className="shrink-0 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-[11px] font-black text-indigo-700 hover:bg-indigo-100"
              >
                {t.otoApply}
              </button>
            </div>
            {otoError && <p className="text-[10px] font-bold text-rose-600">{otoError}</p>}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <button
            type="button"
            onClick={() => void handlePreview()}
            className="flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-black text-slate-700 hover:bg-slate-100"
          >
            {playing ? <Square size={12} className="text-rose-500" /> : <Play size={12} className="text-indigo-500" />}
            {playing ? t.stop : t.preview}
          </button>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-black text-slate-600 hover:bg-slate-100">
              {t.cancel}
            </button>
            <button type="button" data-testid="easy-range-picker-apply" onClick={handleApply} className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-black text-white shadow-sm hover:bg-indigo-700">
              {t.apply}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default SourceRangePickerModal;
