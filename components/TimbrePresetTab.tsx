import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Copy, Download, Loader2, Music, Palette, Play, Plus, RotateCcw, Square, Trash2, Upload } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import type { AudioFile } from '../types';
import {
  prepareTandoku,
  type TandokuSettings,
} from '../packages/engine-renderer/src/voicebank/build';
import { selectTestPhrase, type TestPhrasePresetId } from '../packages/engine-renderer/src/voicebank/testPhrase';
import {
  VOICEBANK_LANGUAGE_IDS,
  getLanguageAdapter,
  type EasyFormatId,
  type VoicebankLanguageId,
} from '../packages/engine-renderer/src/voicebank/languageAdapter';
import { UTAU_SAMPLE_RATE } from '../packages/engine-renderer/src/utauPcm';
import {
  BUILT_IN_TIMBRE_PRESETS,
  applyTimbreToSettings,
  sanitizeTimbrePresets,
  sanitizeTimbreSuffix,
  type AttackSoftnessId,
  type TimbreOverrides,
  type TimbrePreset,
  type TransitionPresetId,
  type VowelLengthPresetId,
} from '../packages/engine-renderer/src/voicebank/timbrePresets';
import { EasySynthClient } from '../utils/easySynthAsync';
import { triggerBlobDownload } from '../utils/projectStorage';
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

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const PITCH_OPTIONS = Array.from({ length: 37 }, (_, k) => {
  const midi = 48 + k; // C3..C6
  return { label: `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`, hz: Math.round(440 * Math.pow(2, (midi - 69) / 12) * 100) / 100 };
});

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
    exportJson: '내보내기',
    importJson: '가져오기',
    noCustom: '아직 만든 사용자 지정 프리셋이 없습니다.',
    nameLabel: '표시 이름',
    suffixLabel: '접미사 / OpenUtau Voice Color (영문 권장)',
    suffixHint: '서브폴더 이름과 alias 접미사(예: _Whisper) 및 character.yaml subbanks color로 사용됩니다.',
    sectionBasic: '기본 성질',
    sectionResonance: '공명 · 음색 (A)',
    sectionArticulation: '숨결 · 발음 디테일 (B)',
    level: '모음 강도 (level)',
    material: '소재 강도 (material)',
    formantScale: '젠더 / 포먼트 스케일',
    consonantLength: '자음 길이 배율',
    consonantGainDb: '자음 세기 오프셋',
    vowelRmsDb: '모음 출력 음량',
    vowelTiltDb: '스펙트럼 기울기 (H1 ↔ 고역)',
    vowelBreathiness: '공기감 (디브레스 ↔ 숨소리)',
    vowelNasality: '비성 (Nasality)',
    vowelPresenceDb: '프레즌스 (3.1 kHz)',
    vowelH1BoostDb: 'H1 기음 보강',
    vowelDrive: '성대 밀도 (힘 빼기 ↔ 드라이브)',
    vowelHpfEnabled: '저역 컷 (140 Hz HPF · 흉성 저역 제거)',
    vowelLpfEnabled: '고역 컷 (4.8 kHz LPF · 거친 에지 완화)',
    vowelBreathSustain: '지속 구간 숨소리 비율',
    vowelBreathEdge: '어택·릴리스 숨소리 강도',
    transitionPresetLabel: '자음 전이 속도',
    attackSoftnessLabel: '어택 부드러움',
    vowelLengthPresetLabel: '모음 길이',
    flattenPitchLabel: '음 흔들림 펴기',
    rawVowelDirect: '원본 직통 모드 (Klatt 0)',
    toggleBase: '기본값',
    transitionOptions: { sharp: '빠름', normal: '보통', soft: '부드러움' } as Record<TransitionPresetId, string>,
    attackOptions: { crisp: '선명', normal: '보통', soft: '부드러움' } as Record<AttackSoftnessId, string>,
    lengthOptions: { short: '짧게', normal: '보통', long: '길게' } as Record<VowelLengthPresetId, string>,
    resetField: '기본값',
    previewTitle: '음색 미리듣기 (간편 모드 동일)',
    previewPitchLabel: '음계',
    previewLanguageLabel: '언어',
    previewFormatLabel: '형식',
    languages: { ja: '일본어', ko: '한국어', en: '영어' } as Record<VoicebankLanguageId, string>,
    formats: { tandoku: '단독음', cvvc: 'CVVC', vcv: '연속음', 'ko-cvvc': 'CVVC', 'ko-vcv': '연속음', 'ko-cpv': 'C+V', arpasing: 'ARPAsing', 'en-cpv': 'C+V' } as Record<EasyFormatId, string>,
    compareBase: 'A: 기본 듣기',
    compareTimbre: 'B: 현재 음색 듣기',
    rendering: '합성 중...',
    stop: '정지',
    phrasePresets: { twinkle: '반짝반짝 작은 별', consonants: '자음·발음 체크', vowels: '모음 체크', custom: '직접 입력' } as Record<TestPhrasePresetId, string>,
    customLyricsPlaceholder: '예: 가나다라 / あいうえお / cat stop sing',
    cpvPreviewLabel: 'C+V 끊어듣기',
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
    exportJson: 'Export',
    importJson: 'Import',
    noCustom: 'No custom presets yet.',
    nameLabel: 'Display name',
    suffixLabel: 'Suffix / OpenUtau Voice Color (ASCII recommended)',
    suffixHint: 'Used for subfolder names, alias suffixes (e.g. _Whisper), and character.yaml subbanks color.',
    sectionBasic: 'Core balance',
    sectionResonance: 'Resonance & tone (A)',
    sectionArticulation: 'Breath & articulation (B)',
    level: 'Vowel strength (level)',
    material: 'Material strength',
    formantScale: 'Gender / formant scale',
    consonantLength: 'Consonant length',
    consonantGainDb: 'Consonant gain offset',
    vowelRmsDb: 'Vowel RMS level',
    vowelTiltDb: 'Spectral tilt (H1 ↔ bright)',
    vowelBreathiness: 'Breathiness (de-breath ↔ air)',
    vowelNasality: 'Nasality',
    vowelPresenceDb: 'Presence (3.1 kHz)',
    vowelH1BoostDb: 'H1 fundamental boost',
    vowelDrive: 'Vocal density (soften ↔ drive)',
    vowelHpfEnabled: 'Low cut (140 Hz HPF)',
    vowelLpfEnabled: 'High cut (4.8 kHz LPF)',
    vowelBreathSustain: 'Sustain breath ratio',
    vowelBreathEdge: 'Onset/release breath',
    transitionPresetLabel: 'Transition speed',
    attackSoftnessLabel: 'Attack softness',
    vowelLengthPresetLabel: 'Vowel length',
    flattenPitchLabel: 'Flatten pitch wobble',
    rawVowelDirect: 'Raw direct mode (No Klatt)',
    toggleBase: 'Base',
    transitionOptions: { sharp: 'Sharp', normal: 'Normal', soft: 'Soft' } as Record<TransitionPresetId, string>,
    attackOptions: { crisp: 'Crisp', normal: 'Normal', soft: 'Soft' } as Record<AttackSoftnessId, string>,
    lengthOptions: { short: 'Short', normal: 'Normal', long: 'Long' } as Record<VowelLengthPresetId, string>,
    resetField: 'Base',
    previewTitle: 'Timbre Preview (Easy Mode engine)',
    previewPitchLabel: 'Pitch',
    previewLanguageLabel: 'Language',
    previewFormatLabel: 'Format',
    languages: { ja: 'Japanese', ko: 'Korean', en: 'English' } as Record<VoicebankLanguageId, string>,
    formats: { tandoku: 'CV', cvvc: 'CVVC', vcv: 'VCV', 'ko-cvvc': 'CVVC', 'ko-vcv': 'VCV', 'ko-cpv': 'C+V', arpasing: 'ARPAsing', 'en-cpv': 'C+V' } as Record<EasyFormatId, string>,
    compareBase: 'A: Play Base',
    compareTimbre: 'B: Play Timbre',
    rendering: 'Rendering...',
    stop: 'Stop',
    phrasePresets: { twinkle: 'Twinkle Twinkle', consonants: 'Consonants check', vowels: 'Vowels check', custom: 'Custom lyrics' } as Record<TestPhrasePresetId, string>,
    customLyricsPlaceholder: 'e.g. 가나다라 / あいうえお / cat stop sing',
    cpvPreviewLabel: 'C+V style',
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
    exportJson: '書き出し',
    importJson: '読み込み',
    noCustom: 'カスタムプリセットはまだありません。',
    nameLabel: '表示名',
    suffixLabel: '接尾辞 / OpenUtau Voice Color (英数字推奨)',
    suffixHint: 'サブフォルダ名・alias 接尾辞 (例: _Whisper)・character.yaml subbanks color に使われます。',
    sectionBasic: '基本バランス',
    sectionResonance: '共鳴・音色 (A)',
    sectionArticulation: 'ブレス・発音詳細 (B)',
    level: '母音強度 (level)',
    material: '素材強度 (material)',
    formantScale: 'ジェンダー / フォルマント',
    consonantLength: '子音長さ倍率',
    consonantGainDb: '子音レベルオフセット',
    vowelRmsDb: '母音出力音量',
    vowelTiltDb: 'スペクトル傾斜 (H1 ↔ 高域)',
    vowelBreathiness: '空気感 (低減 ↔ ブレス)',
    vowelNasality: '鼻声 (Nasality)',
    vowelPresenceDb: 'プレゼンス (3.1 kHz)',
    vowelH1BoostDb: 'H1 基音ブースト',
    vowelDrive: '声帯密度 (脱力 ↔ ドライブ)',
    vowelHpfEnabled: 'ローカット (140 Hz HPF)',
    vowelLpfEnabled: 'ハイカット (4.8 kHz LPF)',
    vowelBreathSustain: '持続部のブレス比',
    vowelBreathEdge: 'アタック/リリース ブレス',
    transitionPresetLabel: '子音遷移速度',
    attackSoftnessLabel: 'アタックの柔らかさ',
    vowelLengthPresetLabel: '母音長さ',
    flattenPitchLabel: '音揺れ平坦化',
    rawVowelDirect: '原音直通モード (Klatt 0)',
    toggleBase: '基本値',
    transitionOptions: { sharp: '速い', normal: '標準', soft: '柔らかい' } as Record<TransitionPresetId, string>,
    attackOptions: { crisp: '鮮明', normal: '標準', soft: '柔らかい' } as Record<AttackSoftnessId, string>,
    lengthOptions: { short: '短い', normal: '標準', long: '長い' } as Record<VowelLengthPresetId, string>,
    resetField: '基本値',
    previewTitle: '音色プレビュー (簡単モード共通)',
    previewPitchLabel: '音階',
    previewLanguageLabel: '言語',
    previewFormatLabel: '形式',
    languages: { ja: '日本語', ko: '韓国語', en: '英語' } as Record<VoicebankLanguageId, string>,
    formats: { tandoku: '単独音', cvvc: 'CVVC', vcv: '連続音', 'ko-cvvc': 'CVVC', 'ko-vcv': '連続音', 'ko-cpv': 'C+V', arpasing: 'ARPAsing', 'en-cpv': 'C+V' } as Record<EasyFormatId, string>,
    compareBase: 'A: 基本を再生',
    compareTimbre: 'B: 現在の音色を再生',
    rendering: '合成中...',
    stop: '停止',
    phrasePresets: { twinkle: 'きらきら星', consonants: '子音・発音チェック', vowels: '母音チェック', custom: '自由入力' } as Record<TestPhrasePresetId, string>,
    customLyricsPlaceholder: '例: 가나다라 / あいうえお / cat stop sing',
    cpvPreviewLabel: 'C+V 再生',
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
  const [playingMode, setPlayingMode] = useState<'base' | 'timbre' | null>(null);
  const [renderingMode, setRenderingMode] = useState<'base' | 'timbre' | null>(null);
  const [phrasePresetId, setPhrasePresetId] = useState<TestPhrasePresetId>('twinkle');
  const [customLyrics, setCustomLyrics] = useState('');
  const [cpvPreviewStyle, setCpvPreviewStyle] = useState(false);
  const [previewPitchHz, setPreviewPitchHz] = useState<number>(recipe.settings.targetHz);
  const [previewLanguage, setPreviewLanguage] = useState<VoicebankLanguageId>(recipe.language ?? 'ja');
  const [previewFormat, setPreviewFormat] = useState<EasyFormatId>(
    getLanguageAdapter(recipe.language ?? 'ja').resolveFormat(recipe.format),
  );

  const srcRef = useRef<AudioBufferSourceNode | null>(null);
  const synthClientRef = useRef<EasySynthClient | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  if (!synthClientRef.current) synthClientRef.current = new EasySynthClient();

  useEffect(() => {
    setPreviewPitchHz(recipe.settings.targetHz);
  }, [recipe.settings.targetHz]);
  useEffect(() => {
    const lang = recipe.language ?? 'ja';
    setPreviewLanguage(lang);
    setPreviewFormat(getLanguageAdapter(lang).resolveFormat(recipe.format));
  }, [recipe.language, recipe.format]);

  const stopPreview = useCallback(() => {
    if (srcRef.current) {
      try { srcRef.current.stop(); } catch { /* already stopped */ }
      srcRef.current = null;
    }
    synthClientRef.current?.cancelTestPhrase();
    setPlayingMode(null);
    setRenderingMode(null);
  }, []);

  useEffect(() => {
    if (!isActive) stopPreview();
  }, [isActive, stopPreview]);

  useEffect(() => () => {
    stopPreview();
    synthClientRef.current?.dispose();
  }, [stopPreview]);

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
  const consFile = useMemo(
    () => files.find(f => f.id === recipe.consonantSourceId) ?? null,
    [files, recipe.consonantSourceId],
  );
  const previewLangAdapter = useMemo(() => getLanguageAdapter(previewLanguage), [previewLanguage]);
  const phraseSpec = useMemo(
    () => selectTestPhrase(previewLanguage, { ...recipe.settings, targetHz: previewPitchHz }, { presetId: phrasePresetId, customLyrics }),
    [previewLanguage, recipe.settings, previewPitchHz, phrasePresetId, customLyrics],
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

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(customPresets, null, 2)], { type: 'application/json' });
    triggerBlobDownload(blob, 'otonashi-timbre-presets.json');
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const incoming = sanitizeTimbrePresets(parsed);
      if (incoming.length === 0) return;
      const merged = [...customPresets.filter(old => !incoming.some(n => n.id === old.id)), ...incoming];
      onCustomPresetsChange(merged);
      setSelectedId(incoming[0].id);
    } catch {
      /* ignore invalid JSON */
    }
  };

  const playAB = async (mode: 'base' | 'timbre') => {
    if (playingMode === mode || renderingMode === mode) {
      stopPreview();
      return;
    }
    if (!vowelFile) return;
    stopPreview();
    setRenderingMode(mode);
    try {
      if (audioContext.state === 'suspended') await audioContext.resume();
      const baseSettings: TandokuSettings = { ...recipe.settings, targetHz: previewPitchHz };
      const previewSettings = mode === 'timbre' ? applyTimbreToSettings(baseSettings, selectedPreset) : baseSettings;
      const prepared = prepareTandoku(monoOf(vowelFile.buffer), consFile ? monoOf(consFile.buffer) : undefined, previewSettings);
      const r = await synthClientRef.current!.renderTestPhrase(prepared, previewSettings, previewLanguage, {}, {
        presetId: phrasePresetId,
        customLyrics,
        cpvStyle: cpvPreviewStyle || previewFormat === 'ko-cpv' || previewFormat === 'en-cpv',
      });
      if (!r) return;
      const buf = audioContext.createBuffer(1, r.samples.length, UTAU_SAMPLE_RATE);
      buf.copyToChannel(r.samples, 0);
      const src = audioContext.createBufferSource();
      src.buffer = buf;
      const monitor = audioContext.createGain();
      monitor.gain.value = monitorGainValue;
      src.connect(monitor);
      monitor.connect(audioContext.destination);
      src.onended = () => { if (srcRef.current === src) { srcRef.current = null; setPlayingMode(null); } };
      src.start();
      srcRef.current = src;
      setPlayingMode(mode);
    } finally {
      setRenderingMode(cur => (cur === mode ? null : cur));
    }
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
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                data-testid="timbre-export-json"
                disabled={customPresets.length === 0}
                onClick={handleExportJson}
                className="flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-slate-50 py-1 text-[10px] font-black text-slate-600 hover:bg-slate-100 disabled:opacity-40"
              >
                <Download size={11} /> {text.exportJson}
              </button>
              <button
                type="button"
                data-testid="timbre-import-json"
                onClick={() => importRef.current?.click()}
                className="flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-slate-50 py-1 text-[10px] font-black text-slate-600 hover:bg-slate-100"
              >
                <Upload size={11} /> {text.importJson}
              </button>
              <input ref={importRef} type="file" accept=".json,application/json" className="hidden" onChange={e => void handleImportJson(e)} />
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

        <div className="min-w-0 flex-1 space-y-4">
          {/* C(9, 10): Easy Mode test phrase preview + pitch selector + A/B compare */}
          <div data-testid="timbre-preview-panel" className="space-y-2 rounded-2xl border border-indigo-200/80 bg-indigo-50/60 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5 text-xs font-black text-indigo-800">
                  <Music size={14} className="shrink-0 text-indigo-500" />
                  <span>{text.previewTitle}</span>
                  <span className="rounded-full bg-white/80 px-1.5 py-0.5 text-[10px] font-bold text-indigo-600">{phraseSpec.title}</span>
                </div>
                <p className="mt-0.5 truncate text-[11px] font-bold text-slate-600">{phraseSpec.lyrics}</p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-testid="timbre-ab-base"
                  disabled={!vowelFile}
                  onClick={() => void playAB('base')}
                  className={`flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-black shadow-sm transition-colors disabled:opacity-40 ${playingMode === 'base' || renderingMode === 'base' ? 'border-rose-500 bg-rose-600 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`}
                >
                  {renderingMode === 'base' ? <Loader2 size={13} className="animate-spin" /> : playingMode === 'base' ? <Square size={11} /> : <Play size={12} />}
                  {renderingMode === 'base' ? text.rendering : playingMode === 'base' ? text.stop : text.compareBase}
                </button>
                <button
                  type="button"
                  data-testid="timbre-ab-timbre"
                  disabled={!vowelFile}
                  onClick={() => void playAB('timbre')}
                  className={`flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-black text-white shadow-sm transition-colors disabled:opacity-40 ${playingMode === 'timbre' || renderingMode === 'timbre' ? 'bg-rose-600 hover:bg-rose-700' : 'bg-indigo-600 hover:bg-indigo-700'}`}
                >
                  {renderingMode === 'timbre' ? <Loader2 size={13} className="animate-spin" /> : playingMode === 'timbre' ? <Square size={11} /> : <Play size={12} />}
                  {renderingMode === 'timbre' ? text.rendering : playingMode === 'timbre' ? text.stop : text.compareTimbre}
                </button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t border-indigo-200/60 pt-2">
              <select
                data-testid="timbre-phrase-preset"
                value={phrasePresetId}
                onChange={e => { stopPreview(); setPhrasePresetId(e.target.value as TestPhrasePresetId); }}
                className="rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 outline-none focus:border-indigo-400"
              >
                {(['twinkle', 'consonants', 'vowels', 'custom'] as TestPhrasePresetId[]).map(id => (
                  <option key={id} value={id}>{text.phrasePresets[id]}</option>
                ))}
              </select>
              <label className="flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-2 py-1 text-[11px] font-bold text-slate-700">
                <span className="text-[10px] font-black text-indigo-700">{text.previewLanguageLabel}</span>
                <select
                  data-testid="timbre-preview-language"
                  value={previewLanguage}
                  onChange={e => {
                    stopPreview();
                    const nextLang = e.target.value as VoicebankLanguageId;
                    setPreviewLanguage(nextLang);
                    setPreviewFormat(getLanguageAdapter(nextLang).resolveFormat(previewFormat));
                  }}
                  className="bg-transparent text-[11px] font-black text-slate-800 outline-none"
                >
                  {VOICEBANK_LANGUAGE_IDS.map(l => (
                    <option key={l} value={l}>{text.languages[l]}</option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-2 py-1 text-[11px] font-bold text-slate-700">
                <span className="text-[10px] font-black text-indigo-700">{text.previewFormatLabel}</span>
                <select
                  data-testid="timbre-preview-format"
                  value={previewFormat}
                  onChange={e => { stopPreview(); setPreviewFormat(e.target.value as EasyFormatId); }}
                  className="bg-transparent text-[11px] font-black text-slate-800 outline-none"
                >
                  {previewLangAdapter.supportedFormats.map(f => (
                    <option key={f} value={f}>{text.formats[f]}</option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-2 py-1 text-[11px] font-bold text-slate-700">
                <span className="text-[10px] font-black text-indigo-700">{text.previewPitchLabel}</span>
                <select
                  data-testid="timbre-preview-pitch"
                  value={String(PITCH_OPTIONS.find(p => Math.abs(p.hz - previewPitchHz) < 0.5)?.hz ?? previewPitchHz)}
                  onChange={e => { stopPreview(); setPreviewPitchHz(Number(e.target.value)); }}
                  className="bg-transparent text-[11px] font-black text-slate-800 outline-none"
                >
                  {PITCH_OPTIONS.map(p => (
                    <option key={p.label} value={String(p.hz)}>{p.label} ({Math.round(p.hz)} Hz)</option>
                  ))}
                </select>
              </label>
              {phrasePresetId === 'custom' && (
                <input
                  data-testid="timbre-phrase-custom"
                  type="text"
                  value={customLyrics}
                  onChange={e => { stopPreview(); setCustomLyrics(e.target.value); }}
                  placeholder={text.customLyricsPlaceholder}
                  className="min-w-[160px] flex-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 outline-none focus:border-indigo-400"
                />
              )}
              <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-[11px] font-bold text-indigo-800">
                <input
                  type="checkbox"
                  checked={cpvPreviewStyle}
                  onChange={e => { stopPreview(); setCpvPreviewStyle(e.target.checked); }}
                />
                {text.cpvPreviewLabel}
              </label>
            </div>
          </div>

          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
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
              <button
                type="button"
                data-testid="timbre-duplicate"
                onClick={() => handleCreateCustom(selectedPreset)}
                className="flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-black text-indigo-700 hover:bg-indigo-100"
              >
                <Copy size={13} /> {text.duplicate}
              </button>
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

            <div className="space-y-2 border-t border-slate-100 pt-3">
              <span className="text-[11px] font-black text-slate-500">{text.sectionBasic}</span>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {([
                  { key: 'level', label: text.level, min: 0, max: 5, step: 1, fallback: 3, fmt: (v: number) => `${v} / 5` },
                  { key: 'material', label: text.material, min: 0, max: 5, step: 1, fallback: 2, fmt: (v: number) => `${v} / 5` },
                  { key: 'formantScale', label: text.formantScale, min: 0.75, max: 1.35, step: 0.01, fallback: 1, fmt: (v: number) => `x${v.toFixed(2)}` },
                  { key: 'consonantLength', label: text.consonantLength, min: 0.5, max: 2, step: 0.05, fallback: 1, fmt: (v: number) => `x${v.toFixed(2)}` },
                  { key: 'consonantGainDb', label: text.consonantGainDb, min: -12, max: 12, step: 0.5, fallback: 0, fmt: (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB` },
                  { key: 'vowelRmsDb', label: text.vowelRmsDb, min: -30, max: -10, step: 0.5, fallback: -18, fmt: (v: number) => `${v.toFixed(1)} dBFS` },
                ] as const).map(spec => {
                  const cur = ov[spec.key];
                  return (
                    <div key={spec.key} className="space-y-1 rounded-xl border border-slate-100 bg-slate-50/70 p-3">
                      <div className="flex items-center justify-between gap-2 text-[11px] font-black text-slate-600">
                        <span>{spec.label}</span>
                        <span className="flex items-center gap-1.5 font-mono text-slate-700">
                          {cur !== undefined ? spec.fmt(cur) : text.resetField}
                          {isEditable && cur !== undefined && (
                            <button type="button" onClick={() => patchOverride(spec.key, undefined)} title={text.resetField} className="text-slate-400 hover:text-indigo-600">
                              <RotateCcw size={11} />
                            </button>
                          )}
                        </span>
                      </div>
                      <input type="range" disabled={!isEditable} min={spec.min} max={spec.max} step={spec.step} value={cur ?? spec.fallback} onChange={e => patchOverride(spec.key, Number(e.target.value))} className="h-1.5 w-full appearance-none rounded-full bg-slate-200 accent-indigo-500 disabled:opacity-50" />
                    </div>
                  );
                })}
              </div>
              <label className="flex items-center gap-2 rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs font-bold text-slate-700">
                <input type="checkbox" disabled={!isEditable} checked={Boolean(ov.rawVowelDirect)} onChange={e => patchOverride('rawVowelDirect', e.target.checked ? true : undefined)} />
                {text.rawVowelDirect}
              </label>
            </div>

            <div className="space-y-2 border-t border-slate-100 pt-3">
              <span className="text-[11px] font-black text-slate-500">{text.sectionResonance}</span>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {([
                  { key: 'vowelTiltDb', label: text.vowelTiltDb, min: -18, max: 12, step: 0.5, fallback: 0, fmt: (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB` },
                  { key: 'vowelH1BoostDb', label: text.vowelH1BoostDb, min: 0, max: 8, step: 0.5, fallback: 0, fmt: (v: number) => `+${v.toFixed(1)} dB` },
                  { key: 'vowelNasality', label: text.vowelNasality, min: 0, max: 1, step: 0.02, fallback: 0, fmt: (v: number) => `${Math.round(v * 100)}%` },
                  { key: 'vowelPresenceDb', label: text.vowelPresenceDb, min: -6, max: 6, step: 0.5, fallback: 0, fmt: (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} dB` },
                  { key: 'vowelDrive', label: text.vowelDrive, min: -1, max: 1, step: 0.02, fallback: 0, fmt: (v: number) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%` },
                ] as const).map(spec => {
                  const cur = ov[spec.key];
                  return (
                    <div key={spec.key} className="space-y-1 rounded-xl border border-slate-100 bg-slate-50/70 p-3">
                      <div className="flex items-center justify-between gap-2 text-[11px] font-black text-slate-600">
                        <span>{spec.label}</span>
                        <span className="flex items-center gap-1.5 font-mono text-slate-700">
                          {cur !== undefined ? spec.fmt(cur) : text.resetField}
                          {isEditable && cur !== undefined && (
                            <button type="button" onClick={() => patchOverride(spec.key, undefined)} title={text.resetField} className="text-slate-400 hover:text-indigo-600">
                              <RotateCcw size={11} />
                            </button>
                          )}
                        </span>
                      </div>
                      <input type="range" disabled={!isEditable} min={spec.min} max={spec.max} step={spec.step} value={cur ?? spec.fallback} onChange={e => patchOverride(spec.key, Number(e.target.value))} className="h-1.5 w-full appearance-none rounded-full bg-slate-200 accent-indigo-500 disabled:opacity-50" />
                    </div>
                  );
                })}
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="flex items-center gap-2 rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs font-bold text-slate-700">
                  <input type="checkbox" data-testid="timbre-opt-hpf" disabled={!isEditable} checked={Boolean(ov.vowelHpfEnabled)} onChange={e => patchOverride('vowelHpfEnabled', e.target.checked ? true : undefined)} />
                  {text.vowelHpfEnabled}
                </label>
                <label className="flex items-center gap-2 rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs font-bold text-slate-700">
                  <input type="checkbox" data-testid="timbre-opt-lpf" disabled={!isEditable} checked={Boolean(ov.vowelLpfEnabled)} onChange={e => patchOverride('vowelLpfEnabled', e.target.checked ? true : undefined)} />
                  {text.vowelLpfEnabled}
                </label>
              </div>
            </div>

            <div className="space-y-3 border-t border-slate-100 pt-3">
              <span className="text-[11px] font-black text-slate-500">{text.sectionArticulation}</span>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {([
                  { key: 'vowelBreathiness', label: text.vowelBreathiness, min: -1, max: 1, step: 0.02, fallback: 0, fmt: (v: number) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%` },
                  { key: 'vowelBreathSustain', label: text.vowelBreathSustain, min: 0.1, max: 1.2, step: 0.02, fallback: 0.38, fmt: (v: number) => `x${v.toFixed(2)}` },
                  { key: 'vowelBreathEdge', label: text.vowelBreathEdge, min: 0.5, max: 2.5, step: 0.05, fallback: 1.85, fmt: (v: number) => `x${v.toFixed(2)}` },
                ] as const).map(spec => {
                  const cur = ov[spec.key];
                  return (
                    <div key={spec.key} className="space-y-1 rounded-xl border border-slate-100 bg-slate-50/70 p-3">
                      <div className="flex items-center justify-between gap-2 text-[11px] font-black text-slate-600">
                        <span className="truncate">{spec.label}</span>
                        <span className="flex shrink-0 items-center gap-1 font-mono text-slate-700">
                          {cur !== undefined ? spec.fmt(cur) : text.resetField}
                          {isEditable && cur !== undefined && (
                            <button type="button" onClick={() => patchOverride(spec.key, undefined)} title={text.resetField} className="text-slate-400 hover:text-indigo-600">
                              <RotateCcw size={10} />
                            </button>
                          )}
                        </span>
                      </div>
                      <input type="range" disabled={!isEditable} min={spec.min} max={spec.max} step={spec.step} value={cur ?? spec.fallback} onChange={e => patchOverride(spec.key, Number(e.target.value))} className="h-1.5 w-full appearance-none rounded-full bg-slate-200 accent-indigo-500 disabled:opacity-50" />
                    </div>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1.5 rounded-xl border border-slate-100 bg-slate-50/70 p-3">
                  <span className="block text-[11px] font-black text-slate-600">{text.transitionPresetLabel}</span>
                  <div className="grid grid-cols-3 gap-1">
                    {(['sharp', 'normal', 'soft'] as TransitionPresetId[]).map(opt => {
                      const active = (ov.transitionPreset ?? 'normal') === opt;
                      return (
                        <button key={opt} type="button" disabled={!isEditable} onClick={() => patchOverride('transitionPreset', opt === 'normal' ? undefined : opt)} className={`rounded-md py-1 text-[10px] font-black transition-colors disabled:opacity-50 ${active ? 'bg-indigo-600 text-white' : 'border border-slate-200 bg-white text-slate-600'}`}>
                          {text.transitionOptions[opt]}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="space-y-1.5 rounded-xl border border-slate-100 bg-slate-50/70 p-3">
                  <span className="block text-[11px] font-black text-slate-600">{text.attackSoftnessLabel}</span>
                  <div className="grid grid-cols-3 gap-1">
                    {(['crisp', 'normal', 'soft'] as AttackSoftnessId[]).map(opt => {
                      const active = (ov.attackSoftness ?? 'normal') === opt;
                      return (
                        <button key={opt} type="button" disabled={!isEditable} onClick={() => patchOverride('attackSoftness', opt === 'normal' ? undefined : opt)} className={`rounded-md py-1 text-[10px] font-black transition-colors disabled:opacity-50 ${active ? 'bg-indigo-600 text-white' : 'border border-slate-200 bg-white text-slate-600'}`}>
                          {text.attackOptions[opt]}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="space-y-1.5 rounded-xl border border-slate-100 bg-slate-50/70 p-3">
                  <span className="block text-[11px] font-black text-slate-600">{text.vowelLengthPresetLabel}</span>
                  <div className="grid grid-cols-3 gap-1">
                    {(['short', 'normal', 'long'] as VowelLengthPresetId[]).map(opt => {
                      const active = (ov.vowelLengthPreset ?? 'normal') === opt;
                      return (
                        <button key={opt} type="button" disabled={!isEditable} onClick={() => patchOverride('vowelLengthPreset', opt === 'normal' ? undefined : opt)} className={`rounded-md py-1 text-[10px] font-black transition-colors disabled:opacity-50 ${active ? 'bg-indigo-600 text-white' : 'border border-slate-200 bg-white text-slate-600'}`}>
                          {text.lengthOptions[opt]}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <label className="flex items-center gap-2 rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs font-bold text-slate-700">
                <input type="checkbox" data-testid="timbre-opt-flatten" disabled={!isEditable} checked={ov.flattenPitch ?? (recipe.settings.flattenPitch !== false)} onChange={e => patchOverride('flattenPitch', e.target.checked)} />
                {text.flattenPitchLabel}
              </label>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default TimbrePresetTab;
