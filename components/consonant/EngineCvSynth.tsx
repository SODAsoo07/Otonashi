import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Combine, Dices, Download, Play, Save, Square } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import { AudioFile } from '../../types';
import { AudioUtils } from '../../utils/audioUtils';
import { JAPANESE_CONSONANTS, type ConsonantSpec, type JapaneseVowel } from '../../packages/engine-renderer/src/consonant';
import {
  CONSONANT_PLACES,
  placeOfConsonant,
  prepareConsonantClip,
  prepareTandoku,
  renderCvSynth,
  cvSynthTandokuSettings,
  type ConsonantPlace,
  type CvSynthResult,
  type CvSynthSettings,
  type MonoSource,
  type PreparedTandoku,
} from '../../packages/engine-renderer/src/voicebank';
import { randomSeed } from '../../packages/engine-renderer/src/random';
import { useConsonantWorkbench } from './workbench';

interface EngineCvSynthProps {
  audioContext: AudioContext;
  files: AudioFile[];
  onAddToRack: (buffer: AudioBuffer, name: string) => void;
  isActive: boolean;
  monitorGainValue?: number;
  /** The mode switch (engine / manual mix), drawn in this screen's header. */
  modeSwitch: React.ReactNode;
}

const VOWELS: JapaneseVowel[] = ['a', 'i', 'u', 'e', 'o'];
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const PITCHES = Array.from({ length: 37 }, (_, k) => {
  const midi = 48 + k; // C3 .. C6
  return { label: `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`, hz: Math.round(440 * Math.pow(2, (midi - 69) / 12) * 100) / 100 };
});
const STORE_KEY = 'otonashi-cv-engine-v1';

/** What fills the consonant slot: 'none', 'preset:<id>', 'custom:<id>' or 'file:<rack file id>'. */
type ConsonantChoice = string;

interface EngineState {
  vowelFileId: string;
  noiseFileId: string;
  consonant: ConsonantChoice;
  place: ConsonantPlace;
  vowel: JapaneseVowel;
  targetHz: number;
  level: number;
  /** null = follows the vowel strength (5 - level). */
  material: number | null;
  formantScale: number;
  consonantLength: number;
  consonantGainDb: number;
  transitionScale: number;
  joinMs: number;
  vowelMs: number;
  vowelMode: 'loop' | 'stretch';
  seed: number;
}

const DEFAULTS: EngineState = {
  vowelFileId: '', noiseFileId: '', consonant: 'preset:k', place: 'auto', vowel: 'a', targetHz: 261.63,
  level: 3, material: null, formantScale: 1, consonantLength: 1, consonantGainDb: 0, transitionScale: 1,
  joinMs: 20, vowelMs: 500, vowelMode: 'loop', seed: 1,
};

function loadState(): EngineState {
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    if (!raw) return { ...DEFAULTS, seed: randomSeed() };
    const v = JSON.parse(raw) as Partial<EngineState>;
    const s = { ...DEFAULTS, ...v };
    return { ...s, vowel: VOWELS.includes(s.vowel) ? s.vowel : 'a', place: CONSONANT_PLACES.includes(s.place) ? s.place : 'auto' };
  } catch {
    return { ...DEFAULTS, seed: randomSeed() };
  }
}

const monoOf = (buffer: AudioBuffer): MonoSource => {
  const out = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i] += d[i] / buffer.numberOfChannels;
  }
  return { samples: out, sampleRate: buffer.sampleRate };
};

const TEXT = {
  ko: {
    title: '자음-모음 합성기',
    hint: '모음 파일과 자음(생성기 자음 또는 아무 녹음 파일)을 간편 모드 엔진으로 이어 붙입니다. 모음은 목표 음높이로 옮겨지고, 자음 위치에서 모음 포먼트로 넘어가며, 자음 크기와 길이가 맞춰집니다.',
    vowelFile: '모음 파일',
    pickFile: '파일 선택',
    consonant: '자음',
    noConsonant: '없음 (모음만)',
    presets: '생성기 프리셋',
    customs: '생성기 커스텀 자음',
    recordings: '녹음 파일 (그대로 이어 붙임)',
    edited: '수정됨',
    noiseFile: '자음 잡음 소스',
    noiseAuto: '소재로 물들인 잡음',
    place: '조음 위치 (모음 전이)',
    places: { auto: '자동', labial: '양순 (p·b·m)', alveolar: '치경 (t·d·n·s)', velar: '연구개 (k·g)', palatal: '경구개 (sh·j·y)', none: '없음 (전이 없음)' } as Record<ConsonantPlace, string>,
    autoIs: (p: string) => `자동: ${p}`,
    vowel: '모음',
    pitch: '목표 음높이',
    level: '모음 강도',
    material: '소재 강도',
    materialAuto: '자동',
    gender: '성별 (포먼트)',
    cLength: '자음 길이',
    cGain: '자음 세기',
    transition: '전이 길이',
    join: '이음새 겹침',
    vowelMs: '모음 길이',
    vowelMode: '모음 늘리기',
    loop: '반복',
    stretch: '통째로 늘리기',
    reroll: '다시 뽑기',
    play: '재생',
    stop: '정지',
    save: '보관함 저장',
    wav: 'WAV',
    needVowel: '보관함의 소리 파일을 모음 파일로 고르세요. 아무 소리나 됩니다(효과음, 녹음한 모음 등).',
    preparing: '모음 파일 분석 중…',
    noFile: '파일 없음',
    fileHint: '녹음 파일은 앞뒤 무음을 잘라 녹음된 그대로 씁니다. 크기는 모음 파일과의 원래 비율을 지키고, 자음 길이는 음높이를 유지한 채 늘립니다.',
  },
  en: {
    title: 'C-V Synth',
    hint: 'Joins a vowel file and a consonant (a generator consonant or any recording) with the easy-mode engine: the vowel is moved to the target pitch, its formants move out of the consonant\'s place, and the consonant\'s level and length are matched.',
    vowelFile: 'Vowel file',
    pickFile: 'Pick a file',
    consonant: 'Consonant',
    noConsonant: 'None (vowel only)',
    presets: 'Generator presets',
    customs: 'Generator custom consonants',
    recordings: 'Recordings (joined as they are)',
    edited: 'edited',
    noiseFile: 'Consonant noise source',
    noiseAuto: 'Noise tinted by the material',
    place: 'Place (vowel transition)',
    places: { auto: 'Auto', labial: 'Labial (p, b, m)', alveolar: 'Alveolar (t, d, n, s)', velar: 'Velar (k, g)', palatal: 'Palatal (sh, j, y)', none: 'None (no transition)' } as Record<ConsonantPlace, string>,
    autoIs: (p: string) => `Auto: ${p}`,
    vowel: 'Vowel',
    pitch: 'Target pitch',
    level: 'Vowel strength',
    material: 'Material strength',
    materialAuto: 'auto',
    gender: 'Gender (formants)',
    cLength: 'Consonant length',
    cGain: 'Consonant level',
    transition: 'Transition length',
    join: 'Join overlap',
    vowelMs: 'Vowel length',
    vowelMode: 'Vowel lengthening',
    loop: 'Loop',
    stretch: 'Stretch',
    reroll: 'Re-roll',
    play: 'Play',
    stop: 'Stop',
    save: 'Save to rack',
    wav: 'WAV',
    needVowel: 'Pick a rack file as the vowel file. Any sound works (an effect, a recorded vowel, ...).',
    preparing: 'Analysing the vowel file…',
    noFile: 'No files',
    fileHint: 'A recording is trimmed of silence and used as recorded. Its level keeps its original ratio to the vowel file; consonant length stretches it at the same pitch.',
  },
  ja: {
    title: '子音-母音シンセ',
    hint: '母音ファイルと子音 (生成器の子音、または任意の録音ファイル) を簡単モードのエンジンでつなぎます。母音は目標の音高に移され、子音の位置から母音のフォルマントへ移り、子音の大きさと長さが合わせられます。',
    vowelFile: '母音ファイル',
    pickFile: 'ファイルを選択',
    consonant: '子音',
    noConsonant: 'なし (母音のみ)',
    presets: '生成器のプリセット',
    customs: '生成器のカスタム子音',
    recordings: '録音ファイル (そのままつなぐ)',
    edited: '編集済み',
    noiseFile: '子音ノイズソース',
    noiseAuto: '素材で色付けしたノイズ',
    place: '調音位置 (母音の遷移)',
    places: { auto: '自動', labial: '両唇 (p・b・m)', alveolar: '歯茎 (t・d・n・s)', velar: '軟口蓋 (k・g)', palatal: '硬口蓋 (sh・j・y)', none: 'なし (遷移なし)' } as Record<ConsonantPlace, string>,
    autoIs: (p: string) => `自動: ${p}`,
    vowel: '母音',
    pitch: '目標の音高',
    level: '母音の強さ',
    material: '素材の強さ',
    materialAuto: '自動',
    gender: '性別 (フォルマント)',
    cLength: '子音の長さ',
    cGain: '子音の強さ',
    transition: '遷移の長さ',
    join: 'つなぎ目の重なり',
    vowelMs: '母音の長さ',
    vowelMode: '母音の伸ばし方',
    loop: 'ループ',
    stretch: '丸ごと伸ばす',
    reroll: '引き直し',
    play: '再生',
    stop: '停止',
    save: 'ラックに保存',
    wav: 'WAV',
    needVowel: 'ラックの音声ファイルを母音ファイルに選んでください。どんな音でも使えます (効果音、録音した母音など)。',
    preparing: '母音ファイルを解析中…',
    noFile: 'ファイルなし',
    fileHint: '録音ファイルは前後の無音を切り、録音のまま使います。大きさは母音ファイルとの元の比率を保ち、子音の長さは音高を保ったまま伸ばします。',
  },
} as const;

const Slider: React.FC<{ label: string; value: number; min: number; max: number; step: number; display: string; onChange: (v: number) => void; testId?: string }> = ({ label, value, min, max, step, display, onChange, testId }) => (
  <label className="block space-y-1">
    <span className="flex items-center justify-between text-[11px] font-black text-slate-500">
      {label}
      <span className="font-mono text-slate-700">{display}</span>
    </span>
    <input data-testid={testId} type="range" min={min} max={max} step={step} value={value} onChange={e => onChange(Number(e.target.value))} className="h-1.5 w-full appearance-none rounded-full bg-slate-200 accent-indigo-500" />
  </label>
);

const PHONEME_COLORS: Record<string, string> = { consonant: '#fb923c', vowel: '#38bdf8', 'moraic-nasal': '#a78bfa', rest: '#334155' };

const EngineCvSynth: React.FC<EngineCvSynthProps> = ({ audioContext, files, onAddToRack, isActive, monitorGainValue = 1, modeSwitch }) => {
  const { language } = useLanguage();
  const text = TEXT[language];
  const workbench = useConsonantWorkbench();
  const [state, setState] = useState<EngineState>(loadState);
  const set = (patch: Partial<EngineState>) => setState(prev => ({ ...prev, ...patch }));
  useEffect(() => {
    try { window.localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch { /* storage unavailable */ }
  }, [state]);

  const fileOf = (id: string) => (id ? files.find(f => f.id === id) : undefined);
  const vowelFile = fileOf(state.vowelFileId);
  const noiseFile = fileOf(state.noiseFileId);

  // The consonant in the slot.
  const [chosenKind, ref] = (() => {
    const k = state.consonant.indexOf(':');
    return k < 0 ? [state.consonant, ''] : [state.consonant.slice(0, k), state.consonant.slice(k + 1)];
  })();
  const spec: ConsonantSpec | null = chosenKind === 'preset'
    ? workbench.edits[ref] ?? JAPANESE_CONSONANTS.find(c => c.id === ref) ?? null
    : chosenKind === 'custom' ? workbench.customs.find(c => c.id === ref) ?? null : null;
  const clipFile = chosenKind === 'file' ? fileOf(ref) : undefined;
  // A consonant that is gone (a custom deleted, a file removed) leaves the vowel alone.
  const kind = spec || clipFile ? chosenKind : 'none';

  // Preparing the vowel file (pitch shift, analysis) is the slow part: only when it or the pitch changes.
  const [prepared, setPrepared] = useState<PreparedTandoku | null>(null);
  const [preparing, setPreparing] = useState(false);
  const vowelMono = useMemo(() => (vowelFile ? monoOf(vowelFile.buffer) : null), [vowelFile]);
  useEffect(() => {
    if (!vowelMono) { setPrepared(null); return; }
    setPreparing(true);
    const timer = window.setTimeout(() => {
      try {
        const settings = cvSynthTandokuSettings({ consonant: null, place: 'none', vowel: 'a', level: 3, targetHz: state.targetHz, seed: 1, vowelMs: 500 });
        setPrepared(prepareTandoku(vowelMono, noiseFile ? monoOf(noiseFile.buffer) : undefined, settings));
      } finally {
        setPreparing(false);
      }
    }, 30);
    return () => window.clearTimeout(timer);
  }, [vowelMono, noiseFile, state.targetHz]);

  const clip = useMemo(() => (clipFile && vowelMono ? prepareConsonantClip(monoOf(clipFile.buffer), vowelMono) : undefined), [clipFile, vowelMono]);

  const synthSettings: CvSynthSettings = {
    consonant: spec,
    consonantClip: clip,
    clipLabel: clipFile?.name.replace(/\.[^.]+$/, '').slice(0, 12),
    place: state.place,
    vowel: state.vowel,
    level: state.level,
    material: state.material ?? undefined,
    targetHz: state.targetHz,
    seed: state.seed,
    vowelMs: state.vowelMs,
    vowelMode: state.vowelMode,
    consonantLength: state.consonantLength,
    consonantGainDb: state.consonantGainDb,
    transitionScale: state.transitionScale,
    formantScale: state.formantScale,
    joinMs: state.joinMs,
  };
  // Rendering follows the controls a beat behind, so dragging a slider stays smooth.
  const [result, setResult] = useState<CvSynthResult | null>(null);
  const settingsKey = JSON.stringify({ ...synthSettings, consonantClip: clip ? `${state.consonant}:${clip.length}` : null });
  useEffect(() => {
    if (!prepared) { setResult(null); return; }
    const timer = window.setTimeout(() => setResult(renderCvSynth(prepared, synthSettings)), 40);
    return () => window.clearTimeout(timer);
  }, [prepared, settingsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Playback.
  const [isPlaying, setIsPlaying] = useState(false);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const toBuffer = useCallback((r: CvSynthResult) => {
    const b = audioContext.createBuffer(1, r.samples.length, r.sampleRate);
    b.copyToChannel(r.samples, 0);
    return b;
  }, [audioContext]);
  const stop = useCallback(() => {
    if (sourceRef.current) { try { sourceRef.current.stop(); } catch { /* already stopped */ } sourceRef.current = null; }
    setIsPlaying(false);
  }, []);
  const play = useCallback(() => {
    if (!result) return;
    if (isPlaying) { stop(); return; }
    const src = audioContext.createBufferSource();
    src.buffer = toBuffer(result);
    const g = audioContext.createGain();
    g.gain.value = monitorGainValue;
    src.connect(g);
    g.connect(audioContext.destination);
    src.onended = () => { if (sourceRef.current === src) { sourceRef.current = null; setIsPlaying(false); } };
    src.start();
    sourceRef.current = src;
    setIsPlaying(true);
  }, [result, isPlaying, stop, audioContext, toBuffer, monitorGainValue]);
  useEffect(() => {
    if (!isActive) { stop(); return; }
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
      if (e.code === 'Space') { e.preventDefault(); play(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isActive, play, stop]);

  const outName = () => {
    const c = kind === 'none' ? '' : spec?.id ?? synthSettings.clipLabel ?? 'C';
    return `${c}${state.vowel}_engine`;
  };

  // Waveform with the phoneme spans.
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const { width: w, height: h } = canvas;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, w, h);
    if (!result) return;
    const total = result.samples.length;
    const xOf = (i: number) => (i / total) * w;
    for (const p of result.phonemes) {
      if (p.kind === 'rest') continue;
      const color = PHONEME_COLORS[p.kind] ?? '#64748b';
      ctx.fillStyle = `${color}26`;
      ctx.fillRect(xOf(p.start), 0, xOf(p.end) - xOf(p.start), h);
      ctx.fillStyle = color;
      ctx.fillRect(xOf(p.start), h - 6, xOf(p.end) - xOf(p.start), 6);
      ctx.font = 'bold 20px sans-serif';
      ctx.fillText(`${p.label} · ${Math.round(((p.end - p.start) / result.sampleRate) * 1000)} ms`, xOf(p.start) + 6, 26);
    }
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let x = 0; x < w; x++) {
      const j0 = Math.floor((x * total) / w);
      const j1 = Math.max(j0 + 1, Math.floor(((x + 1) * total) / w));
      let lo = 0;
      let hi = 0;
      for (let j = j0; j < j1 && j < total; j++) { if (result.samples[j] < lo) lo = result.samples[j]; if (result.samples[j] > hi) hi = result.samples[j]; }
      ctx.moveTo(x, h / 2 - hi * h * 0.45 - 0.5);
      ctx.lineTo(x, h / 2 - lo * h * 0.45 + 0.5);
    }
    ctx.stroke();
  }, [result]);

  const autoPlace = clipFile || kind === 'custom' ? 'none' : spec ? placeOfConsonant(spec.id) : 'none';
  const pitchLabel = PITCHES.find(p => Math.abs(p.hz - state.targetHz) < 0.5)?.label ?? `${state.targetHz} Hz`;
  const select = 'w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900';
  const label = 'block space-y-1 text-[11px] font-black text-slate-500';

  return (
    <div data-testid="cv-engine" className="flex-1 p-3 md:p-6 flex flex-col gap-3 md:gap-6 overflow-hidden font-sans font-bold">
      <div className="bg-white/60 rounded-2xl md:rounded-3xl border border-slate-300 p-3 md:p-6 flex flex-col gap-4 shadow-sm h-full overflow-y-auto custom-scrollbar">
        <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-3"><div className="p-2 bg-indigo-500 rounded-xl text-white"><Combine size={24} /></div><h2 className="text-lg md:text-xl text-slate-800 tracking-tight font-black">{text.title}</h2></div>
          {modeSwitch}
        </div>
        <p className="text-[11px] font-bold leading-snug text-slate-500">{text.hint}</p>

        <div className="flex flex-col gap-5 xl:flex-row">
          <div className="flex w-full flex-col gap-3 xl:w-80 xl:shrink-0">
            <label className={label}>
              {text.vowelFile}
              <select data-testid="cv-engine-vowel-file" value={state.vowelFileId} onChange={e => set({ vowelFileId: e.target.value })} className={select}>
                <option value="">{files.length ? text.pickFile : text.noFile}</option>
                {files.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
            </label>
            <label className={label}>
              {text.consonant}
              <select data-testid="cv-engine-consonant" value={kind === 'none' ? 'none' : state.consonant} onChange={e => set({ consonant: e.target.value })} className={select}>
                <option value="none">{text.noConsonant}</option>
                <optgroup label={text.presets}>
                  {JAPANESE_CONSONANTS.map(c => <option key={c.id} value={`preset:${c.id}`}>{c.id}{workbench.edits[c.id] ? ` (${text.edited})` : ''}</option>)}
                </optgroup>
                {workbench.customs.length > 0 && (
                  <optgroup label={text.customs}>
                    {workbench.customs.map(c => <option key={c.id} value={`custom:${c.id}`}>{c.id}</option>)}
                  </optgroup>
                )}
                {files.length > 0 && (
                  <optgroup label={text.recordings}>
                    {files.map(f => <option key={f.id} value={`file:${f.id}`}>{f.name}</option>)}
                  </optgroup>
                )}
              </select>
            </label>
            {kind === 'file' && <p className="text-[10px] font-bold leading-snug text-slate-400">{text.fileHint}</p>}
            {kind !== 'file' && kind !== 'none' && (
              <label className={label}>
                {text.noiseFile}
                <select data-testid="cv-engine-noise-file" value={state.noiseFileId} onChange={e => set({ noiseFileId: e.target.value })} className={select}>
                  <option value="">{text.noiseAuto}</option>
                  {files.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </label>
            )}
            {kind !== 'none' && (
              <label className={label}>
                {text.place}
                <select data-testid="cv-engine-place" value={state.place} onChange={e => set({ place: e.target.value as ConsonantPlace })} className={select}>
                  {CONSONANT_PLACES.map(p => <option key={p} value={p}>{p === 'auto' ? text.autoIs(text.places[autoPlace]) : text.places[p]}</option>)}
                </select>
              </label>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-black text-slate-500">{text.vowel}</span>
              {VOWELS.map(v => (
                <button key={v} data-testid={`cv-engine-vowel-${v}`} onClick={() => set({ vowel: v })} className={`h-8 w-8 rounded-lg border text-xs font-black ${state.vowel === v ? 'border-sky-400 bg-sky-500 text-white' : 'border-slate-300 bg-white text-slate-700'}`}>{v}</button>
              ))}
            </div>
            <label className={label}>
              {text.pitch}
              <select data-testid="cv-engine-pitch" value={state.targetHz} onChange={e => set({ targetHz: Number(e.target.value) })} className={select}>
                {PITCHES.map(p => <option key={p.label} value={p.hz}>{p.label} ({p.hz} Hz)</option>)}
              </select>
            </label>
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-4">
            <div className="relative h-56 overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-inner">
              <canvas ref={canvasRef} width={1400} height={448} className="h-full w-full" data-testid="cv-engine-canvas" />
              {(!vowelFile || preparing) && (
                <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-xs font-black text-slate-300">
                  {!vowelFile ? text.needVowel : text.preparing}
                </div>
              )}
            </div>
            <div className="flex flex-wrap gap-3">
              <button data-testid="cv-engine-play" onClick={play} disabled={!result} className="flex items-center gap-2 rounded-xl bg-indigo-500 px-6 py-2.5 text-sm font-black text-white hover:bg-indigo-600 disabled:opacity-40">
                {isPlaying ? <Square size={16} /> : <Play size={16} fill="currentColor" />} {isPlaying ? text.stop : text.play}
              </button>
              <button data-testid="cv-engine-save" onClick={() => result && onAddToRack(toBuffer(result), outName())} disabled={!result} className="flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-black text-slate-800 hover:bg-slate-50 disabled:opacity-40">
                <Save size={16} /> {text.save}
              </button>
              <button onClick={() => result && AudioUtils.downloadWav(toBuffer(result), `${outName()}.wav`)} disabled={!result} className="flex items-center gap-2 rounded-xl border border-green-200 bg-green-50 px-5 py-2.5 text-sm font-black text-green-700 hover:bg-green-100 disabled:opacity-40">
                <Download size={16} /> {text.wav}
              </button>
              <button onClick={() => set({ seed: randomSeed() })} className="flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-black text-slate-600 hover:bg-slate-50">
                <Dices size={16} /> {text.reroll}
              </button>
            </div>
            <div className="grid grid-cols-1 gap-x-6 gap-y-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-2">
              <Slider testId="cv-engine-level" label={text.level} value={state.level} min={0} max={5} step={1} display={`${state.level} / 5`} onChange={v => set({ level: v })} />
              <Slider testId="cv-engine-material" label={text.material} value={state.material ?? 5 - state.level} min={0} max={5} step={1} display={state.material === null ? `${text.materialAuto} (${5 - state.level})` : `${state.material} / 5`} onChange={v => set({ material: v })} />
              <Slider label={text.gender} value={state.formantScale} min={0.8} max={1.25} step={0.01} display={`x${state.formantScale.toFixed(2)}`} onChange={v => set({ formantScale: v })} />
              <Slider label={text.vowelMs} value={state.vowelMs} min={150} max={1500} step={10} display={`${state.vowelMs} ms`} onChange={v => set({ vowelMs: v })} />
              {kind !== 'none' && <Slider testId="cv-engine-clen" label={text.cLength} value={state.consonantLength} min={0.5} max={2} step={0.05} display={`x${state.consonantLength.toFixed(2)}`} onChange={v => set({ consonantLength: v })} />}
              {kind !== 'none' && <Slider testId="cv-engine-cgain" label={text.cGain} value={state.consonantGainDb} min={-18} max={18} step={0.5} display={`${state.consonantGainDb >= 0 ? '+' : ''}${state.consonantGainDb.toFixed(1)} dB`} onChange={v => set({ consonantGainDb: v })} />}
              {kind !== 'none' && <Slider label={text.transition} value={state.transitionScale} min={0.5} max={2} step={0.05} display={`x${state.transitionScale.toFixed(2)}`} onChange={v => set({ transitionScale: v })} />}
              {kind === 'file' && <Slider testId="cv-engine-join" label={text.join} value={state.joinMs} min={5} max={80} step={1} display={`${state.joinMs} ms`} onChange={v => set({ joinMs: v })} />}
              <div className="flex items-center gap-2 text-[11px] font-black text-slate-500 sm:col-span-2">
                {text.vowelMode}
                {(['loop', 'stretch'] as const).map(m => (
                  <button key={m} onClick={() => set({ vowelMode: m })} className={`rounded-lg border px-2.5 py-1 text-[11px] font-black ${state.vowelMode === m ? 'border-indigo-400 bg-indigo-500 text-white' : 'border-slate-300 bg-white text-slate-600'}`}>{m === 'loop' ? text.loop : text.stretch}</button>
                ))}
                <span className="ml-auto font-mono text-slate-400">{pitchLabel}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default EngineCvSynth;
