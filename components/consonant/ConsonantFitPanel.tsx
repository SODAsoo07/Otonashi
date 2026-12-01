import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, FlaskConical, Play, Upload } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import { AudioFile } from '../../types';
import {
  MEASURE_BANDS,
  fitConsonant,
  measureCv,
  sanitizePresetPack,
  spliceOntoReference,
  type ConsonantMeasurement,
  type ConsonantPresetPack,
  type ConsonantSpec,
  type FitResult,
  type JapaneseVowel,
  type SpectrumFeatures,
} from '../../packages/engine-renderer/src/consonant';
import { JAPANESE_TANDOKU, type TandokuEntry } from '../../packages/engine-renderer/src/voicebank/japanese';

/**
 * M3 "fit from recordings": measure recorded CVs of one consonant (か, き, く ... from the
 * user's own standalone voicebank), fit the segment model to them, compare A/B, apply.
 * Fitted consonants can be exported as a preset pack (JSON) and imported again.
 */
interface ConsonantFitPanelProps {
  audioContext: AudioContext;
  files: AudioFile[];
  consonantId: string;
  /** The spec being edited (edit or preset); fitting starts from it. */
  spec: ConsonantSpec;
  /** All consonants edited in this session, for the pack export. */
  edits: Record<string, ConsonantSpec>;
  monitorGainValue: number;
  onApply: (spec: ConsonantSpec) => void;
  onImport: (specs: ConsonantSpec[]) => void;
  onBeforePlay: () => void;
}

const VOWELS: JapaneseVowel[] = ['a', 'i', 'u', 'e', 'o'];

/** The standalone mora a file name stands for: か.wav, _か.wav, ka.wav, ka_2.wav ... */
export function detectMora(fileName: string): TandokuEntry | null {
  const stem = fileName.replace(/\.[^.]+$/, '');
  const kana = stem.replace(/[^぀-ゟ]/g, '');
  const byAlias = JAPANESE_TANDOKU.find(e => e.alias === kana);
  if (kana && byAlias) return byAlias;
  const roman = stem.toLowerCase().replace(/[^a-z]/g, '');
  return JAPANESE_TANDOKU.find(e => e.roman === roman) ?? null;
}

function monoOf(buffer: AudioBuffer): Float32Array {
  const out = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i] += ch[i] / buffer.numberOfChannels;
  }
  return out;
}

interface Measured {
  fileId: string;
  name: string;
  vowel: JapaneseVowel;
  measurement: ConsonantMeasurement;
}

const TEXT = {
  ko: {
    title: '녹음에서 맞추기',
    hint: (id: string) => `「${id}」 자음이 들어간 단독음 녹음(예: か·き·く.wav)을 보관함에 넣고 골라 주세요. 길이·세기는 녹음에서 읽고, 스펙트럼은 탐색해서 맞춥니다.`,
    noFiles: '보관함에 녹음이 없습니다.',
    vowel: '모음',
    run: '측정하고 맞추기',
    running: '맞추는 중...',
    needRefs: '녹음을 하나 이상 고르세요.',
    cost: (a: string, b: string) => `차이 ${a} → ${b}`,
    measured: (noise: number, level: number, f0: number | null) => `자음 ${noise.toFixed(0)} ms · 모음 대비 ${level.toFixed(1)} dB · F0 ${f0 ? f0.toFixed(0) : '-'} Hz`,
    playA: 'A 원본',
    playB: 'B 생성 자음',
    apply: '이 값 적용',
    applied: '적용했습니다. 세그먼트 값이 바뀌었습니다.',
    legendRef: '녹음',
    legendBefore: '현재 값',
    legendFit: '맞춘 값',
    packExport: '프리셋 팩 내보내기',
    packImport: '프리셋 팩 불러오기',
    packEmpty: '내보낼 수정된 자음이 없습니다.',
    packBad: '프리셋 팩 파일이 아닙니다.',
    packLoaded: (n: number) => `자음 ${n}개를 불러왔습니다.`,
    failed: '측정에 실패했습니다. 앞뒤 무음과 모음이 있는 단독음 녹음인지 확인해 주세요.',
  },
  en: {
    title: 'Fit from recordings',
    hint: (id: string) => `Add standalone recordings that contain "${id}" (e.g. ka, ki, ku .wav) to the rack and select them. Lengths and levels are read from them; the spectrum is searched.`,
    noFiles: 'The rack has no recordings.',
    vowel: 'Vowel',
    run: 'Measure and fit',
    running: 'Fitting...',
    needRefs: 'Select at least one recording.',
    cost: (a: string, b: string) => `distance ${a} → ${b}`,
    measured: (noise: number, level: number, f0: number | null) => `consonant ${noise.toFixed(0)} ms · ${level.toFixed(1)} dB re vowel · F0 ${f0 ? f0.toFixed(0) : '-'} Hz`,
    playA: 'A original',
    playB: 'B generated',
    apply: 'Apply these values',
    applied: 'Applied. The segment values changed.',
    legendRef: 'recording',
    legendBefore: 'current',
    legendFit: 'fitted',
    packExport: 'Export preset pack',
    packImport: 'Import preset pack',
    packEmpty: 'No edited consonants to export.',
    packBad: 'Not a preset pack file.',
    packLoaded: (n: number) => `Loaded ${n} consonant(s).`,
    failed: 'Measuring failed. Use a standalone recording with silence around it and a vowel.',
  },
  ja: {
    title: '録音から合わせる',
    hint: (id: string) => `「${id}」を含む単独音の録音（例: か・き・く.wav）をラックに入れて選んでください。長さ・音量は録音から読み、スペクトルは探索で合わせます。`,
    noFiles: 'ラックに録音がありません。',
    vowel: '母音',
    run: '測定して合わせる',
    running: '合わせています...',
    needRefs: '録音を1つ以上選んでください。',
    cost: (a: string, b: string) => `差 ${a} → ${b}`,
    measured: (noise: number, level: number, f0: number | null) => `子音 ${noise.toFixed(0)} ms · 母音比 ${level.toFixed(1)} dB · F0 ${f0 ? f0.toFixed(0) : '-'} Hz`,
    playA: 'A 元の録音',
    playB: 'B 生成子音',
    apply: 'この値を適用',
    applied: '適用しました。セグメントの値が変わりました。',
    legendRef: '録音',
    legendBefore: '現在の値',
    legendFit: '合わせた値',
    packExport: 'プリセットパックを書き出す',
    packImport: 'プリセットパックを読み込む',
    packEmpty: '書き出す編集済みの子音がありません。',
    packBad: 'プリセットパックのファイルではありません。',
    packLoaded: (n: number) => `子音を${n}個読み込みました。`,
    failed: '測定に失敗しました。前後に無音があり、母音を含む単独音の録音か確認してください。',
  },
};

const W = 300;
const H = 120;
const PAD = 4;
/** Points sit at band index (bands are not evenly wide), so axis labels use the same mapping. */
const bandX = (i: number) => PAD + (i / (MEASURE_BANDS.length - 1)) * (W - PAD * 2);
const dbY = (db: number) => PAD + (Math.min(0, Math.max(-60, db)) / -60) * (H - PAD * 2);
function bandPath(f: SpectrumFeatures): string {
  return f.bandsDb.map((db, i) => `${i === 0 ? 'M' : 'L'}${bandX(i).toFixed(1)},${dbY(db).toFixed(1)}`).join(' ');
}
/** Band centres to label: 250 Hz, 1.75k, 4.5k, 9.5k. */
const AXIS_LABELS = [0, 3, 6, 9].map(i => {
  const [lo, hi] = MEASURE_BANDS[i];
  const c = (lo + hi) / 2;
  return { i, label: c < 1000 ? `${c}` : `${(c / 1000).toFixed(c % 1000 ? 1 : 0)}k` };
});

const ConsonantFitPanel: React.FC<ConsonantFitPanelProps> = ({ audioContext, files, consonantId, spec, edits, monitorGainValue, onApply, onImport, onBeforePlay }) => {
  const { language } = useLanguage();
  const text = TEXT[language];
  const detected = useMemo(() => Object.fromEntries(files.map(f => [f.id, detectMora(f.name)])), [files]);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [vowels, setVowels] = useState<Record<string, JapaneseVowel>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [result, setResult] = useState<{ fit: FitResult; refs: Measured[] } | null>(null);
  const [shown, setShown] = useState(0);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const importRef = useRef<HTMLInputElement>(null);

  // A new consonant: preselect the recordings whose names say they contain it.
  useEffect(() => {
    setSelected(Object.fromEntries(files.map(f => [f.id, detected[f.id]?.consonant === consonantId])));
    setResult(null);
    setMessage(null);
    setShown(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [consonantId]);

  const vowelOf = (f: AudioFile): JapaneseVowel => vowels[f.id] ?? detected[f.id]?.vowel ?? 'a';

  const run = () => {
    const chosen = files.filter(f => selected[f.id]);
    if (!chosen.length) { setMessage(text.needRefs); return; }
    setBusy(true);
    setMessage(null);
    // Let the "fitting" state paint before the synchronous search.
    window.setTimeout(() => {
      try {
        const refs: Measured[] = chosen.map(f => ({
          fileId: f.id,
          name: f.name,
          vowel: vowelOf(f),
          measurement: measureCv(monoOf(f.buffer), f.buffer.sampleRate, spec.family),
        }));
        const fit = fitConsonant(spec, refs.map(r => ({ measurement: r.measurement, vowel: r.vowel })), { seed: 1 });
        setResult({ fit, refs });
        setShown(0);
      } catch (e) {
        console.error(e);
        setMessage(text.failed);
        setResult(null);
      } finally {
        setBusy(false);
      }
    }, 30);
  };

  const stopPlayback = () => {
    if (sourceRef.current) {
      try { sourceRef.current.stop(); } catch { /* already stopped */ }
      sourceRef.current = null;
    }
  };
  useEffect(() => stopPlayback, []);

  const playSamples = (samples: Float32Array, sampleRate: number) => {
    onBeforePlay();
    stopPlayback();
    const buffer = audioContext.createBuffer(1, samples.length, sampleRate);
    buffer.copyToChannel(samples, 0);
    const src = audioContext.createBufferSource();
    src.buffer = buffer;
    const gain = audioContext.createGain();
    gain.gain.value = monitorGainValue;
    src.connect(gain);
    gain.connect(audioContext.destination);
    src.start();
    sourceRef.current = src;
  };

  /** Onset - 50 ms to vowel start + 350 ms: enough to hear the consonant into the vowel. */
  const windowOf = (m: ConsonantMeasurement) => {
    const sr = m.sampleRate;
    return [Math.max(0, m.segmentation.onset - Math.round(0.05 * sr)), Math.min(m.samples.length, m.segmentation.vowelStart + Math.round(0.35 * sr))];
  };
  const playA = (r: Measured) => {
    const [a, b] = windowOf(r.measurement);
    playSamples(r.measurement.samples.slice(a, b), r.measurement.sampleRate);
  };
  const playB = (r: Measured) => {
    if (!result) return;
    const spliced = spliceOntoReference(result.fit.spec, r.measurement, r.vowel, 1);
    const lead = spliced.length - r.measurement.samples.length;
    const [a, b] = windowOf(r.measurement);
    playSamples(spliced.slice(a, b + lead), r.measurement.sampleRate);
  };

  const exportPack = () => {
    const consonants = Object.values(edits) as ConsonantSpec[];
    if (!consonants.length) { setMessage(text.packEmpty); return; }
    const pack: ConsonantPresetPack = { schema: 'otonashi-consonant-presets-1', source: `otonashi ${new Date().toISOString().slice(0, 10)}`, consonants };
    const url = URL.createObjectURL(new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'otonashi-consonant-presets.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const importPack = async (file: File) => {
    try {
      const pack = sanitizePresetPack(JSON.parse(await file.text()));
      if (!pack) { setMessage(text.packBad); return; }
      onImport(pack.consonants);
      setMessage(text.packLoaded(pack.consonants.length));
    } catch {
      setMessage(text.packBad);
    }
  };

  const comparison = result?.fit.comparisons[shown];
  const ref = result?.refs[shown];

  return (
    <div data-testid="consonant-fit-panel" className="space-y-3 rounded-2xl border border-teal-200 bg-teal-50/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-xs font-black text-teal-800"><FlaskConical size={14} /> {text.title}</span>
        <span className="flex gap-1.5">
          <button data-testid="consonant-pack-export" onClick={exportPack} className="flex items-center gap-1 rounded-md border border-teal-200 bg-white px-2 py-1 text-[10px] font-black text-teal-700"><Download size={11} /> {text.packExport}</button>
          <button data-testid="consonant-pack-import" onClick={() => importRef.current?.click()} className="flex items-center gap-1 rounded-md border border-teal-200 bg-white px-2 py-1 text-[10px] font-black text-teal-700"><Upload size={11} /> {text.packImport}</button>
          <input ref={importRef} type="file" accept=".json,application/json" className="hidden" data-testid="consonant-pack-file" onChange={e => { const f = e.target.files?.[0]; if (f) void importPack(f); e.target.value = ''; }} />
        </span>
      </div>
      <p className="text-[11px] font-bold leading-snug text-teal-900/70">{text.hint(consonantId)}</p>

      {files.length === 0 ? (
        <p className="text-[11px] font-bold text-slate-400">{text.noFiles}</p>
      ) : (
        <div className="max-h-40 space-y-1 overflow-y-auto pr-1 custom-scrollbar">
          {files.map(f => (
            <label key={f.id} className="flex items-center gap-2 rounded-lg bg-white px-2 py-1 text-[11px] font-bold text-slate-700">
              <input type="checkbox" data-testid={`consonant-fit-ref-${f.name}`} checked={!!selected[f.id]} onChange={e => setSelected(prev => ({ ...prev, [f.id]: e.target.checked }))} />
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              {detected[f.id] && <span className="text-[10px] text-teal-600">{detected[f.id]!.alias}</span>}
              <select value={vowelOf(f)} onChange={e => setVowels(prev => ({ ...prev, [f.id]: e.target.value as JapaneseVowel }))} aria-label={text.vowel} className="rounded border border-slate-200 px-1 text-[10px]">
                {VOWELS.map(v => <option key={v} value={v}>{v}</option>)}
              </select>
            </label>
          ))}
        </div>
      )}

      <button data-testid="consonant-fit-run" onClick={run} disabled={busy || files.length === 0} className="w-full rounded-xl bg-teal-600 py-2 text-xs font-black text-white hover:bg-teal-700 disabled:opacity-50">
        {busy ? text.running : text.run}
      </button>
      {message && <p data-testid="consonant-fit-message" className="text-[11px] font-bold text-teal-800">{message}</p>}

      {result && comparison && ref && (
        <div data-testid="consonant-fit-result" className="space-y-2 rounded-xl border border-teal-100 bg-white p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-black text-slate-600">
            <span data-testid="consonant-fit-cost">{text.cost(result.fit.initialCost.toFixed(1), result.fit.cost.toFixed(1))}</span>
            {result.refs.length > 1 && (
              <span className="flex gap-1">
                {result.refs.map((r, i) => (
                  <button key={r.fileId} onClick={() => setShown(i)} className={`rounded px-1.5 py-0.5 text-[10px] ${i === shown ? 'bg-teal-600 text-white' : 'bg-slate-100 text-slate-600'}`}>{detected[r.fileId]?.alias ?? r.vowel}</button>
                ))}
              </span>
            )}
          </div>
          <p className="text-[10px] font-bold text-slate-500">{text.measured(ref.measurement.noiseMs, ref.measurement.levelDb, ref.measurement.f0)}</p>
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-28 w-full rounded-lg bg-slate-900" data-testid="consonant-fit-spectrum">
            {[-20, -40].map(db => <line key={db} x1={0} x2={W} y1={dbY(db)} y2={dbY(db)} stroke="#334155" strokeWidth="1" />)}
            <path d={bandPath(comparison.reference)} fill="none" stroke="#e2e8f0" strokeWidth="2" />
            <path d={bandPath(comparison.initial)} fill="none" stroke="#f59e0b" strokeWidth="1.5" strokeDasharray="4 3" />
            <path d={bandPath(comparison.fitted)} fill="none" stroke="#2dd4bf" strokeWidth="2" />
          </svg>
          <div className="relative h-3 text-[9px] font-bold text-slate-400">
            {AXIS_LABELS.map(({ i, label }, k) => (
              k === AXIS_LABELS.length - 1
                ? <span key={i} className="absolute right-0">{label} Hz</span>
                : <span key={i} className={`absolute ${k === 0 ? '' : '-translate-x-1/2'}`} style={{ left: `${(bandX(i) / W) * 100}%` }}>{label}</span>
            ))}
          </div>
          <div className="flex gap-3 text-[10px] font-black">
            <span className="text-slate-500">— {text.legendRef}</span>
            <span className="text-amber-500">-- {text.legendBefore}</span>
            <span className="text-teal-500">— {text.legendFit}</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button data-testid="consonant-fit-play-a" onClick={() => playA(ref)} className="flex items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white py-1.5 text-[11px] font-black text-slate-700"><Play size={11} /> {text.playA}</button>
            <button data-testid="consonant-fit-play-b" onClick={() => playB(ref)} className="flex items-center justify-center gap-1 rounded-lg border border-teal-300 bg-teal-50 py-1.5 text-[11px] font-black text-teal-700"><Play size={11} /> {text.playB}</button>
          </div>
          <button
            data-testid="consonant-fit-apply"
            onClick={() => { onApply(result.fit.spec); setMessage(text.applied); }}
            className="w-full rounded-lg bg-indigo-600 py-1.5 text-[11px] font-black text-white"
          >
            {text.apply}
          </button>
        </div>
      )}
    </div>
  );
};

export default ConsonantFitPanel;
