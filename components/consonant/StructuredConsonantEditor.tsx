import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Dices, Play, RotateCcw, Save, Square, Wand2 } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import { AudioFile } from '../../types';
import {
  JAPANESE_CONSONANTS,
  JAPANESE_VOWEL_FORMANTS,
  findConsonantPreset,
  renderConsonant,
  type ConsonantFamily,
  type ConsonantRenderResult,
  type ConsonantSegment,
  type ConsonantSpec,
  type JapaneseVowel,
  type ResonatorGains,
  type SegmentKind,
  type VowelLinkedHz,
} from '../../packages/engine-renderer/src/consonant';
import { randomSeed } from '../../packages/engine-renderer/src/random';
import { analyzeSource } from '../../packages/engine-renderer/src/voicebank/analysis';
import { prepareVowelSource } from '../../packages/engine-renderer/src/voicebank/vowel';
import { voicedExcitation } from '../../packages/engine-renderer/src/voicebank/sequence';
import type { ConsonantEditRequest } from '../easy/recipe';
import ConsonantFitPanel from './ConsonantFitPanel';

interface StructuredConsonantEditorProps {
  audioContext: AudioContext;
  files: AudioFile[];
  onAddToRack: (buffer: AudioBuffer, name: string) => void;
  isActive: boolean;
  monitorGainValue?: number;
  onSwitchToClassic: () => void;
  /** An easy-mode cell being edited here (see ConsonantEditRequest). */
  editRequest?: ConsonantEditRequest | null;
  onEditReturn?: (spec: ConsonantSpec) => void;
  onEditCancel?: () => void;
}

const VOWEL_RMS_DB = -14;
const VOWELS: JapaneseVowel[] = ['a', 'i', 'u', 'e', 'o'];
const FAMILY_ORDER: ConsonantFamily[] = ['voiceless-stop', 'voiced-stop', 'voiceless-fricative', 'voiced-fricative', 'affricate', 'sonorant'];
const SEGMENT_COLORS: Record<SegmentKind, string> = {
  closure: '#64748b',
  burst: '#f43f5e',
  frication: '#6366f1',
  aspiration: '#f59e0b',
  voicing: '#10b981',
};
const GAIN_KEYS: Array<keyof ResonatorGains> = ['a2', 'a3', 'a4', 'a5', 'a6', 'ab'];

const TEXT = {
  ko: {
    title: '자음 생성기',
    structured: '구조 모드',
    classic: '클래식 모드',
    hint: '자음을 단계 세그먼트(폐쇄·버스트·마찰·기식·유성)로 만듭니다. 스펙트럼은 뒤 모음의 포먼트를 따릅니다. 프리셋 수치는 M3 측정으로 확정될 초깃값입니다.',
    families: { 'voiceless-stop': '무성 파열', 'voiced-stop': '유성 파열', 'voiceless-fricative': '무성 마찰', 'voiced-fricative': '유성 마찰', affricate: '파찰', sonorant: '비음·유음·반모음' } as Record<ConsonantFamily, string>,
    kinds: { closure: '폐쇄', burst: '버스트', frication: '마찰', aspiration: '기식', voicing: '유성' } as Record<SegmentKind, string>,
    vowel: '뒤 모음',
    f0: 'F0',
    noiseSource: '노이즈 소스',
    voiceSource: '유성 소스',
    generated: '생성 노이즈',
    synthetic: '합성 성문음',
    reroll: '다시 뽑기',
    play: '재생',
    stop: '정지',
    save: '보관함 저장',
    reset: '프리셋으로 되돌리기',
    segments: '세그먼트',
    duration: '길이 (ms)',
    dragHint: '파형 위 경계선을 끌어 타이밍을 바꿉니다. 가운데 경계는 양옆 세그먼트 길이를 나눠 갖고, 오른쪽 끝 경계는 마지막 세그먼트 길이(전체 길이)를 바꿉니다.',
    level: '레벨 (dB, 모음 대비)',
    voiceBar: '유성 바',
    shape: '스펙트럼 형태',
    shapes: { compact: '집중형 (연구개)', 'diffuse-rising': '확산·상승 (치경)', 'diffuse-falling': '확산·하강 (양순)' },
    peak: '피크',
    rise: '상승 (ms)',
    fall: '하강 (ms)',
    highpass: '고역 통과 (Hz, 4차)',
    lowpass: '저역 통과 (Hz)',
    voicingDepth: '유성 변조 깊이',
    voiceBarDb: '유성 바 (dB)',
    gains: '공명기 증폭 (dB, 끄려면 비움)',
    formants: '포먼트 F1·F2·F3 (Hz)',
    useVowel: '뒤 모음 포먼트 사용',
    toVowel: '모음으로 이동 (활음)',
    nasal: '비음',
    dip: '탄음 (가운데 감쇠)',
    edited: '수정됨',
    editingCell: (alias: string, id: string) => `간편 모드의 「${alias}」 칸 자음(${id})을 편집하고 있습니다.`,
    editReturn: '간편 모드로 돌려보내기',
    editCancel: '취소',
  },
  en: {
    title: 'Consonant Generator',
    structured: 'Structured',
    classic: 'Classic',
    hint: 'Builds consonants from segments (closure, burst, frication, aspiration, voicing). Spectra follow the following vowel\'s formants. Preset values are starting points until M3 measurements.',
    families: { 'voiceless-stop': 'Voiceless stops', 'voiced-stop': 'Voiced stops', 'voiceless-fricative': 'Voiceless fricatives', 'voiced-fricative': 'Voiced fricatives', affricate: 'Affricates', sonorant: 'Nasals, liquids, glides' } as Record<ConsonantFamily, string>,
    kinds: { closure: 'Closure', burst: 'Burst', frication: 'Frication', aspiration: 'Aspiration', voicing: 'Voicing' } as Record<SegmentKind, string>,
    vowel: 'Following vowel',
    f0: 'F0',
    noiseSource: 'Noise source',
    voiceSource: 'Voice source',
    generated: 'Generated noise',
    synthetic: 'Synthetic glottal',
    reroll: 'Re-roll',
    play: 'Play',
    stop: 'Stop',
    save: 'Save to rack',
    reset: 'Reset to preset',
    segments: 'Segments',
    duration: 'Length (ms)',
    dragHint: 'Drag the boundaries on the waveform to change the timing. An inner boundary trades length between its two segments; the right edge changes the last segment (the whole length).',
    level: 'Level (dB vs vowel)',
    voiceBar: 'Voice bar',
    shape: 'Spectral shape',
    shapes: { compact: 'Compact (velar)', 'diffuse-rising': 'Diffuse rising (alveolar)', 'diffuse-falling': 'Diffuse falling (labial)' },
    peak: 'Peak',
    rise: 'Rise (ms)',
    fall: 'Fall (ms)',
    highpass: 'High-pass (Hz, 4th order)',
    lowpass: 'Low-pass (Hz)',
    voicingDepth: 'Voicing modulation',
    voiceBarDb: 'Voice bar (dB)',
    gains: 'Resonator gains (dB, empty = off)',
    formants: 'Formants F1, F2, F3 (Hz)',
    useVowel: 'Use the vowel\'s formants',
    toVowel: 'Glide into the vowel',
    nasal: 'Nasal',
    dip: 'Flap (dip in the middle)',
    edited: 'edited',
    editingCell: (alias: string, id: string) => `Editing the consonant (${id}) of easy-mode cell 「${alias}」.`,
    editReturn: 'Send back to easy mode',
    editCancel: 'Cancel',
  },
  ja: {
    title: '子音生成',
    structured: '構造モード',
    classic: 'クラシックモード',
    hint: '子音を段階セグメント(閉鎖・バースト・摩擦・気息・有声)で作ります。スペクトルは後続母音のフォルマントに従います。プリセット値は M3 の測定で確定する初期値です。',
    families: { 'voiceless-stop': '無声破裂', 'voiced-stop': '有声破裂', 'voiceless-fricative': '無声摩擦', 'voiced-fricative': '有声摩擦', affricate: '破擦', sonorant: '鼻音・流音・半母音' } as Record<ConsonantFamily, string>,
    kinds: { closure: '閉鎖', burst: 'バースト', frication: '摩擦', aspiration: '気息', voicing: '有声' } as Record<SegmentKind, string>,
    vowel: '後続母音',
    f0: 'F0',
    noiseSource: 'ノイズソース',
    voiceSource: '有声ソース',
    generated: '生成ノイズ',
    synthetic: '合成声門音',
    reroll: '引き直し',
    play: '再生',
    stop: '停止',
    save: 'ラックに保存',
    reset: 'プリセットに戻す',
    segments: 'セグメント',
    duration: '長さ (ms)',
    dragHint: '波形上の境界線をドラッグしてタイミングを変えます。中の境界は両隣のセグメントで長さを分け合い、右端の境界は最後のセグメントの長さ (全体の長さ) を変えます。',
    level: 'レベル (dB, 母音比)',
    voiceBar: 'ボイスバー',
    shape: 'スペクトル形状',
    shapes: { compact: '集中型 (軟口蓋)', 'diffuse-rising': '拡散・上昇 (歯茎)', 'diffuse-falling': '拡散・下降 (両唇)' },
    peak: 'ピーク',
    rise: '立ち上がり (ms)',
    fall: '減衰 (ms)',
    highpass: 'ハイパス (Hz, 4次)',
    lowpass: 'ローパス (Hz)',
    voicingDepth: '有声変調の深さ',
    voiceBarDb: 'ボイスバー (dB)',
    gains: '共鳴器ゲイン (dB, 空欄でオフ)',
    formants: 'フォルマント F1・F2・F3 (Hz)',
    useVowel: '後続母音のフォルマントを使う',
    toVowel: '母音へ移行 (わたり音)',
    nasal: '鼻音',
    dip: 'はじき音 (中央で減衰)',
    edited: '編集済み',
    editingCell: (alias: string, id: string) => `簡単モードの「${alias}」マスの子音 (${id}) を編集しています。`,
    editReturn: '簡単モードに戻す',
    editCancel: 'キャンセル',
  },
} as const;

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

const NumberField: React.FC<{ label: string; value: number; step?: number; min?: number; max?: number; onChange: (v: number) => void }> = ({ label, value, step = 1, min, max, onChange }) => (
  <label className="flex items-center justify-between gap-2 text-[10px] font-black text-slate-500">
    <span className="truncate">{label}</span>
    <input
      type="number"
      value={Number.isFinite(value) ? value : 0}
      step={step}
      min={min}
      max={max}
      onChange={e => onChange(Number(e.target.value))}
      className="w-20 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-right font-mono text-[11px] text-slate-900"
    />
  </label>
);

const Toggle: React.FC<{ label: string; checked: boolean; onChange: (v: boolean) => void }> = ({ label, checked, onChange }) => (
  <label className="flex cursor-pointer items-center gap-2 text-[10px] font-black text-slate-600">
    <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} className="accent-indigo-500" />
    {label}
  </label>
);

const StructuredConsonantEditor: React.FC<StructuredConsonantEditorProps> = ({ audioContext, files, onAddToRack, isActive, monitorGainValue = 1, onSwitchToClassic, editRequest, onEditReturn, onEditCancel }) => {
  const { language } = useLanguage();
  const text = TEXT[language];
  const [consonantId, setConsonantId] = useState('k');
  const [vowel, setVowel] = useState<JapaneseVowel>('a');
  const [f0, setF0] = useState(150);
  const [seed, setSeed] = useState(randomSeed);
  const [noiseFileId, setNoiseFileId] = useState('');
  const [voiceFileId, setVoiceFileId] = useState('');
  const [edits, setEdits] = useState<Record<string, ConsonantSpec>>({});
  const [isPlaying, setIsPlaying] = useState(false);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // An easy-mode cell opened here: load its consonant, vowel and the bank's sources. The editor's
  // own edit of that consonant is put aside while the cell is open and comes back afterwards.
  const stashedEditRef = useRef<{ id: string; spec: ConsonantSpec | undefined } | null>(null);
  useEffect(() => {
    if (!editRequest) {
      const stash = stashedEditRef.current;
      if (stash) {
        setEdits(prev => {
          const next = { ...prev };
          if (stash.spec) next[stash.id] = stash.spec; else delete next[stash.id];
          return next;
        });
        stashedEditRef.current = null;
      }
      return;
    }
    if (!stashedEditRef.current) stashedEditRef.current = { id: editRequest.consonantId, spec: edits[editRequest.consonantId] };
    setConsonantId(editRequest.consonantId);
    setVowel(editRequest.vowel);
    setEdits(prev => ({ ...prev, [editRequest.consonantId]: clone(editRequest.spec) }));
    setNoiseFileId(editRequest.noiseSourceId ?? '');
    setVoiceFileId(editRequest.voiceSourceId ?? '');
  }, [editRequest?.token]); // eslint-disable-line react-hooks/exhaustive-deps

  const spec = edits[consonantId] ?? findConsonantPreset(consonantId)!;
  const isEdited = Boolean(edits[consonantId]);

  const updateSegment = (index: number, patch: Partial<ConsonantSegment>) => {
    setEdits(prev => {
      const base = clone(prev[consonantId] ?? findConsonantPreset(consonantId)!);
      base.segments[index] = { ...base.segments[index], ...patch } as ConsonantSegment;
      return { ...prev, [consonantId]: base };
    });
  };

  const resetSpec = () => setEdits(prev => {
    const next = { ...prev };
    delete next[consonantId];
    return next;
  });

  const channelOf = (id: string) => {
    const buffer = files.find(f => f.id === id)?.buffer;
    return buffer ? buffer.getChannelData(0) : undefined;
  };

  // The voice source as the bank engine uses it: the file's steady stretch at the F0 here, mixed
  // with pulses (voicedExcitation). Read from sample 0, a file with a silent lead made a short
  // voiced segment silent.
  const voiceExcitation = useMemo(() => {
    if (!audioContext || !voiceFileId) return undefined;
    const raw = channelOf(voiceFileId);
    if (!raw || raw.length === 0) return undefined;
    const sr = audioContext.sampleRate;
    try {
      const prepared = prepareVowelSource(raw, analyzeSource(raw, sr), Math.max(40, f0), { flattenPitch: false });
      return prepared.loop.length >= 64 ? voicedExcitation(prepared, Math.round(sr * 2)) : raw;
    } catch {
      return raw;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioContext, voiceFileId, files, f0]);

  const result: ConsonantRenderResult | null = useMemo(() => {
    if (!audioContext) return null;
    return renderConsonant(
      spec,
      { sampleRate: audioContext.sampleRate, vowel: JAPANESE_VOWEL_FORMANTS[vowel], f0: Math.max(40, f0), vowelRmsDb: VOWEL_RMS_DB, seed },
      { noise: noiseFileId ? channelOf(noiseFileId) : undefined, voice: voiceExcitation },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioContext, spec, vowel, f0, seed, noiseFileId, voiceExcitation, files]);

  // Segment boundaries dragged on the waveform. While a drag is on, the time axis stays where it
  // was (the right edge gets room to grow), so the boundary follows the pointer.
  const totalMs = spec.segments.reduce((a, sg) => a + sg.durationMs, 0);
  const dragRef = useRef<{ edge: number; axisMs: number; startX: number; width: number; durations: number[] } | null>(null);
  const [dragAxisMs, setDragAxisMs] = useState<number | null>(null);
  const [activeEdge, setActiveEdge] = useState<number | null>(null);
  const axisMs = Math.max(1, dragAxisMs ?? totalMs);
  const edgeNear = (clientX: number, rect: DOMRect, pointerType: string): number | null => {
    const at = ((clientX - rect.left) / rect.width) * axisMs;
    const tolerance = ((pointerType === 'touch' ? 16 : 8) / rect.width) * axisMs;
    let best: number | null = null;
    let bestDistance = tolerance;
    let end = 0;
    spec.segments.forEach((sg, k) => {
      end += sg.durationMs;
      const d = Math.abs(at - end);
      if (d <= bestDistance) { best = k; bestDistance = d; }
    });
    return best;
  };
  const setDurations = (durations: number[]) => setEdits(prev => {
    const base = clone(prev[consonantId] ?? findConsonantPreset(consonantId)!);
    base.segments = base.segments.map((sg, k) => ({ ...sg, durationMs: durations[k] ?? sg.durationMs }) as ConsonantSegment);
    return { ...prev, [consonantId]: base };
  });
  const onCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const edge = edgeNear(e.clientX, rect, e.pointerType);
    if (edge === null) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const last = edge === spec.segments.length - 1;
    const axis = last ? Math.max(totalMs * 1.5, totalMs + 40) : totalMs;
    dragRef.current = { edge, axisMs: axis, startX: e.clientX, width: rect.width, durations: spec.segments.map(sg => sg.durationMs) };
    setDragAxisMs(axis);
    setActiveEdge(edge);
  };
  const onCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag) {
      if (e.pointerType === 'mouse') setActiveEdge(edgeNear(e.clientX, e.currentTarget.getBoundingClientRect(), e.pointerType));
      return;
    }
    const delta = ((e.clientX - drag.startX) / drag.width) * drag.axisMs;
    const next = drag.durations.slice();
    const k = drag.edge;
    if (k === next.length - 1) {
      next[k] = Math.max(1, Math.round(drag.durations[k] + delta));
    } else {
      // An inner boundary: the two segments trade length, the whole stays the same.
      const pair = drag.durations[k] + drag.durations[k + 1];
      next[k] = Math.max(1, Math.min(pair - 1, Math.round(drag.durations[k] + delta)));
      next[k + 1] = pair - next[k];
    }
    if (next.some((d, i) => d !== spec.segments[i]?.durationMs)) setDurations(next);
  };
  const endCanvasDrag = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragAxisMs(null);
    setActiveEdge(null);
  };

  const toAudioBuffer = useCallback((r: ConsonantRenderResult) => {
    const buffer = audioContext.createBuffer(1, r.samples.length, r.sampleRate);
    buffer.copyToChannel(r.samples, 0);
    return buffer;
  }, [audioContext]);

  const stop = useCallback(() => {
    if (sourceRef.current) {
      try { sourceRef.current.stop(); } catch { /* already stopped */ }
      sourceRef.current = null;
    }
    setIsPlaying(false);
  }, []);

  const play = useCallback(() => {
    if (!result) return;
    if (isPlaying) { stop(); return; }
    const src = audioContext.createBufferSource();
    src.buffer = toAudioBuffer(result);
    const monitor = audioContext.createGain();
    monitor.gain.value = monitorGainValue;
    src.connect(monitor);
    monitor.connect(audioContext.destination);
    src.onended = () => { if (sourceRef.current === src) { sourceRef.current = null; setIsPlaying(false); } };
    src.start();
    sourceRef.current = src;
    setIsPlaying(true);
  }, [result, isPlaying, stop, audioContext, toAudioBuffer, monitorGainValue]);

  useEffect(() => {
    if (!isActive) { stop(); return; }
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return;
      if (e.code === 'Space') { e.preventDefault(); play(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isActive, play, stop]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const { width: w, height: h } = canvas;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, w, h);
    if (!result || result.samples.length === 0) return;
    const total = result.samples.length;
    const axis = Math.max(total, Math.round((axisMs / 1000) * result.sampleRate));
    const xOf = (sample: number) => (sample / axis) * w;
    result.segments.forEach((seg, k) => {
      const x0 = xOf(seg.startSample);
      const x1 = xOf(seg.endSample);
      ctx.fillStyle = `${SEGMENT_COLORS[seg.kind]}33`;
      ctx.fillRect(x0, 0, x1 - x0, h);
      ctx.fillStyle = SEGMENT_COLORS[seg.kind];
      ctx.fillRect(x0, h - 6, x1 - x0, 6);
      ctx.font = 'bold 20px sans-serif';
      ctx.fillText(text.kinds[seg.kind], x0 + 6, 26);
      ctx.font = 'bold 18px monospace';
      ctx.fillText(`${spec.segments[k]?.durationMs ?? 0} ms`, x0 + 6, 50);
    });
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(xOf(total), h / 2);
    ctx.stroke();
    const data = result.samples;
    let peak = 0;
    for (const v of data) peak = Math.max(peak, Math.abs(v));
    const scale = peak > 0 ? 0.45 / peak : 1;
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 2;
    ctx.beginPath();
    // Each pixel covers its share of the axis (less than a sample when the consonant is short).
    for (let x = 0; x < w; x++) {
      const j0 = Math.floor((x * axis) / w);
      if (j0 >= total) break;
      const j1 = Math.min(total, Math.max(j0 + 1, Math.floor(((x + 1) * axis) / w)));
      let min = 0;
      let max = 0;
      for (let j = j0; j < j1; j++) {
        if (data[j] < min) min = data[j];
        if (data[j] > max) max = data[j];
      }
      // At least a pixel tall, so a quiet stretch still shows.
      const top = h / 2 - max * scale * h;
      const bottom = h / 2 - min * scale * h;
      ctx.moveTo(x, Math.min(top, h / 2 - 1));
      ctx.lineTo(x, Math.max(bottom, h / 2 + 1));
    }
    ctx.stroke();
    // Boundaries (each segment's end), the dragged or hovered one brighter.
    result.segments.forEach((seg, k) => {
      const x = Math.min(w - 2, xOf(seg.endSample));
      const on = activeEdge === k;
      ctx.fillStyle = on ? '#f8fafc' : 'rgba(248, 250, 252, 0.45)';
      ctx.fillRect(x - (on ? 2 : 1), 0, on ? 4 : 2, h);
      ctx.fillRect(x - 6, h / 2 - 18, 12, 36);
    });
  }, [result, text, axisMs, activeEdge, spec]);

  const peakChoice = (value: VowelLinkedHz) => (typeof value === 'number' ? 'hz' : value);

  const renderSegmentFields = (seg: ConsonantSegment, index: number) => {
    const set = (patch: Partial<ConsonantSegment>) => updateSegment(index, patch);
    switch (seg.kind) {
      case 'closure':
        return <Toggle label={text.voiceBar} checked={seg.voiceBar} onChange={v => set({ voiceBar: v })} />;
      case 'burst':
        return (
          <>
            <label className="flex items-center justify-between gap-2 text-[10px] font-black text-slate-500">
              {text.shape}
              <select value={seg.shape} onChange={e => set({ shape: e.target.value as typeof seg.shape })} className="rounded border border-slate-300 bg-white px-1 py-0.5 text-[11px] text-slate-900">
                {(Object.keys(text.shapes) as Array<keyof typeof text.shapes>).map(k => <option key={k} value={k}>{text.shapes[k]}</option>)}
              </select>
            </label>
            <label className="flex items-center justify-between gap-2 text-[10px] font-black text-slate-500">
              {text.peak}
              <span className="flex items-center gap-1">
                <select
                  value={peakChoice(seg.peakHz)}
                  onChange={e => set({ peakHz: e.target.value === 'hz' ? 2000 : (e.target.value as VowelLinkedHz) })}
                  className="rounded border border-slate-300 bg-white px-1 py-0.5 text-[11px] text-slate-900"
                >
                  <option value="hz">Hz</option>
                  <option value="f2">F2</option>
                  <option value="f3">F3</option>
                  <option value="f4">F4</option>
                  <option value="f2f3">F2~F3</option>
                </select>
                {typeof seg.peakHz === 'number' && (
                  <input type="number" value={seg.peakHz} step={50} onChange={e => set({ peakHz: Number(e.target.value) })} className="w-16 rounded border border-slate-300 bg-white px-1 py-0.5 text-right font-mono text-[11px] text-slate-900" />
                )}
              </span>
            </label>
            <NumberField label={text.lowpass} value={seg.lowpassHz} step={100} min={0} onChange={v => set({ lowpassHz: v })} />
          </>
        );
      case 'frication':
        return (
          <>
            <NumberField label={text.rise} value={seg.riseMs} min={0} onChange={v => set({ riseMs: v })} />
            <NumberField label={text.fall} value={seg.fallMs} min={0} onChange={v => set({ fallMs: v })} />
            <NumberField label={text.highpass} value={seg.highpassHz} step={100} min={0} onChange={v => set({ highpassHz: v })} />
            <NumberField label={text.lowpass} value={seg.lowpassHz} step={100} min={0} onChange={v => set({ lowpassHz: v })} />
            <NumberField label={text.voicingDepth} value={seg.voicingDepth} step={0.05} min={0} max={1} onChange={v => set({ voicingDepth: Math.max(0, Math.min(1, v)) })} />
            <label className="flex items-center justify-between gap-2 text-[10px] font-black text-slate-500">
              {text.voiceBarDb}
              <input
                type="number"
                value={seg.voiceBarDb ?? ''}
                placeholder="—"
                onChange={e => set({ voiceBarDb: e.target.value === '' ? null : Number(e.target.value) })}
                className="w-20 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-right font-mono text-[11px] text-slate-900"
              />
            </label>
            <div className="space-y-1">
              <span className="text-[10px] font-black text-slate-400">{text.gains}</span>
              <div className="grid grid-cols-3 gap-1">
                {GAIN_KEYS.map(key => (
                  <label key={key} className="flex items-center gap-1 text-[10px] font-black uppercase text-slate-500">
                    {key}
                    <input
                      type="number"
                      value={seg.gains[key] ?? ''}
                      placeholder="off"
                      onChange={e => set({ gains: { ...seg.gains, [key]: e.target.value === '' ? null : Number(e.target.value) } })}
                      className="w-full min-w-0 rounded border border-slate-300 bg-white px-1 py-0.5 text-right font-mono text-[11px] text-slate-900"
                    />
                  </label>
                ))}
              </div>
            </div>
          </>
        );
      case 'aspiration':
        return (
          <>
            <NumberField label={text.rise} value={seg.riseMs} min={0} onChange={v => set({ riseMs: v })} />
            <NumberField label={text.fall} value={seg.fallMs} min={0} onChange={v => set({ fallMs: v })} />
          </>
        );
      case 'voicing':
        return (
          <>
            <Toggle label={text.useVowel} checked={seg.formants === 'vowel'} onChange={v => set({ formants: v ? 'vowel' : [JAPANESE_VOWEL_FORMANTS[vowel].f1, JAPANESE_VOWEL_FORMANTS[vowel].f2, JAPANESE_VOWEL_FORMANTS[vowel].f3] })} />
            {seg.formants !== 'vowel' && (
              <div className="space-y-1">
                <span className="text-[10px] font-black text-slate-400">{text.formants}</span>
                <div className="grid grid-cols-3 gap-1">
                  {seg.formants.map((hz, k) => (
                    <input
                      key={k}
                      type="number"
                      value={hz}
                      step={10}
                      onChange={e => {
                        const next = [...(seg.formants as [number, number, number])] as [number, number, number];
                        next[k] = Number(e.target.value);
                        set({ formants: next });
                      }}
                      className="w-full min-w-0 rounded border border-slate-300 bg-white px-1 py-0.5 text-right font-mono text-[11px] text-slate-900"
                    />
                  ))}
                </div>
              </div>
            )}
            <Toggle label={text.toVowel} checked={seg.toVowel} onChange={v => set({ toVowel: v })} />
            <Toggle label={text.nasal} checked={seg.nasal} onChange={v => set({ nasal: v })} />
            <Toggle label={text.dip} checked={seg.dip} onChange={v => set({ dip: v })} />
          </>
        );
    }
  };

  const familyGroups = FAMILY_ORDER.map(family => ({ family, specs: JAPANESE_CONSONANTS.filter(s => s.family === family) }));

  return (
    <div data-testid="structured-consonant-editor" className="flex-1 p-3 md:p-6 flex flex-col gap-3 md:gap-6 overflow-hidden font-sans font-bold">
      <div className="bg-white/60 rounded-2xl md:rounded-3xl border border-slate-300 p-4 md:p-6 flex flex-col gap-5 shadow-sm h-full overflow-y-auto custom-scrollbar">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-cyan-500 rounded-xl text-white shadow-lg shadow-cyan-200"><Wand2 size={24} /></div>
            <h2 className="text-xl text-slate-800 tracking-tight font-black">{text.title}</h2>
          </div>
          <div className="grid grid-cols-2 rounded-lg border border-slate-200 bg-slate-100 p-1">
            <button data-testid="consonant-mode-structured" className="rounded-md bg-white px-3 py-1.5 text-xs font-black text-sky-700 shadow-sm">{text.structured}</button>
            <button data-testid="consonant-mode-classic" onClick={() => { stop(); onSwitchToClassic(); }} className="rounded-md px-3 py-1.5 text-xs font-black text-slate-500 hover:text-slate-800">{text.classic}</button>
          </div>
        </div>
        {editRequest && (
          <div data-testid="structured-edit-request" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2.5">
            <span className="text-xs font-black text-indigo-800">{text.editingCell(editRequest.label ?? editRequest.alias, editRequest.consonantLabel ?? editRequest.consonantId)}</span>
            <span className="flex gap-2">
              <button onClick={() => { stop(); onEditCancel?.(); }} className="rounded-lg border border-indigo-200 bg-white px-3 py-1.5 text-xs font-black text-indigo-700">{text.editCancel}</button>
              <button
                data-testid="structured-edit-return"
                onClick={() => { stop(); onEditReturn?.(edits[editRequest.consonantId] ?? findConsonantPreset(editRequest.consonantId)!); }}
                className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-black text-white"
              >
                {text.editReturn}
              </button>
            </span>
          </div>
        )}
        <p className="text-[11px] font-bold leading-snug text-slate-500">{text.hint}</p>

        <div className="flex flex-col gap-5 xl:flex-row">
          <div className="flex w-full flex-col gap-4 xl:w-72 xl:shrink-0">
            {familyGroups.map(({ family, specs }) => (
              <div key={family} className="space-y-1.5">
                <span className="text-[10px] font-black uppercase tracking-wide text-slate-400">{text.families[family]}</span>
                <div className="flex flex-wrap gap-1.5">
                  {specs.map(s => (
                    <button
                      key={s.id}
                      data-testid={`structured-consonant-${s.id}`}
                      onClick={() => { stop(); setConsonantId(s.id); }}
                      className={`relative h-8 min-w-[2rem] rounded-lg border px-2 text-xs font-black transition-all ${consonantId === s.id ? 'border-indigo-400 bg-indigo-500 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-indigo-50'}`}
                    >
                      {s.id}
                      {edits[s.id] && <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-amber-400" />}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-[10px] font-black uppercase text-slate-400">{text.vowel}</span>
              <div className="flex gap-1">
                {VOWELS.map(v => (
                  <button key={v} data-testid={`structured-vowel-${v}`} onClick={() => setVowel(v)} className={`h-8 w-8 rounded-lg border text-xs font-black ${vowel === v ? 'border-sky-400 bg-sky-500 text-white' : 'border-slate-300 bg-white text-slate-700'}`}>{v}</button>
                ))}
              </div>
              <label className="flex items-center gap-1.5 text-[10px] font-black text-slate-400">
                {text.f0}
                <input type="number" value={f0} min={40} max={1000} onChange={e => setF0(Number(e.target.value))} className="w-16 rounded border border-slate-300 bg-white px-1.5 py-1 text-right font-mono text-xs text-slate-900" />
                Hz
              </label>
              <button onClick={() => setSeed(randomSeed())} className="flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-black text-slate-600 hover:bg-slate-50"><Dices size={14} /> {text.reroll}</button>
            </div>
            <div className="flex flex-wrap gap-3">
              <label className="flex items-center gap-2 text-[10px] font-black text-slate-400">
                {text.noiseSource}
                <select value={noiseFileId} onChange={e => setNoiseFileId(e.target.value)} className="max-w-[12rem] rounded border border-slate-300 bg-white px-1.5 py-1 text-xs text-slate-900">
                  <option value="">{text.generated}</option>
                  {files.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </label>
              <label className="flex items-center gap-2 text-[10px] font-black text-slate-400">
                {text.voiceSource}
                <select value={voiceFileId} onChange={e => setVoiceFileId(e.target.value)} className="max-w-[12rem] rounded border border-slate-300 bg-white px-1.5 py-1 text-xs text-slate-900">
                  <option value="">{text.synthetic}</option>
                  {files.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </label>
            </div>

            <div className="relative h-56 overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-inner">
              <canvas
                ref={canvasRef}
                width={1400}
                height={448}
                className="h-full w-full"
                style={{ touchAction: 'pan-y', cursor: activeEdge !== null ? 'col-resize' : 'default' }}
                data-testid="structured-consonant-canvas"
                onPointerDown={onCanvasPointerDown}
                onPointerMove={onCanvasPointerMove}
                onPointerUp={endCanvasDrag}
                onPointerCancel={endCanvasDrag}
                onLostPointerCapture={endCanvasDrag}
                onPointerLeave={() => { if (!dragRef.current) setActiveEdge(null); }}
              />
            </div>
            <p className="-mt-2 text-[10px] font-bold leading-snug text-slate-400">{text.dragHint}</p>

            <div className="flex flex-wrap gap-3">
              <button data-testid="structured-consonant-play" onClick={play} className="flex items-center gap-2 rounded-xl bg-indigo-500 px-6 py-2.5 text-sm font-black text-white hover:bg-indigo-600">
                {isPlaying ? <Square size={16} /> : <Play size={16} fill="currentColor" />} {isPlaying ? text.stop : text.play}
              </button>
              <button
                data-testid="structured-consonant-save"
                onClick={() => result && onAddToRack(toAudioBuffer(result), `${consonantId}${vowel}_cons`)}
                className="flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-6 py-2.5 text-sm font-black text-slate-800 hover:bg-slate-50"
              >
                <Save size={16} /> {text.save}
              </button>
            </div>

            <ConsonantFitPanel
              audioContext={audioContext}
              files={files}
              consonantId={consonantId}
              spec={spec}
              edits={edits}
              monitorGainValue={monitorGainValue}
              onApply={fitted => setEdits(prev => ({ ...prev, [consonantId]: clone(fitted) }))}
              onImport={specs => setEdits(prev => ({ ...prev, ...Object.fromEntries(specs.filter(x => findConsonantPreset(x.id)).map(x => [x.id, clone(x)])) }))}
              onBeforePlay={stop}
            />
          </div>

          <div className="flex w-full flex-col gap-3 xl:w-80 xl:shrink-0">
            <div className="flex items-center justify-between">
              <span className="text-xs font-black text-slate-600">{text.segments} · {consonantId}{isEdited ? ` (${text.edited})` : ''}</span>
              <button onClick={resetSpec} disabled={!isEdited} className="flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-[10px] font-black text-slate-600 disabled:opacity-40"><RotateCcw size={12} /> {text.reset}</button>
            </div>
            {spec.segments.map((seg, index) => (
              <div key={`${consonantId}-${index}`} data-testid={`structured-segment-${seg.kind}`} className="space-y-2 rounded-xl border border-slate-200 bg-white p-3" style={{ borderLeft: `4px solid ${SEGMENT_COLORS[seg.kind]}` }}>
                <div className="text-xs font-black" style={{ color: SEGMENT_COLORS[seg.kind] }}>{index + 1}. {text.kinds[seg.kind]}</div>
                <NumberField label={text.duration} value={seg.durationMs} min={1} onChange={v => updateSegment(index, { durationMs: Math.max(1, v) })} />
                {!(seg.kind === 'closure' && !seg.voiceBar) && (
                  <NumberField label={text.level} value={seg.levelDb} step={0.5} onChange={v => updateSegment(index, { levelDb: v })} />
                )}
                {renderSegmentFields(seg, index)}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

export default StructuredConsonantEditor;
