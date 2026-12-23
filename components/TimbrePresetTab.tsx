import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Copy, Palette, Play, Plus, RotateCcw, Square, Trash2 } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import type { AudioFile } from '../types';
import {
  prepareTandoku,
  renderTandokuEntry,
  type TandokuSettings,
} from '../packages/engine-renderer/src/voicebank/build';
import { JAPANESE_TANDOKU } from '../packages/engine-renderer/src/voicebank/japanese';
import { KOREAN_TANDOKU } from '../packages/engine-renderer/src/voicebank/korean';
import { ENGLISH_PREVIEW_ENTRIES } from '../packages/engine-renderer/src/voicebank/english';
import { gainForPeak, peakOf, UTAU_SAMPLE_RATE } from '../packages/engine-renderer/src/utauPcm';
import {
  BUILT_IN_TIMBRE_PRESETS,
  applyTimbreToSettings,
  sanitizeTimbreSuffix,
  type TimbreOverrides,
  type TimbrePreset,
} from '../packages/engine-renderer/src/voicebank/timbrePresets';
import type { EasyRecipe } from './easy/recipe';

interface TimbrePresetTabProps {
  audioContext: AudioContext;
  files: AudioFile[];
  recipe: EasyRecipe;
  customPresets: TimbrePreset[];
  onCustomPresetsChange: (presets: TimbrePreset[]) => void;
  onReturnToEasy?: () => void;
  isActive: boolean;
  monitorGainValue?: number;
}

const TEXT = {
  ko: {
    title: '음색 프리셋 편집기',
    subtitle: '기본 프리셋(파워·소프트·팔세토)을 확인하거나 사용자 지정 음색 프리셋을 만들고 편집합니다. 저장된 프리셋은 간편 모드의 음색 변주 세트와 OpenUtau Voice Color로 바로 쓸 수 있습니다.',
    backEasy: '간편 모드로 돌아가기',
    builtInSection: '기본 음색 프리셋',
    customSection: '사용자 지정 음색 프리셋',
    builtInBadge: '기본',
    newPreset: '새 음색 추가',
    duplicate: '복제해 편집',
    delete: '삭제',
    noCustom: '아직 만든 사용자 지정 프리셋이 없습니다.',
    selectHint: '왼쪽에서 음색 프리셋을 선택하거나 새로 추가하세요.',
    nameLabel: '표시 이름',
    suffixLabel: '접미사 / OpenUtau Voice Color (영문 권장)',
    suffixHint: '서브폴더 이름과 alias 접미사(예: _Whisper) 및 character.yaml subbanks color로 사용됩니다.',
    level: '모음 강도 (level)',
    material: '소재 강도 (material)',
    formantScale: '젠더 / 포먼트 스케일',
    consonantLength: '자음 길이 배율',
    consonantGainDb: '자음 세기 오프셋',
    vowelRmsDb: '모음 출력 음량',
    vowelTiltDb: '스펙트럼 기울기 (H1 ↔ 고역)',
    vowelBreathiness: '공기감 (숨소리)',
    rawVowelDirect: '원본 직통 모드 (Klatt 0)',
    resetField: '기본값 사용',
    preview: '이 음색 미리듣기',
    stop: '정지',
    noSource: '간편 모드에서 기본 모음 소스를 선택하면 미리듣기를 쓸 수 있습니다.',
    readOnlyNote: '기본 프리셋은 직접 수정·삭제할 수 없습니다. "복제해 편집"으로 나만의 프리셋을 만드세요.',
    defaultCustomName: (n: number) => `커스텀 ${n}`,
    builtInNames: { power: '파워', soft: '소프트', falsetto: '팔세토(가성)' } as Record<string, string>,
  },
  en: {
    title: 'Timbre Preset Editor',
    subtitle: 'Inspect the 3 built-in presets (Power, Soft, Falsetto) or create custom voice colors. Saved presets sync straight to Easy Mode and OpenUtau Voice Color subbanks.',
    backEasy: 'Back to Easy Mode',
    builtInSection: 'Built-in presets',
    customSection: 'Custom presets',
    builtInBadge: 'Built-in',
    newPreset: 'New preset',
    duplicate: 'Duplicate to edit',
    delete: 'Delete',
    noCustom: 'No custom presets yet.',
    selectHint: 'Select a preset on the left or create a new one.',
    nameLabel: 'Display name',
    suffixLabel: 'Suffix / OpenUtau Voice Color (ASCII recommended)',
    suffixHint: 'Used for subfolder names, alias suffixes (e.g. _Whisper), and character.yaml subbanks color.',
    level: 'Vowel strength (level)',
    material: 'Material strength',
    formantScale: 'Gender / formant scale',
    consonantLength: 'Consonant length',
    consonantGainDb: 'Consonant gain offset',
    vowelRmsDb: 'Vowel RMS level',
    vowelTiltDb: 'Spectral tilt (H1 ↔ bright)',
    vowelBreathiness: 'Breathiness (air)',
    rawVowelDirect: 'Raw direct mode (No Klatt)',
    resetField: 'Follow base',
    preview: 'Preview timbre',
    stop: 'Stop',
    noSource: 'Pick a default vowel source in Easy Mode to enable preview.',
    readOnlyNote: 'Built-in presets are read-only. Click "Duplicate to edit" to customize a copy.',
    defaultCustomName: (n: number) => `Custom ${n}`,
    builtInNames: { power: 'Power', soft: 'Soft', falsetto: 'Falsetto' } as Record<string, string>,
  },
  ja: {
    title: '音色プリセットエディタ',
    subtitle: '基本プリセット(パワー・ソフト・ファルセット)を確認したり、カスタム音色プリセットを作成・編集できます。保存したプリセットは簡単モードと OpenUtau Voice Color でそのまま使えます。',
    backEasy: '簡単モードに戻る',
    builtInSection: '基本音色プリセット',
    customSection: 'カスタム音色プリセット',
    builtInBadge: '基本',
    newPreset: '新規プリセット',
    duplicate: '複製して編集',
    delete: '削除',
    noCustom: 'カスタムプリセットはまだありません。',
    selectHint: '左からプリセットを選択するか新規作成してください。',
    nameLabel: '表示名',
    suffixLabel: '接尾辞 / OpenUtau Voice Color (英数字推奨)',
    suffixHint: 'サブフォルダ名・alias 接尾辞 (例: _Whisper)・character.yaml subbanks color に使われます。',
    level: '母音強度 (level)',
    material: '素材強度 (material)',
    formantScale: 'ジェンダー / フォルマント',
    consonantLength: '子音長さ倍率',
    consonantGainDb: '子音レベルオフセット',
    vowelRmsDb: '母音出力音量',
    vowelTiltDb: 'スペクトル傾斜 (H1 ↔ 高域)',
    vowelBreathiness: '空気感 (ブレス)',
    rawVowelDirect: '原音直通モード (Klatt 0)',
    resetField: '基本値を使用',
    preview: 'この音色を試聴',
    stop: '停止',
    noSource: '簡単モードで基本母音ソースを選ぶと試聴できます。',
    readOnlyNote: '基本プリセットは直接編集・削除できません。「複製して編集」でカスタムを作成してください。',
    defaultCustomName: (n: number) => `カスタム ${n}`,
    builtInNames: { power: 'パワー', soft: 'ソフト', falsetto: 'ファルセット(裏声)' } as Record<string, string>,
  },
} as const;

const monoOf = (buffer: AudioBuffer) => {
  const out = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i] += d[i] / buffer.numberOfChannels;
  }
  return { samples: out, sampleRate: buffer.sampleRate };
};

const TimbrePresetTab: React.FC<TimbrePresetTabProps> = ({
  audioContext,
  files,
  recipe,
  customPresets,
  onCustomPresetsChange,
  onReturnToEasy,
  isActive,
  monitorGainValue = 1,
}) => {
  const { language } = useLanguage();
  const text = TEXT[language];
  const [selectedId, setSelectedId] = useState<string>('power');
  const [playing, setPlaying] = useState(false);
  const srcRef = useRef<AudioBufferSourceNode | null>(null);

  const stopPreview = useCallback(() => {
    if (srcRef.current) {
      try { srcRef.current.stop(); } catch { /* already stopped */ }
      srcRef.current = null;
    }
    setPlaying(false);
  }, []);

  useEffect(() => {
    if (!isActive) stopPreview();
    return () => stopPreview();
  }, [isActive, stopPreview]);

  const allPresets = useMemo(() => [...BUILT_IN_TIMBRE_PRESETS, ...customPresets], [customPresets]);
  const selectedPreset = useMemo(
    () => allPresets.find(p => p.id === selectedId) ?? BUILT_IN_TIMBRE_PRESETS[0],
    [allPresets, selectedId],
  );
  const isEditable = !selectedPreset.builtIn;
  const vowelFile = useMemo(
    () => files.find(f => f.id === recipe.vowelSourceId) ?? null,
    [files, recipe.vowelSourceId],
  );

  const handleSelect = (id: string) => {
    stopPreview();
    setSelectedId(id);
  };

  const handleCreateCustom = (base?: TimbrePreset) => {
    stopPreview();
    const idx = customPresets.length + 1;
    const id = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const name = base ? `${text.builtInNames[base.id] ?? base.name} Copy` : text.defaultCustomName(idx);
    const suffix = sanitizeTimbreSuffix(base ? `${base.suffix}2` : `Custom${idx}`, `Custom${idx}`);
    const created: TimbrePreset = {
      id,
      name: name.slice(0, 32),
      suffix,
      builtIn: false,
      overrides: base ? { ...base.overrides } : { formantScale: 1.0, consonantGainDb: 0, level: 3, material: 2 },
    };
    onCustomPresetsChange([...customPresets, created]);
    setSelectedId(id);
  };

  const handleDeleteCustom = (id: string) => {
    stopPreview();
    const next = customPresets.filter(p => p.id !== id);
    onCustomPresetsChange(next);
    if (selectedId === id) setSelectedId('power');
  };

  const patchSelected = (patch: Partial<TimbrePreset>) => {
    if (!isEditable) return;
    stopPreview();
    onCustomPresetsChange(
      customPresets.map(p => (p.id === selectedPreset.id ? { ...p, ...patch } : p)),
    );
  };

  const patchOverride = <K extends keyof TimbreOverrides>(key: K, value: TimbreOverrides[K] | undefined) => {
    if (!isEditable) return;
    stopPreview();
    const nextOv: TimbreOverrides = { ...selectedPreset.overrides };
    if (value === undefined) delete nextOv[key];
    else nextOv[key] = value;
    patchSelected({ overrides: nextOv });
  };

  const handlePreview = async () => {
    if (playing) { stopPreview(); return; }
    if (!vowelFile) return;
    if (audioContext.state === 'suspended') await audioContext.resume();
    const vowelMono = monoOf(vowelFile.buffer);
    const consFile = files.find(f => f.id === recipe.consonantSourceId) ?? null;
    const consMono = consFile ? monoOf(consFile.buffer) : undefined;
    const previewSettings: TandokuSettings = applyTimbreToSettings(recipe.settings, selectedPreset);
    const prepared = prepareTandoku(vowelMono, consMono, previewSettings);
    const lang = recipe.language ?? 'ja';
    const entry = lang === 'ko'
      ? (KOREAN_TANDOKU.find(e => e.alias === '가') ?? KOREAN_TANDOKU[0])
      : lang === 'en'
        ? (ENGLISH_PREVIEW_ENTRIES.find(e => e.alias === 'aa') ?? ENGLISH_PREVIEW_ENTRIES[0])
        : (JAPANESE_TANDOKU.find(e => e.alias === 'か') ?? JAPANESE_TANDOKU[0]);
    const rendered = renderTandokuEntry(prepared, entry, previewSettings);
    const gain = gainForPeak(peakOf(rendered.samples), -1);
    const out = new Float32Array(rendered.samples.length);
    for (let i = 0; i < out.length; i++) out[i] = rendered.samples[i] * gain;
    const buf = audioContext.createBuffer(1, out.length, UTAU_SAMPLE_RATE);
    buf.copyToChannel(out, 0);
    const src = audioContext.createBufferSource();
    src.buffer = buf;
    const monitor = audioContext.createGain();
    monitor.gain.value = monitorGainValue;
    src.connect(monitor);
    monitor.connect(audioContext.destination);
    src.onended = () => { if (srcRef.current === src) { srcRef.current = null; setPlaying(false); } };
    src.start();
    srcRef.current = src;
    setPlaying(true);
  };

  const ov = selectedPreset.overrides;

  return (
    <div data-testid="timbre-preset-tab" className="flex flex-1 flex-col gap-5 overflow-y-auto p-6 custom-scrollbar font-sans">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-xl font-black text-slate-800">
            <Palette size={22} className="text-indigo-500" /> {text.title}
          </h2>
          <p className="mt-1 text-xs font-bold text-slate-500">{text.subtitle}</p>
        </div>
        {onReturnToEasy && (
          <button
            type="button"
            data-testid="timbre-return-easy"
            onClick={() => { stopPreview(); onReturnToEasy(); }}
            className="flex shrink-0 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-black text-slate-700 shadow-sm hover:bg-slate-50"
          >
            <ArrowLeft size={14} /> {text.backEasy}
          </button>
        )}
      </div>

      <div className="flex flex-col gap-5 lg:flex-row">
        <div className="flex w-full flex-col gap-4 lg:w-72 lg:shrink-0">
          <div className="space-y-2 rounded-2xl border border-slate-200 bg-white p-3">
            <span className="text-[11px] font-black text-slate-500">{text.builtInSection}</span>
            <div className="space-y-1.5">
              {BUILT_IN_TIMBRE_PRESETS.map(p => (
                <button
                  key={p.id}
                  type="button"
                  data-testid={`timbre-list-${p.id}`}
                  onClick={() => handleSelect(p.id)}
                  className={`flex w-full items-center justify-between rounded-xl border px-3 py-2 text-left text-xs font-black transition-colors ${selectedId === p.id ? 'border-indigo-400 bg-indigo-50 text-indigo-800' : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-indigo-200'}`}
                >
                  <span>{text.builtInNames[p.id] ?? p.name}</span>
                  <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-bold text-slate-500">{p.suffix}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2 rounded-2xl border border-slate-200 bg-white p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-black text-slate-500">{text.customSection}</span>
              <button
                type="button"
                data-testid="timbre-new-custom"
                onClick={() => handleCreateCustom()}
                className="flex items-center gap-1 rounded-lg bg-indigo-600 px-2 py-1 text-[10px] font-black text-white hover:bg-indigo-700"
              >
                <Plus size={12} /> {text.newPreset}
              </button>
            </div>
            {customPresets.length === 0 ? (
              <p className="py-3 text-center text-[11px] font-bold text-slate-400">{text.noCustom}</p>
            ) : (
              <div className="space-y-1.5">
                {customPresets.map(p => (
                  <div
                    key={p.id}
                    className={`flex items-center gap-1 rounded-xl border px-2 py-1.5 transition-colors ${selectedId === p.id ? 'border-indigo-400 bg-indigo-50 text-indigo-800' : 'border-slate-200 bg-slate-50 text-slate-700'}`}
                  >
                    <button
                      type="button"
                      data-testid={`timbre-list-${p.id}`}
                      onClick={() => handleSelect(p.id)}
                      className="min-w-0 flex-1 truncate px-1 text-left text-xs font-black"
                    >
                      {p.name} <span className="font-mono text-[10px] font-bold text-slate-400">({p.suffix})</span>
                    </button>
                    <button
                      type="button"
                      data-testid={`timbre-delete-${p.id}`}
                      onClick={() => handleDeleteCustom(p.id)}
                      aria-label={text.delete}
                      className="rounded p-1 text-slate-400 hover:bg-rose-100 hover:text-rose-600"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="min-w-0 flex-1 space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2">
              <h3 className="text-base font-black text-slate-800">
                {selectedPreset.builtIn ? (text.builtInNames[selectedPreset.id] ?? selectedPreset.name) : selectedPreset.name}
              </h3>
              {selectedPreset.builtIn && (
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-black text-slate-500">
                  {text.builtInBadge}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="timbre-duplicate"
                onClick={() => handleCreateCustom(selectedPreset)}
                className="flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-black text-indigo-700 hover:bg-indigo-100"
              >
                <Copy size={13} /> {text.duplicate}
              </button>
              <button
                type="button"
                data-testid="timbre-preview"
                disabled={!vowelFile}
                onClick={() => void handlePreview()}
                className={`flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-black text-white shadow-sm disabled:opacity-40 ${playing ? 'bg-rose-600 hover:bg-rose-700' : 'bg-indigo-600 hover:bg-indigo-700'}`}
              >
                {playing ? <Square size={12} /> : <Play size={12} />}
                {playing ? text.stop : text.preview}
              </button>
            </div>
          </div>

          {!vowelFile && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-bold text-amber-800">
              {text.noSource}
            </p>
          )}

          {selectedPreset.builtIn && (
            <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] font-bold text-slate-600">
              {text.readOnlyNote}
            </p>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-[11px] font-black text-slate-500">{text.nameLabel}</span>
              <input
                data-testid="timbre-edit-name"
                type="text"
                disabled={!isEditable}
                value={selectedPreset.builtIn ? (text.builtInNames[selectedPreset.id] ?? selectedPreset.name) : selectedPreset.name}
                onChange={e => patchSelected({ name: e.target.value.slice(0, 32) })}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800 disabled:bg-slate-100 disabled:text-slate-500"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-black text-slate-500">{text.suffixLabel}</span>
              <input
                data-testid="timbre-edit-suffix"
                type="text"
                disabled={!isEditable}
                value={selectedPreset.suffix}
                onChange={e => patchSelected({ suffix: sanitizeTimbreSuffix(e.target.value, 'Custom') })}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs font-bold text-slate-800 disabled:bg-slate-100 disabled:text-slate-500"
              />
              <span className="block text-[10px] font-bold text-slate-400">{text.suffixHint}</span>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-4 pt-2 sm:grid-cols-2">
            {([
              { key: 'level', label: text.level, min: 0, max: 5, step: 1, fallback: 3, fmt: (v: number) => `${v} / 5` },
              { key: 'material', label: text.material, min: 0, max: 5, step: 1, fallback: 2, fmt: (v: number) => `${v} / 5` },
              { key: 'formantScale', label: text.formantScale, min: 0.75, max: 1.35, step: 0.01, fallback: 1, fmt: (v: number) => `x${v.toFixed(2)}` },
              { key: 'consonantLength', label: text.consonantLength, min: 0.5, max: 2, step: 0.05, fallback: 1, fmt: (v: number) => `x${v.toFixed(2)}` },
              { key: 'consonantGainDb', label: text.consonantGainDb, min: -12, max: 12, step: 0.5, fallback: 0, fmt: (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB` },
              { key: 'vowelRmsDb', label: text.vowelRmsDb, min: -30, max: -10, step: 0.5, fallback: -18, fmt: (v: number) => `${v.toFixed(1)} dBFS` },
              { key: 'vowelTiltDb', label: text.vowelTiltDb, min: -18, max: 12, step: 0.5, fallback: 0, fmt: (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB` },
              { key: 'vowelBreathiness', label: text.vowelBreathiness, min: 0, max: 1, step: 0.02, fallback: 0, fmt: (v: number) => `${Math.round(v * 100)}%` },
            ] as const).map(spec => {
              const cur = ov[spec.key];
              return (
                <div key={spec.key} className="space-y-1 rounded-xl border border-slate-100 bg-slate-50/70 p-3">
                  <div className="flex items-center justify-between gap-2 text-[11px] font-black text-slate-600">
                    <span>{spec.label}</span>
                    <span className="flex items-center gap-1.5 font-mono text-slate-700">
                      {cur !== undefined ? spec.fmt(cur) : text.resetField}
                      {isEditable && cur !== undefined && (
                        <button
                          type="button"
                          onClick={() => patchOverride(spec.key, undefined)}
                          title={text.resetField}
                          className="text-slate-400 hover:text-indigo-600"
                        >
                          <RotateCcw size={11} />
                        </button>
                      )}
                    </span>
                  </div>
                  <input
                    type="range"
                    disabled={!isEditable}
                    min={spec.min}
                    max={spec.max}
                    step={spec.step}
                    value={cur ?? spec.fallback}
                    onChange={e => patchOverride(spec.key, Number(e.target.value))}
                    className="h-1.5 w-full appearance-none rounded-full bg-slate-200 accent-indigo-500 disabled:opacity-50"
                  />
                </div>
              );
            })}
          </div>

          <label className="flex items-center gap-2 rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs font-bold text-slate-700">
            <input
              type="checkbox"
              disabled={!isEditable}
              checked={Boolean(ov.rawVowelDirect)}
              onChange={e => patchOverride('rawVowelDirect', e.target.checked ? true : undefined)}
            />
            {text.rawVowelDirect}
          </label>
        </div>
      </div>
    </div>
  );
};

export default TimbrePresetTab;
