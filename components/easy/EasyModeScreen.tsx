import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Bookmark, CheckCircle2, CheckSquare, ChevronDown, Dices, Download, Eye, Flame, FolderOpen, HelpCircle, Loader2, Music, Palette, Play, RotateCcw, Scissors, Search, Square, Trash2, Upload, Wand2, X, XCircle } from 'lucide-react';
import { buildZipBlobAsync, type ZipFileInput } from '../../utils/zipAsync';
import { triggerBlobDownload } from '../../utils/projectStorage';
import { useLanguage } from '../../contexts/LanguageContext';
import { useAppFeedback } from '../../contexts/AppFeedbackContext';
import { AudioFile } from '../../types';
import {
  consonantLengthFactor,
  consonantLevelDb,
  consonantLoudnessMatchDb,
  withBankConsonant,
  renderTandokuEntry,
  type EntryOverride,
  type PreparedTandoku,
  type TandokuSettings,
} from '../../packages/engine-renderer/src/voicebank/build';
import type { VowelMode } from '../../packages/engine-renderer/src/voicebank/vowel';
import { JAPANESE_TANDOKU, type TandokuEntry } from '../../packages/engine-renderer/src/voicebank/japanese';
import { KOREAN_TANDOKU } from '../../packages/engine-renderer/src/voicebank/korean';
import { ENGLISH_CC_CLUSTERS, ENGLISH_PREVIEW_ENTRIES, type EnglishVowel } from '../../packages/engine-renderer/src/voicebank/english';
import { FORMAT_ADAPTERS, type BuiltBankLine } from '../../packages/engine-renderer/src/voicebank/formatAdapter';
import { getLanguageAdapter, VOICEBANK_LANGUAGE_IDS } from '../../packages/engine-renderer/src/voicebank/languageAdapter';
import { resolveConsonantSourceId, resolvePreparedVowelSource, resolveVowelSourceId, type ExtraConsonantSources, type ExtraVowelSources } from '../../packages/engine-renderer/src/voicebank/sourceManager';
import { selectTestPhrase, type TestPhrasePresetId } from '../../packages/engine-renderer/src/voicebank/testPhrase';
import { extraEndingVowelKeys, renderSingleExtraPart } from '../../packages/engine-renderer/src/voicebank/extras';
import { EasySynthClient } from '../../utils/easySynthAsync';
import { decodeOtoText, matchFilenameToConsonantKey, matchFilenameToVowelKey, parseOtoIni, type ParsedOtoEntry } from '../../packages/engine-renderer/src/voicebank/otoParser';
import { applyVoicebankPackageExtras } from '../../packages/engine-renderer/src/voicebank/packaging';
import { encodeWav16 } from '../../packages/engine-renderer/src/wav';
import type { CheckIssue, VoicebankCheck } from '../../packages/engine-renderer/src/voicebank/check';
import { computeVoicebankAutoFix, mergeAutoFixSummaries, type AutoFixSummary } from '../../packages/engine-renderer/src/voicebank/autoFix';
import {
  CLARITY_BALANCE_PRESETS,
  applyTrimAndNormalize,
  buildOneClickFixPlan,
  clarityPresetSettingsPatch,
  matchClarityBalanceStep,
  type SourceKind,
  type SourceReasonCode,
  type SourceRecommendation,
} from '../../packages/engine-renderer/src/voicebank/sourceAdvisor';
import {
  generateMultiPitchSuggestions,
  normalizeMultiPitchEntries,
  type MultiPitchEntry,
} from '../../packages/engine-renderer/src/voicebank/prefixMap';
import {
  DEFAULT_TIMBRE_SET,
  applyTimbreToSettings,
  findTimbrePreset,
  listAllTimbrePresets,
} from '../../packages/engine-renderer/src/voicebank/timbrePresets';
import { loadCustomTimbrePresets } from '../../utils/timbreStorage';
import { gainForPeak, peakOf, resamplePcm, UTAU_SAMPLE_RATE } from '../../packages/engine-renderer/src/utauPcm';
import type { BakedEntry } from '../../packages/engine-renderer/src/voicebank/bake';
import { EASY_RENDERER_VERSION, recipeSourceMapping, type BakeRequest, type ConsonantEditRequest, type EasyBankFormat, type EasyBankLanguage, type EasyRecipe, type TractCellEditRequest } from './recipe';
import { useIsMobile } from '../../utils/useIsMobile';
import VoicebankImportModal, { type RegisteredAudioInput } from './VoicebankImportModal';
import EasyQualityHelpModal from './EasyQualityHelpModal';
import SourceRangePickerModal from './SourceRangePickerModal';
import OtoSplitModal from './OtoSplitModal';
import ExportPreviewModal, { type ExportPreviewEntry } from './ExportPreviewModal';
import type { OtoTabSession } from '../OtoEditorTab';
import { TEXT } from './easyText';
import Slider from './EasySlider';
import EasyMultiPitchCard from './EasyMultiPitchCard';
import EasyTimbreSetCard from './EasyTimbreSetCard';
import EasyTestPhraseCard from './EasyTestPhraseCard';
import EasyVoicebankPackageCard, { type VoicebankIconAsset } from './EasyVoicebankPackageCard';
import {
  applyPresetToRecipe,
  createPresetFromRecipe,
  loadRecipePresets,
  saveRecipePresets,
  type EasyRecipePreset,
} from './recipePresets';
import { ENGLISH_TRACT_SET, ENGLISH_VOWEL_SHAPES, JAPANESE_TRACT_SET, KOREAN_TRACT_SET, defaultCellTract, renderLiveTractVowel, type CellTract } from '../../packages/engine-renderer/src/voicebank/tractVowel';
import { cellConsonantSpec } from '../../packages/engine-renderer/src/voicebank/build';

const bakedResampleCache = new WeakMap<AudioBuffer, Float32Array>();

const LINE_COUNT: Record<EasyBankFormat, number> = {
  tandoku: FORMAT_ADAPTERS.tandoku.lineCount,
  cvvc: FORMAT_ADAPTERS.cvvc.lineCount,
  vcv: FORMAT_ADAPTERS.vcv.lineCount,
  'ko-cvvc': FORMAT_ADAPTERS['ko-cvvc'].lineCount,
  'ko-vcv': FORMAT_ADAPTERS['ko-vcv'].lineCount,
  'ko-cpv': FORMAT_ADAPTERS['ko-cpv'].lineCount,
  arpasing: FORMAT_ADAPTERS.arpasing.lineCount,
  'en-cpv': FORMAT_ADAPTERS['en-cpv'].lineCount,
};
const ALIAS_COUNT: Record<EasyBankFormat, number> = {
  tandoku: FORMAT_ADAPTERS.tandoku.aliasCount,
  cvvc: FORMAT_ADAPTERS.cvvc.aliasCount,
  vcv: FORMAT_ADAPTERS.vcv.aliasCount,
  'ko-cvvc': FORMAT_ADAPTERS['ko-cvvc'].aliasCount,
  'ko-vcv': FORMAT_ADAPTERS['ko-vcv'].aliasCount,
  'ko-cpv': FORMAT_ADAPTERS['ko-cpv'].aliasCount,
  arpasing: FORMAT_ADAPTERS.arpasing.aliasCount,
  'en-cpv': FORMAT_ADAPTERS['en-cpv'].aliasCount,
};

/** A recording line of the built bank (CVVC / VCV / ARPAsing), at export loudness. */
type BankLine = BuiltBankLine;

interface EasyModeScreenProps {
  audioContext: AudioContext;
  files: AudioFile[];
  recipe: EasyRecipe;
  onRecipeChange: (recipe: EasyRecipe) => void;
  onUploadFiles: (files: File[]) => Promise<void> | void;
  /** Registers decoded mono PCM buffers directly into the file rack and returns their new ids. */
  onRegisterAudioBuffers?: (items: RegisteredAudioInput[], replacedFileIds?: string[]) => string[];
  isActive: boolean;
  monitorGainValue?: number;
  onOpenInAdvanced: (request: Omit<ConsonantEditRequest, 'token'>) => void;
  /** Opens the cell's vowel in the tract tab, as articulator tracks previewed by this engine. */
  onOpenInTract?: (request: Omit<TractCellEditRequest, 'token'>) => void;
  /** Opens the Advanced tab's Timbre Preset Editor. */
  onOpenTimbreEditor?: () => void;
  /** Shared oto.ini fine-tuning overrides edited in the dedicated 원음설정 tab. */
  otoOverrides?: Record<string, ParsedOtoEntry>;
  onClearOtoOverrides?: () => void;
  /** Lifted packaging options persisted with the project (.otz / autosave). */
  bankIcon?: VoicebankIconAsset | null;
  onBankIconChange?: (icon: VoicebankIconAsset | null) => void;
  includeSampleWav?: boolean;
  onIncludeSampleWavChange?: (include: boolean) => void;
  /** Opens the dedicated 원음설정 tab populated with the current bank's oto.ini entries. */
  onOpenOtoEditor?: (session: OtoTabSession) => void;
  /** Optional ref populated with a direct loader so the 원음설정 tab can pull the Easy Mode bank without exporting a ZIP. */
  otoImportRef?: React.MutableRefObject<(() => Promise<OtoTabSession | null>) | null>;
  /** Exports the cell (at bank loudness) to the rack and opens it in the studio. */
  onOpenInStudio: (cell: { alias: string; samples: Float32Array; gain: number; phonemes: BakeRequest['phonemes']; original: Float32Array }) => void;
}


const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const PITCH_OPTIONS = Array.from({ length: 37 }, (_, k) => {
  const midi = 48 + k; // C3..C6
  return { label: `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`, hz: Math.round(440 * Math.pow(2, (midi - 69) / 12) * 100) / 100 };
});

/** Approximate single-pitch output cost (measured via scripts/bench-multipitch.ts). */
const SINGLE_PITCH_ESTIMATE: Record<EasyBankFormat, { files: number; mb: number }> = {
  tandoku: { files: 294, mb: 10.0 },
  cvvc: { files: 356, mb: 27.0 },
  vcv: { files: 256, mb: 49.0 },
  'ko-cvvc': { files: 888, mb: 77.6 },
  'ko-vcv': { files: 460, mb: 85.0 },
  'ko-cpv': { files: 420, mb: 16.0 },
  arpasing: { files: 232, mb: 38.0 },
  'en-cpv': { files: 90, mb: 6.0 },
};

/** Notes a source can be labelled with by hand: A1 (55 Hz) to C7. */
const SOURCE_PITCH_OPTIONS = Array.from({ length: 64 }, (_, k) => {
  const midi = 33 + k;
  return { label: `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`, hz: Math.round(440 * Math.pow(2, (midi - 69) / 12) * 100) / 100 };
});

/** Mono copy of a rack buffer (channels averaged). */
const monoOf = (buffer: AudioBuffer) => {
  const out = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i] += d[i] / buffer.numberOfChannels;
  }
  return { samples: out, sampleRate: buffer.sampleRate };
};

const EasyModeScreen: React.FC<EasyModeScreenProps> = ({ audioContext, files, recipe, onRecipeChange, onUploadFiles, onRegisterAudioBuffers, isActive, monitorGainValue = 1, onOpenInAdvanced, onOpenInStudio, onOpenInTract, onOpenTimbreEditor, otoOverrides = {}, onClearOtoOverrides, bankIcon: bankIconProp, onBankIconChange, includeSampleWav: includeSampleWavProp, onIncludeSampleWavChange, onOpenOtoEditor, otoImportRef }) => {
  const { language } = useLanguage();
  const feedback = useAppFeedback();
  const text = TEXT[language];
  const { settings } = recipe;
  const synthClientRef = useRef<EasySynthClient | null>(null);
  if (!synthClientRef.current) synthClientRef.current = new EasySynthClient();
  useEffect(() => () => { synthClientRef.current?.dispose(); }, []);

  const [prepared, setPrepared] = useState<PreparedTandoku | null>(null);
  const preparedIdRef = useRef(0);
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeProgress, setAnalyzeProgress] = useState<[number, number] | null>(null);
  /** The last full build: its 음원 점검, bank gain, and worker buildId (reused directly on Export). */
  const [bank, setBank] = useState<{ buildId: number; token: object; check: VoicebankCheck; gain: number; lines: BankLine[] } | null>(null);
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [problemOnly, setProblemOnly] = useState(false);
  const [linesOpen, setLinesOpen] = useState(false);
  const bankLanguage: EasyBankLanguage = recipe.language ?? 'ja';
  const langAdapter = getLanguageAdapter(bankLanguage);
  const format: EasyBankFormat = langAdapter.resolveFormat(recipe.format);
  const includeCc = recipe.includeCc !== false;
  const bankEntries = langAdapter.previewEntries;
  const grid = langAdapter.gridRows();
  const vowelMode: VowelMode = recipe.settings.vowelMode ?? 'loop';
  const [vowelSourcesOpen, setVowelSourcesOpen] = useState(false);
  const [consonantSourcesOpen, setConsonantSourcesOpen] = useState(false);
  const [localBankIcon, setLocalBankIcon] = useState<VoicebankIconAsset | null>(null);
  const [localIncludeSampleWav, setLocalIncludeSampleWav] = useState<boolean>(true);
  const bankIcon = bankIconProp !== undefined ? bankIconProp : localBankIcon;
  const setBankIcon = onBankIconChange ?? setLocalBankIcon;
  const includeSampleWav = includeSampleWavProp !== undefined ? includeSampleWavProp : localIncludeSampleWav;
  const setIncludeSampleWav = onIncludeSampleWavChange ?? setLocalIncludeSampleWav;
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [otoSplitOpen, setOtoSplitOpen] = useState(false);
  const [rangePicker, setRangePicker] = useState<{
    target: 'defaultVowel' | 'vowel' | 'consonant';
    key?: string;
    title: string;
    file: AudioFile;
  } | null>(null);
  const [qualityHelpOpen, setQualityHelpOpen] = useState(false);
  const [bulkNotice, setBulkNotice] = useState<string | null>(null);
  const vowelBulkRef = useRef<HTMLInputElement>(null);
  const consonantBulkRef = useRef<HTMLInputElement>(null);
  const [checking, setChecking] = useState(false);
  const [autoFixSummary, setAutoFixSummary] = useState<AutoFixSummary | null>(null);
  const [sourceAdvice, setSourceAdvice] = useState<SourceRecommendation | null>(null);
  const [advisingSources, setAdvisingSources] = useState(false);
  const [oneClickIncludePitch, setOneClickIncludePitch] = useState(false);
  const [oneClickIncludeTrim, setOneClickIncludeTrim] = useState(false);
  const [oneClickUndo, setOneClickUndo] = useState<{
    recipe: EasyRecipe;
    summaryParts: string[];
  } | null>(null);
  const manualEditsRef = useRef<{
    consonantGainAliases: Set<string>;
    vowelMsAliases: Set<string>;
    vowelModeManual: boolean;
    bankConsonantGainManual: boolean;
  }>({
    consonantGainAliases: new Set(),
    vowelMsAliases: new Set(),
    vowelModeManual: false,
    bankConsonantGainManual: false,
  });
  const autoFixPassRef = useRef(0);
  const isAutoFixUpdateRef = useRef(false);
  const resetManualEdits = () => {
    manualEditsRef.current.consonantGainAliases.clear();
    manualEditsRef.current.vowelMsAliases.clear();
    manualEditsRef.current.vowelModeManual = false;
    manualEditsRef.current.bankConsonantGainManual = false;
  };
  const [exporting, setExporting] = useState(false);
  /** Files encoded so far during an export (Korean CVVC has over 400 files). */
  const [exportProgress, setExportProgress] = useState<[number, number] | null>(null);
  const [exportPreviewOpen, setExportPreviewOpen] = useState(false);
  const [exportPreviewEntries, setExportPreviewEntries] = useState<ExportPreviewEntry[] | null>(null);
  const [exportPreviewLoading, setExportPreviewLoading] = useState(false);
  const [exportPreviewError, setExportPreviewError] = useState<string | null>(null);
  const exportPreviewBuildIdRef = useRef<number | null>(null);
  const [phrasePresetId, setPhrasePresetId] = useState<TestPhrasePresetId>('twinkle');
  const [customLyrics, setCustomLyrics] = useState('');
  const [cpvPreviewStyle, setCpvPreviewStyle] = useState(false);
  const [recipePresets, setRecipePresets] = useState<EasyRecipePreset[]>(() => loadRecipePresets());
  const [selectedPresetId, setSelectedPresetId] = useState<string>('');
  const [newPresetName, setNewPresetName] = useState('');
  const presetFileInputRef = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedAliases, setSelectedAliases] = useState<string[]>([]);
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [gridSearch, setGridSearch] = useState('');
  const [gridFilter, setGridFilter] = useState<'all' | 'issues' | 'edited'>('all');
  const [showAllIssues, setShowAllIssues] = useState(false);
  // 음원 점검 panel open / folded, remembered in this browser.
  const [checkOpen, setCheckOpen] = useState<boolean>(() => {
    try { return localStorage.getItem('otonashi-easy-check-open') !== '0'; } catch { return true; }
  });
  // 바로 듣기 grid open / folded, remembered the same way.
  const [gridOpen, setGridOpen] = useState<boolean>(() => {
    try { return localStorage.getItem('otonashi-easy-grid-open') !== '0'; } catch { return true; }
  });
  const isMobile = useIsMobile();
  const [mobileTab, setMobileTab] = useState<'source' | 'grid' | 'tune'>('source');
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [mobileAcc, setMobileAcc] = useState<{ output: boolean; advanced: boolean; tune: boolean }>({ output: false, advanced: false, tune: false });
  const toggleMobileAcc = (key: 'output' | 'advanced' | 'tune') => setMobileAcc(prev => ({ ...prev, [key]: !prev[key] }));
  const mobileTabLabels = useMemo(() => (
    language === 'ko'
      ? {
          preview: '미리듣기', source: '소스', grid: '그리드', tune: '조정',
          goSource: '소스 등록하러 가기', closeSheet: '닫기', sheetHint: '칸을 누르면 편집 시트가 열립니다.',
          accOutput: '출력 규격 (언어 · 포맷 · 피치)',
          accAdvanced: '고급 음색 · 피치 옵션',
          accTune: '세부 음색 · 프리셋',
        }
      : language === 'ja'
        ? {
            preview: '試聴', source: '素材', grid: 'グリッド', tune: '調整',
            goSource: '素材を登録する', closeSheet: '閉じる', sheetHint: 'マスを押すと編集シートが開きます。',
            accOutput: '出力仕様 (言語・形式・音高)',
            accAdvanced: '詳細音色・ピッチ設定',
            accTune: '詳細音色・プリセット',
          }
        : {
            preview: 'Preview', source: 'Source', grid: 'Grid', tune: 'Tune',
            goSource: 'Go to Source', closeSheet: 'Close', sheetHint: 'Tap a cell to open the editor sheet.',
            accOutput: 'Output (Language · Format · Pitch)',
            accAdvanced: 'Advanced Timbre & Pitch',
            accTune: 'Voice Details & Presets',
          }
  ), [language]);
  const toggleGrid = () => setGridOpen(open => {
    try { localStorage.setItem('otonashi-easy-grid-open', open ? '0' : '1'); } catch { /* storage unavailable */ }
    return !open;
  });
  const toggleCheck = () => setCheckOpen(open => {
    try { localStorage.setItem('otonashi-easy-check-open', open ? '0' : '1'); } catch { /* storage unavailable */ }
    return !open;
  });
  const [playing, setPlaying] = useState<string | null>(null);
  const [renderingPhrase, setRenderingPhrase] = useState(false);
  const [renderingRow, setRenderingRow] = useState<string | null>(null);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const autoSelectRef = useRef(false);
  const uploadRef = useRef<HTMLInputElement>(null);

  const vowelFile = files.find(f => f.id === recipe.vowelSourceId) ?? null;
  const consonantFile = files.find(f => f.id === recipe.consonantSourceId) ?? null;
  const activeVowelSourceIds = useMemo(() => {
    const out: Record<string, string> = {};
    const raw = recipe.vowelSources ?? {};
    for (const v of langAdapter.vowels) {
      const id = raw[v.key];
      if (id && files.some(f => f.id === id)) out[v.key] = id;
    }
    return out;
  }, [recipe.vowelSources, langAdapter.vowels, files]);
  const activeVowelSourceCount = Object.keys(activeVowelSourceIds).length;
  const extraVowelSourcesKey = useMemo(
    () => Object.entries(activeVowelSourceIds).sort(([a], [b]) => a.localeCompare(b)).map(([k, id]) => `${k}:${id}`).join('|'),
    [activeVowelSourceIds],
  );
  const activeConsonantSourceIds = useMemo(() => {
    const out: Record<string, string> = {};
    const raw = recipe.consonantSources ?? {};
    for (const c of langAdapter.consonants) {
      const id = raw[c.key];
      if (id && files.some(f => f.id === id)) out[c.key] = id;
    }
    return out;
  }, [recipe.consonantSources, langAdapter.consonants, files]);
  const activeConsonantSourceCount = Object.keys(activeConsonantSourceIds).length;
  const extraConsonantSourcesKey = useMemo(
    () => Object.entries(activeConsonantSourceIds).sort(([a], [b]) => a.localeCompare(b)).map(([k, id]) => `${k}:${id}`).join('|'),
    [activeConsonantSourceIds],
  );
  const vowelSourceHzKey = useMemo(
    () => Object.entries(settings.vowelSourceHz ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([k, hz]) => `${k}:${hz ?? ''}`).join('|'),
    [settings.vowelSourceHz],
  );

  // The tract tab keeps the render / live callbacks while it is open; they read the bank as it is
  // now (a change made in easy mode meanwhile is heard there too).
  const latestRef = useRef({ recipe, settings, prepared });
  latestRef.current = { recipe, settings, prepared };
  const filesListRef = useRef(files);
  filesListRef.current = files;

  const tractSetFor = (vowelSet: 'ja' | 'ko' | 'en') =>
    vowelSet === 'ko' ? KOREAN_TRACT_SET : vowelSet === 'en' ? ENGLISH_TRACT_SET : JAPANESE_TRACT_SET;

  /** Live sound for the tract tab: a looping steady vowel for one shape, through this bank's engine. */
  const liveVowel = useCallback((vowel: string, vowelSet: 'ja' | 'ko' | 'en') => (shape: Parameters<typeof renderLiveTractVowel>[2], gender: number, level: number) => {
    const { settings: st, prepared: p } = latestRef.current;
    return {
      samples: p ? renderLiveTractVowel(resolvePreparedVowelSource(p, vowel), vowel, shape, gender * (st.formantScale ?? 1), { level, material: st.material, rmsDb: st.vowelRmsDb, mode: st.vowelMode }, tractSetFor(vowelSet)) : new Float32Array(1),
      sampleRate: UTAU_SAMPLE_RATE,
    };
  }, []);

  /** Opens a bank vowel's shape (every cell and line that sings it) in the tract tab. */
  const openVowelInTract = (vowel: string) => {
    if (!prepared || !onOpenInTract) return;
    const vowelSet: 'ja' | 'ko' | 'en' = bankLanguage;
    const set = tractSetFor(vowelSet);
    const entry = vowelSet === 'ko'
      ? KOREAN_TANDOKU.find(e => !e.consonantSpec && !e.coda && e.alias === vowel)!
      : vowelSet === 'en'
        ? ENGLISH_PREVIEW_ENTRIES.find(e => !e.consonant && e.vowelKey === vowel)!
        : JAPANESE_TANDOKU.find(e => !e.consonant && e.vowel === vowel)!;
    const base = settings;
    const shapes: Partial<Record<string, CellTract>> = (
      vowelSet === 'ko' ? base.koreanVowelTracts : vowelSet === 'en' ? base.englishVowelTracts : base.vowelTracts
    ) ?? {};
    onOpenInTract({
      target: 'vowel',
      alias: entry.alias,
      label: entry.label,
      vowel,
      vowelSet,
      tract: shapes[vowel] ?? defaultCellTract(vowel, set),
      base: defaultCellTract(vowel, set),
      level: base.overrides[entry.alias]?.level ?? base.level,
      // Previewed on the vowel's own cell, without any edit of that cell's own vowel.
      render: (tract: CellTract, level: number) => {
        const { settings: curBase, prepared: curPrepared } = latestRef.current;
        if (!curPrepared) return { samples: new Float32Array(1), sampleRate: UTAU_SAMPLE_RATE, vowelStartSec: 0 };
        const { tract: _own, ...own } = curBase.overrides[entry.alias] ?? {};
        const st: TandokuSettings = vowelSet === 'ko'
          ? { ...curBase, koreanVowelTracts: { ...curBase.koreanVowelTracts, [vowel]: tract }, overrides: { ...curBase.overrides, [entry.alias]: own } }
          : vowelSet === 'en'
            ? { ...curBase, englishVowelTracts: { ...curBase.englishVowelTracts, [vowel as EnglishVowel]: tract }, overrides: { ...curBase.overrides, [entry.alias]: own } }
            : { ...curBase, vowelTracts: { ...curBase.vowelTracts, [vowel]: tract }, overrides: { ...curBase.overrides, [entry.alias]: own } };
        const r = renderTandokuEntry(curPrepared, entry, st);
        const v = r.phonemes.find(ph => ph.kind === 'vowel');
        return { samples: r.samples, sampleRate: UTAU_SAMPLE_RATE, vowelStartSec: (v?.start ?? 0) / UTAU_SAMPLE_RATE };
      },
      live: liveVowel(vowel, vowelSet),
    });
  };

  const setSettings = useCallback((patch: Partial<TandokuSettings>) => {
    onRecipeChange({ ...recipe, settings: { ...recipe.settings, ...patch } });
  }, [recipe, onRecipeChange]);

  const setVowelSource = useCallback((vowelKey: string, fileId: string | null) => {
    const next = { ...(recipe.vowelSources ?? {}) };
    if (!fileId) delete next[vowelKey];
    else next[vowelKey] = fileId;
    onRecipeChange({ ...recipe, vowelSources: next });
  }, [recipe, onRecipeChange]);

  const resetLanguageVowelSources = useCallback(() => {
    const next = { ...(recipe.vowelSources ?? {}) };
    const nextHz = { ...(settings.vowelSourceHz ?? {}) };
    for (const v of langAdapter.vowels) {
      delete next[v.key];
      delete nextHz[v.key];
    }
    onRecipeChange({
      ...recipe,
      vowelSources: next,
      settings: { ...settings, vowelSourceHz: Object.keys(nextHz).length > 0 ? nextHz : undefined },
    });
  }, [recipe, settings, langAdapter.vowels, onRecipeChange]);

  const setVowelSourceHz = useCallback((vowelKey: string, hz: number | null) => {
    const next = { ...(settings.vowelSourceHz ?? {}) };
    if (hz === null) delete next[vowelKey];
    else next[vowelKey] = hz;
    setSettings({ vowelSourceHz: Object.keys(next).length > 0 ? next : undefined });
  }, [settings.vowelSourceHz, setSettings]);

  /** Applies one source pitch (or resets to Auto) across every currently assigned per-vowel source. */
  const setAllVowelSourceHz = useCallback((hz: number | null) => {
    const next = { ...(settings.vowelSourceHz ?? {}) };
    if (hz === null) {
      for (const v of langAdapter.vowels) delete next[v.key];
    } else {
      for (const key of Object.keys(activeVowelSourceIds)) next[key] = hz;
    }
    setSettings({ vowelSourceHz: Object.keys(next).length > 0 ? next : undefined });
  }, [settings.vowelSourceHz, langAdapter.vowels, activeVowelSourceIds, setSettings]);

  const setConsonantSource = useCallback((consonantKey: string, fileId: string | null) => {
    const next = { ...(recipe.consonantSources ?? {}) };
    if (!fileId) delete next[consonantKey];
    else next[consonantKey] = fileId;
    onRecipeChange({ ...recipe, consonantSources: next });
  }, [recipe, onRecipeChange]);

  const resetLanguageConsonantSources = useCallback(() => {
    const next = { ...(recipe.consonantSources ?? {}) };
    for (const c of langAdapter.consonants) delete next[c.key];
    onRecipeChange({ ...recipe, consonantSources: next });
  }, [recipe, langAdapter.consonants, onRecipeChange]);

  /** Decodes picked WAV files, registers them in the rack, and auto-maps them to vowels or consonants by filename. */
  const handleBulkSourceUpload = async (picked: File[], kind: 'vowel' | 'consonant') => {
    if (picked.length === 0 || !onRegisterAudioBuffers) return;
    if (audioContext.state === 'suspended') await audioContext.resume();
    const decoded: Array<{ name: string; samples: Float32Array; sampleRate: number; key: string | null }> = [];
    for (const file of picked) {
      try {
        const buf = await audioContext.decodeAudioData(await file.arrayBuffer());
        const m = monoOf(buf);
        const key = kind === 'vowel'
          ? matchFilenameToVowelKey(file.name, bankLanguage)
          : matchFilenameToConsonantKey(file.name, bankLanguage);
        decoded.push({ name: file.name, samples: m.samples, sampleRate: m.sampleRate, key });
      } catch {
        // Ignore undecodable files
      }
    }
    if (decoded.length === 0) return;
    const ids = onRegisterAudioBuffers(decoded.map(d => ({ name: d.name, samples: d.samples, sampleRate: d.sampleRate })));
    let matched = 0;
    if (kind === 'vowel') {
      const next = { ...(recipe.vowelSources ?? {}) };
      let nextDefault = recipe.vowelSourceId;
      decoded.forEach((d, i) => {
        if (!d.key) return;
        next[d.key] = ids[i];
        matched += 1;
        if (!nextDefault && (d.key === 'a' || d.key === 'aa')) nextDefault = ids[i];
      });
      if (!nextDefault && matched > 0) nextDefault = ids[decoded.findIndex(d => d.key !== null)];
      onRecipeChange({ ...recipe, vowelSourceId: nextDefault, vowelSources: next });
      setVowelSourcesOpen(true);
    } else {
      const next = { ...(recipe.consonantSources ?? {}) };
      decoded.forEach((d, i) => {
        if (!d.key) return;
        next[d.key] = ids[i];
        matched += 1;
      });
      onRecipeChange({ ...recipe, consonantSources: next });
      setConsonantSourcesOpen(true);
    }
    setBulkNotice(text.bulkMapResult(matched, picked.length));
    window.setTimeout(() => setBulkNotice(null), 4000);
  };

  const setOverride = (alias: string, patch: Partial<EntryOverride> | null) => {
    const overrides = { ...settings.overrides };
    if (patch === null) {
      delete overrides[alias];
      manualEditsRef.current.consonantGainAliases.delete(alias);
      manualEditsRef.current.vowelMsAliases.delete(alias);
    } else {
      if ('consonantGainDb' in patch) manualEditsRef.current.consonantGainAliases.add(alias);
      if ('vowelMs' in patch) manualEditsRef.current.vowelMsAliases.add(alias);
      const next: EntryOverride = { ...overrides[alias], ...patch };
      (Object.keys(next) as Array<keyof EntryOverride>).forEach(k => { if (next[k] === undefined) delete next[k]; });
      if (Object.keys(next).length === 0) delete overrides[alias];
      else overrides[alias] = next;
    }
    setSettings({ overrides });
  };

  /** Applies one override patch (or reset / reroll) across multiple selected cells at once. */
  const setBulkOverride = (
    aliases: string[],
    patch: Partial<EntryOverride> | null | 'reroll',
    consonantOnly = false,
  ) => {
    const entryByAlias = new Map(bankEntries.map(e => [e.alias, e]));
    const overrides = { ...settings.overrides };
    let changed = false;
    for (const alias of aliases) {
      const entry = entryByAlias.get(alias);
      if (!entry) continue;
      const cur = overrides[alias];
      if (cur?.baked) continue;
      if (consonantOnly && !entry.consonant) continue;
      if (patch === null) {
        manualEditsRef.current.consonantGainAliases.delete(alias);
        manualEditsRef.current.vowelMsAliases.delete(alias);
        if (overrides[alias]) {
          delete overrides[alias];
          changed = true;
        }
      } else if (patch === 'reroll') {
        overrides[alias] = { ...cur, seed: Math.floor(Math.random() * 1e9) };
        changed = true;
      } else {
        if ('consonantGainDb' in patch) manualEditsRef.current.consonantGainAliases.add(alias);
        if ('vowelMs' in patch) manualEditsRef.current.vowelMsAliases.add(alias);
        const next: EntryOverride = { ...cur, ...patch };
        (Object.keys(next) as Array<keyof EntryOverride>).forEach(k => { if (next[k] === undefined) delete next[k]; });
        if (Object.keys(next).length === 0) delete overrides[alias];
        else overrides[alias] = next;
        changed = true;
      }
    }
    if (changed) setSettings({ overrides });
  };

  // A file dropped here becomes the vowel source once the rack has it.
  useEffect(() => {
    if (!autoSelectRef.current || files.length === 0) return;
    autoSelectRef.current = false;
    onRecipeChange({ ...recipe, vowelSourceId: files[files.length - 1].id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files]);

  // Background source recommendation scan across rack files (debounced; independent from slider edits).
  const rackIdsKey = useMemo(() => files.map(f => `${f.id}:${f.buffer.length}`).join('|'), [files]);
  useEffect(() => {
    if (files.length === 0) {
      setSourceAdvice(null);
      setAdvisingSources(false);
      return;
    }
    const signal = { cancelled: false };
    setAdvisingSources(true);
    const t = window.setTimeout(() => {
      const inputs = files.map(f => {
        const mono = monoOf(f.buffer);
        return { id: f.id, name: f.name, samples: mono.samples, sampleRate: mono.sampleRate };
      });
      void synthClientRef.current!.adviseSources(
        inputs,
        {
          targetHz: settings.targetHz,
          currentVowelId: recipe.vowelSourceId,
          currentConsonantId: recipe.consonantSourceId,
        },
        signal,
      ).then(res => {
        if (signal.cancelled) return;
        if (res) setSourceAdvice(res);
        setAdvisingSources(false);
      }).catch(() => {
        if (!signal.cancelled) setAdvisingSources(false);
      });
    }, 250);
    return () => {
      signal.cancelled = true;
      synthClientRef.current?.cancelAdviseSources();
      window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rackIdsKey, settings.targetHz, recipe.vowelSourceId, recipe.consonantSourceId]);

  // Step 1: analyse and pitch the default + per-vowel + per-consonant sources in the background worker.
  useEffect(() => {
    if (!vowelFile) {
      preparedIdRef.current = 0;
      setPrepared(null);
      setBank(null);
      setAnalyzeProgress(null);
      return;
    }
    setAnalyzing(true);
    setAnalyzeProgress(null);
    const signal = { cancelled: false };
    let activeJobId: number | null = null;
    const t = window.setTimeout(() => {
      // Deduplicate mono PCM by fileId so shared sources (e.g. 5 Japanese vowels mapped to 16 English vowels)
      // transfer once and hit sourceManager's Float32Array reference cache instead of re-analyzing redundantly.
      const monoById = new Map<string, { samples: Float32Array; sampleRate: number }>();
      const getMono = (f: AudioFile) => {
        let hit = monoById.get(f.id);
        if (!hit) {
          hit = monoOf(f.buffer);
          monoById.set(f.id, hit);
        }
        return hit;
      };
      const extraSources: ExtraVowelSources = {};
      let hasExtra = false;
      for (const [vowelKey, fileId] of Object.entries(activeVowelSourceIds)) {
        const f = files.find(x => x.id === fileId);
        if (!f) continue;
        extraSources[vowelKey] = getMono(f);
        hasExtra = true;
      }
      const extraConsonants: ExtraConsonantSources = {};
      let hasExtraCons = false;
      for (const [cKey, fileId] of Object.entries(activeConsonantSourceIds)) {
        const f = files.find(x => x.id === fileId);
        if (!f) continue;
        extraConsonants[cKey] = getMono(f);
        hasExtraCons = true;
      }
      void synthClientRef.current!.prepare(
        {
          vowel: getMono(vowelFile),
          consonant: consonantFile ? getMono(consonantFile) : undefined,
          settings,
          extraVowelSources: hasExtra ? extraSources : undefined,
          extraConsonantSources: hasExtraCons ? extraConsonants : undefined,
        },
        {
          signal,
          onJobStart: id => { activeJobId = id; },
          onProgress: (done, total) => {
            if (!signal.cancelled && total > 1) setAnalyzeProgress([done, total]);
          },
        },
      ).then(res => {
        if (signal.cancelled) return;
        if (res) {
          preparedIdRef.current = res.preparedId;
          resetManualEdits();
          autoFixPassRef.current = 0;
          setAutoFixSummary(null);
          setPrepared(res.prepared);
          setRuntimeError(null);
        }
        setAnalyzing(false);
        setAnalyzeProgress(null);
      }).catch(err => {
        if (!signal.cancelled) {
          setAnalyzing(false);
          setAnalyzeProgress(null);
          const msg = err instanceof Error ? err.message : String(err);
          setRuntimeError(`${text.errorAnalyze}: ${msg}`);
        }
      });
    }, 30);
    return () => {
      signal.cancelled = true;
      if (activeJobId !== null) synthClientRef.current?.cancelJob(activeJobId);
      window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vowelFile, consonantFile, extraVowelSourcesKey, extraConsonantSourcesKey, vowelSourceHzKey, settings.targetHz, settings.sourceHz, settings.flattenPitch]);

  /** Baked cells' audio, read from their rack files (mono, 44.1 kHz, bank gain divided out). */
  const bakedAudio = useMemo(() => {
    const map: Record<string, BakedEntry> = {};
    const fileMap = new Map<string, AudioFile>(files.map(f => [f.id, f]));
    for (const [alias, o] of Object.entries(settings.overrides) as Array<[string, EntryOverride]>) {
      if (!o.baked) continue;
      const file = fileMap.get(o.baked.fileId);
      if (!file) continue;
      let base44 = bakedResampleCache.get(file.buffer);
      if (!base44) {
        const mono = monoOf(file.buffer);
        base44 = mono.sampleRate === UTAU_SAMPLE_RATE
          ? mono.samples
          : resamplePcm(mono.samples, mono.sampleRate, UTAU_SAMPLE_RATE);
        bakedResampleCache.set(file.buffer, base44);
      }
      const g = o.baked.gain > 0 ? 1 / o.baked.gain : 1;
      const scaled = g === 1 ? base44 : new Float32Array(base44.length);
      if (g !== 1) {
        for (let i = 0; i < base44.length; i++) scaled[i] = base44[i] * g;
      }
      map[alias] = { samples: scaled, phonemes: o.baked.phonemes };
    }
    return map;
  }, [files, settings.overrides]);

  /** Identity token representing the exact current inputs to a whole-bank build (used to avoid rebuilding on Export). */
  const buildInputToken = useMemo(() => ({}), [prepared, settings, bakedAudio, format, bankLanguage, includeCc]);

  /**
   * Builds and checks the whole bank for the current language and format in the background Web Worker.
   */
  const buildBank = async (
    p: PreparedTandoku,
    token: object,
    signal?: { cancelled: boolean },
    onJobStart?: (jobId: number) => void,
  ) => {
    const showProgress = format !== 'tandoku' || bankLanguage === 'ko';
    const r = await synthClientRef.current!.buildBank(
      {
        preparedId: preparedIdRef.current,
        prepared: p,
        settings,
        language: bankLanguage,
        format,
        includeCc,
        baked: bakedAudio,
        reportProgress: showProgress,
      },
      {
        signal,
        onJobStart,
        onProgress: showProgress ? (done, total) => setProgress([done, total]) : undefined,
      },
    );
    if (showProgress) setProgress(null);
    return r ? { ...r, token } : null;
  };

  // Whole bank + 음원 점검, debounced while the user is moving sliders, off the main thread.
  // Automatically resolves fixable warnings (level-ratio, short-vowel, stretchable short source,
  // shimmer seams) unless the user manually edited the affected slider.
  useEffect(() => {
    if (!prepared) return;
    const isAutoPass = isAutoFixUpdateRef.current;
    isAutoFixUpdateRef.current = false;
    if (!isAutoPass) {
      autoFixPassRef.current = 0;
      setAutoFixSummary(null);
    }
    setChecking(true);
    const signal = { cancelled: false };
    let activeJobId: number | null = null;
    const t = window.setTimeout(() => {
      void buildBank(prepared, buildInputToken, signal, id => { activeJobId = id; }).then(result => {
        if (signal.cancelled) return;
        if (result) {
          setBank(result);
          setRuntimeError(null);
          if (result.check.warnings > 0 && autoFixPassRef.current < 2) {
            const lineNameByAlias = new Map<string, string>();
            for (const l of result.lines ?? []) {
              lineNameByAlias.set(l.name, l.name);
              for (const a of l.aliases) lineNameByAlias.set(a, l.name);
            }
            const fix = computeVoicebankAutoFix(
              result.check,
              latestRef.current.settings,
              prepared,
              manualEditsRef.current,
              lineNameByAlias,
            );
            if (fix.changed) {
              autoFixPassRef.current += 1;
              isAutoFixUpdateRef.current = true;
              setAutoFixSummary(prev => mergeAutoFixSummaries(prev, fix.summary));
              onRecipeChange({ ...latestRef.current.recipe, settings: fix.settings });
              return;
            }
          }
        }
        setChecking(false);
      }).catch(err => {
        if (!signal.cancelled) {
          setChecking(false);
          const msg = err instanceof Error ? err.message : String(err);
          setRuntimeError(`${text.errorBuild}: ${msg}`);
        }
      });
    }, isAutoPass ? 50 : 600);
    return () => {
      signal.cancelled = true;
      if (activeJobId !== null) synthClientRef.current?.cancelJob(activeJobId);
      window.clearTimeout(t);
      setProgress(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildInputToken]);

  const issuesByAlias = useMemo(() => {
    const map = new Map<string, CheckIssue[]>();
    for (const issue of bank?.check.issues ?? []) {
      if (!issue.alias) continue;
      map.set(issue.alias, [...(map.get(issue.alias) ?? []), issue]);
    }
    return map;
  }, [bank]);

  const stop = useCallback(() => {
    if (sourceRef.current) {
      try { sourceRef.current.stop(); } catch { /* already stopped */ }
      sourceRef.current = null;
    }
    setPlaying(null);
  }, []);

  /** Stops any active preview playback and cancels in-flight phrase/row renders immediately. */
  const stopAllPreview = useCallback(() => {
    stop();
    synthClientRef.current?.cancelTestPhrase();
    setRenderingPhrase(false);
    setRenderingRow(null);
  }, [stop]);

  const timbreCustomPresets = useMemo(
    () => recipe.timbreSet?.customPresets ?? loadCustomTimbrePresets(),
    [recipe.timbreSet?.customPresets],
  );
  const allTimbrePresets = useMemo(
    () => listAllTimbrePresets(timbreCustomPresets),
    [timbreCustomPresets],
  );
  const timbreSet = useMemo(
    () => recipe.timbreSet ?? { ...DEFAULT_TIMBRE_SET, customPresets: timbreCustomPresets },
    [recipe.timbreSet, timbreCustomPresets],
  );
  const timbreExportPresets = useMemo(
    () => timbreSet.enabled
      ? allTimbrePresets.filter(p => timbreSet.selectedPresetIds.includes(p.id))
      : [],
    [timbreSet.enabled, timbreSet.selectedPresetIds, allTimbrePresets],
  );
  const activeTimbrePreset = useMemo(
    () => findTimbrePreset(timbreSet.activePresetId, timbreCustomPresets),
    [timbreSet.activePresetId, timbreCustomPresets],
  );
  const previewSettings = useMemo(
    () => applyTimbreToSettings(settings, activeTimbrePreset),
    [settings, activeTimbrePreset],
  );
  const timbreLabel = useCallback(
    (p: { id: string; name: string; builtIn?: boolean }) => (p.builtIn ? (text.timbreBuiltInNames[p.id] ?? p.name) : p.name),
    [text.timbreBuiltInNames],
  );

  const selectPreviewPitch = useCallback((hz: number) => {
    stopAllPreview();
    setSettings({ targetHz: hz });
  }, [stopAllPreview, setSettings]);

  const selectPreviewTimbre = useCallback((presetId: string | null) => {
    stopAllPreview();
    onRecipeChange({
      ...recipe,
      timbreSet: { ...timbreSet, activePresetId: presetId },
    });
  }, [stopAllPreview, recipe, timbreSet, onRecipeChange]);

  const toggleTimbreExportId = useCallback((presetId: string) => {
    const exists = timbreSet.selectedPresetIds.includes(presetId);
    const nextIds = exists
      ? timbreSet.selectedPresetIds.filter(id => id !== presetId)
      : [...timbreSet.selectedPresetIds, presetId];
    onRecipeChange({
      ...recipe,
      timbreSet: {
        ...timbreSet,
        selectedPresetIds: nextIds,
        enabled: timbreSet.enabled && nextIds.length > 0,
      },
    });
  }, [recipe, timbreSet, onRecipeChange]);

  useEffect(() => {
    if (!isActive) stopAllPreview();
  }, [isActive, stopAllPreview]);

  // Immediately stop any active preview when switching pitch, language, format, or preview preset tabs.
  const prevPreviewContextRef = useRef({
    targetHz: settings.targetHz,
    bankLanguage,
    format,
    phrasePresetId,
    cpvPreviewStyle,
  });
  useEffect(() => {
    const prev = prevPreviewContextRef.current;
    if (
      prev.targetHz !== settings.targetHz
      || prev.bankLanguage !== bankLanguage
      || prev.format !== format
      || prev.phrasePresetId !== phrasePresetId
      || prev.cpvPreviewStyle !== cpvPreviewStyle
    ) {
      stopAllPreview();
      prevPreviewContextRef.current = { targetHz: settings.targetHz, bankLanguage, format, phrasePresetId, cpvPreviewStyle };
    }
  }, [settings.targetHz, bankLanguage, format, phrasePresetId, cpvPreviewStyle, stopAllPreview]);

  const playSamples = useCallback(async (samples: Float32Array, key: string) => {
    stop();
    if (audioContext.state === 'suspended') await audioContext.resume();
    const buffer = audioContext.createBuffer(1, samples.length, UTAU_SAMPLE_RATE);
    buffer.copyToChannel(samples, 0);
    const src = audioContext.createBufferSource();
    src.buffer = buffer;
    const monitor = audioContext.createGain();
    monitor.gain.value = monitorGainValue;
    src.connect(monitor);
    monitor.connect(audioContext.destination);
    src.onended = () => { if (sourceRef.current === src) { sourceRef.current = null; setPlaying(null); } };
    src.start();
    sourceRef.current = src;
    setPlaying(key);
  }, [audioContext, monitorGainValue, stop]);

  /** A cell at export loudness (the bank-wide gain, or its own peak before the bank is built). */
  const renderCell = useCallback((entry: TandokuEntry) => {
    if (!prepared) return null;
    const r = renderTandokuEntry(prepared, entry, previewSettings, bakedAudio[entry.alias]);
    const gain = bank?.gain ?? gainForPeak(peakOf(r.samples), -1);
    for (let i = 0; i < r.samples.length; i++) r.samples[i] *= gain;
    return { ...r, gain };
  }, [prepared, previewSettings, bank, bakedAudio]);

  const openInStudio = (entry: TandokuEntry) => {
    if (!prepared) return;
    const original = renderTandokuEntry(prepared, entry, settings, bakedAudio[entry.alias]);
    const exported = renderCell(entry)!;
    onOpenInStudio({ alias: entry.alias, samples: exported.samples, gain: exported.gain, phonemes: original.phonemes, original: original.samples });
  };

  const playCell = (entry: TandokuEntry) => {
    setSelected(entry.alias);
    setSelectedAliases([entry.alias]);
    const r = renderCell(entry);
    if (r) void playSamples(r.samples, entry.alias);
  };

  const handleCellClick = (entry: TandokuEntry, e: React.MouseEvent) => {
    if (e.shiftKey && selected) {
      const idxA = bankEntries.findIndex(x => x.alias === selected);
      const idxB = bankEntries.findIndex(x => x.alias === entry.alias);
      if (idxA >= 0 && idxB >= 0) {
        const [lo, hi] = idxA <= idxB ? [idxA, idxB] : [idxB, idxA];
        const range = bankEntries.slice(lo, hi + 1).map(x => x.alias);
        setSelectedAliases(prev => Array.from(new Set(e.ctrlKey || e.metaKey || multiSelectMode ? [...prev, ...range] : range)));
        setSelected(entry.alias);
        if (isMobile) setMobileSheetOpen(true);
        const r = renderCell(entry);
        if (r) void playSamples(r.samples, entry.alias);
        return;
      }
    }
    if (e.ctrlKey || e.metaKey || multiSelectMode) {
      setSelectedAliases(prev => {
        const exists = prev.includes(entry.alias);
        const next = exists ? prev.filter(a => a !== entry.alias) : [...prev, entry.alias];
        setSelected(exists ? (next[next.length - 1] ?? null) : entry.alias);
        return next;
      });
      if (isMobile) setMobileSheetOpen(true);
      const r = renderCell(entry);
      if (r) void playSamples(r.samples, entry.alias);
      return;
    }
    playCell(entry);
    if (isMobile) setMobileSheetOpen(true);
  };

  const toggleRowSelection = (cells: Array<TandokuEntry | null>) => {
    const rowAliases = cells.filter((c): c is TandokuEntry => c !== null).map(c => c.alias);
    if (rowAliases.length === 0) return;
    setSelectedAliases(prev => {
      const prevSet = new Set(prev);
      const allSelected = rowAliases.every(a => prevSet.has(a));
      const next = allSelected
        ? prev.filter(a => !rowAliases.includes(a))
        : Array.from(new Set([...prev, ...rowAliases]));
      setSelected(allSelected ? (next[next.length - 1] ?? null) : rowAliases[0]);
      return next;
    });
  };

  const playVowelPreview = (vowelKey: string) => {
    const entry = bankLanguage === 'ko'
      ? KOREAN_TANDOKU.find(e => !e.consonantSpec && !e.coda && e.alias === vowelKey)
      : bankLanguage === 'en'
        ? ENGLISH_PREVIEW_ENTRIES.find(e => !e.consonant && e.vowelKey === vowelKey)
        : JAPANESE_TANDOKU.find(e => !e.consonant && e.vowel === vowelKey);
    if (!entry) return;
    const key = `vsrc:${vowelKey}`;
    if (playing === key) { stop(); return; }
    const r = renderCell(entry);
    if (r) void playSamples(r.samples, key);
  };

  const playConsonantPreview = (consonantKey: string, previewAlias?: string) => {
    if (!previewAlias) return;
    const entry = bankEntries.find(e => e.alias === previewAlias);
    if (!entry) return;
    const key = `csrc:${consonantKey}`;
    if (playing === key) { stop(); return; }
    const r = renderCell(entry);
    if (r) void playSamples(r.samples, key);
  };

  const phraseSpec = useMemo(
    () => selectTestPhrase(bankLanguage, settings, { presetId: phrasePresetId, customLyrics }),
    [bankLanguage, settings, phrasePresetId, customLyrics],
  );
  const clarityBalanceStep = matchClarityBalanceStep(settings);

  const applyClarityBalance = (step: number) => {
    manualEditsRef.current.bankConsonantGainManual = false;
    setSettings(clarityPresetSettingsPatch(step));
  };

  const activeVowelProfile = useMemo(
    () => (vowelFile && sourceAdvice ? sourceAdvice.profiles.find(p => p.id === vowelFile.id) ?? null : null),
    [vowelFile, sourceAdvice],
  );
  const betterVowelProfile = useMemo(
    () => (sourceAdvice?.currentVowelBetterCandidateId ? sourceAdvice.profiles.find(p => p.id === sourceAdvice.currentVowelBetterCandidateId) ?? null : null),
    [sourceAdvice],
  );
  const suggestedConsonantProfile = useMemo(
    () => (sourceAdvice?.currentConsonantCandidateId ? sourceAdvice.profiles.find(p => p.id === sourceAdvice.currentConsonantCandidateId) ?? null : null),
    [sourceAdvice],
  );
  const oneClickPlan = useMemo(
    () => (activeVowelProfile ? buildOneClickFixPlan(activeVowelProfile, settings, { includePitch: oneClickIncludePitch, includeTrim: oneClickIncludeTrim }) : null),
    [activeVowelProfile, settings, oneClickIncludePitch, oneClickIncludeTrim],
  );

  const applyOneClickFix = () => {
    if (!oneClickPlan || !vowelFile) return;
    const prevRecipe: EasyRecipe = {
      ...recipe,
      settings: { ...settings, overrides: { ...settings.overrides } },
    };
    const nextSettings: TandokuSettings = { ...settings, ...oneClickPlan.settingsPatch };
    let nextVowelSourceId = recipe.vowelSourceId;
    const summaryParts: string[] = [];

    for (const action of oneClickPlan.actions) {
      if (action.group === 'pitch' && !oneClickIncludePitch) continue;
      if (action.group === 'trim' && !oneClickIncludeTrim) continue;
      const fmt = text.oneClickActionLabels[action.kind];
      summaryParts.push(fmt ? fmt(action.fromValue, action.toValue) : `${action.kind}: ${action.toValue}`);
    }

    if (oneClickIncludeTrim && oneClickPlan.trimSuggestion && onRegisterAudioBuffers) {
      const mono = monoOf(vowelFile.buffer);
      const processed = applyTrimAndNormalize(mono.samples, mono.sampleRate, oneClickPlan.trimSuggestion, -1);
      const baseName = vowelFile.name.replace(/\.[^.]+$/, '');
      const [newId] = onRegisterAudioBuffers([{
        name: `${baseName}_fixed.wav`,
        samples: processed,
        sampleRate: mono.sampleRate,
      }]);
      if (newId) nextVowelSourceId = newId;
    }

    if (summaryParts.length === 0) return;
    if ('vowelMode' in oneClickPlan.settingsPatch) manualEditsRef.current.vowelModeManual = false;
    if ('consonantGainDb' in oneClickPlan.settingsPatch) manualEditsRef.current.bankConsonantGainManual = false;
    setOneClickUndo({ recipe: prevRecipe, summaryParts });
    setOneClickIncludePitch(false);
    setOneClickIncludeTrim(false);
    onRecipeChange({
      ...recipe,
      vowelSourceId: nextVowelSourceId,
      settings: nextSettings,
    });
  };

  const applyRecommendedSource = (role: 'vowel' | 'consonant', fileId: string) => {
    const prevRecipe: EasyRecipe = {
      ...recipe,
      settings: { ...settings, overrides: { ...settings.overrides } },
    };
    const targetFile = files.find(f => f.id === fileId);
    if (!targetFile) return;
    if (role === 'vowel') {
      setOneClickUndo({ recipe: prevRecipe, summaryParts: [`${text.vowelSource}: ${targetFile.name}`] });
      onRecipeChange({ ...recipe, vowelSourceId: fileId });
    } else {
      setOneClickUndo({ recipe: prevRecipe, summaryParts: [`${text.consonantSource}: ${targetFile.name}`] });
      onRecipeChange({ ...recipe, consonantSourceId: fileId });
    }
  };

  const undoOneClickFix = () => {
    if (!oneClickUndo) return;
    const prev = oneClickUndo.recipe;
    setOneClickUndo(null);
    onRecipeChange(prev);
  };

  const playExtraPart = (alias: string) => {
    const key = `extra:${alias}`;
    if (playing === key) { stop(); return; }
    if (!prepared) return;
    const part = renderSingleExtraPart(prepared, settings, bankLanguage, alias, bank?.gain ?? 1);
    if (!part) return;
    const p = peakOf(part.samples);
    const out = p > 0.99 ? part.samples.map(v => v * (0.89 / p)) : part.samples;
    void playSamples(out, key);
  };

  const playTestPhrase = async () => {
    if (playing === 'test-phrase') { stop(); return; }
    if (renderingPhrase) {
      synthClientRef.current?.cancelTestPhrase();
      setRenderingPhrase(false);
      return;
    }
    if (!prepared) return;
    stop();
    setRenderingRow(null);
    setRenderingPhrase(true);
    try {
      const r = await synthClientRef.current!.renderTestPhrase(prepared, previewSettings, bankLanguage, bakedAudio, {
        presetId: phrasePresetId,
        customLyrics,
        cpvStyle: cpvPreviewStyle,
      });
      if (r) {
        setRuntimeError(null);
        void playSamples(r.samples, 'test-phrase');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setRuntimeError(`${text.errorPreview}: ${msg}`);
    } finally {
      setRenderingPhrase(false);
    }
  };

  const playRow = async (row: string) => {
    if (renderingRow === row) {
      synthClientRef.current?.cancelTestPhrase();
      setRenderingRow(null);
      return;
    }
    if (!prepared) return;
    const gridRow = grid.find(g => g.row === row);
    const entries = gridRow ? gridRow.cells.filter((c): c is TandokuEntry => c !== null) : bankEntries.filter(e => e.row === row);
    if (entries.length === 0) return;
    stop();
    setRenderingPhrase(false);
    setRenderingRow(row);
    try {
      const samples = await synthClientRef.current!.renderRow(prepared, entries, previewSettings, bakedAudio, bank?.gain);
      if (samples) {
        setRuntimeError(null);
        void playSamples(samples, `row:${row}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setRuntimeError(`${text.errorPreview}: ${msg}`);
    } finally {
      setRenderingRow(cur => (cur === row ? null : cur));
    }
  };

  const bakedCount = useMemo(
    () => (Object.values(settings.overrides) as EntryOverride[]).filter(ov => Boolean(ov?.baked)).length,
    [settings.overrides],
  );

  const clearAllBaked = () => {
    const nextOverrides: Record<string, EntryOverride> = {};
    for (const [alias, ov] of Object.entries(settings.overrides) as Array<[string, EntryOverride]>) {
      if (!ov) continue;
      const { baked: _b, ...rest } = ov;
      if (Object.keys(rest).length > 0) nextOverrides[alias] = rest;
    }
    setSettings({ overrides: nextOverrides });
  };

  const multiPitchPitches = useMemo(
    () => normalizeMultiPitchEntries(recipe.multiPitch?.pitches ?? []),
    [recipe.multiPitch?.pitches],
  );
  const multiPitchEnabled = Boolean(recipe.multiPitch?.enabled) && multiPitchPitches.length >= 2;
  const [addPitchHz, setAddPitchHz] = useState<string>(String(PITCH_OPTIONS[17]?.hz ?? 349.23));

  const updateMultiPitch = useCallback((enabled: boolean, pitches: MultiPitchEntry[]) => {
    const normalized = normalizeMultiPitchEntries(pitches).slice(0, 4);
    onRecipeChange({
      ...recipe,
      multiPitch: { enabled: enabled && normalized.length >= 2, pitches: normalized },
    });
  }, [recipe, onRecipeChange]);

  const applyMultiPitchPreset = useCallback((count: 2 | 3) => {
    const baseHz = activeVowelProfile?.recommendedBasePitchHz ?? settings.targetHz;
    const next = generateMultiPitchSuggestions(baseHz, count);
    onRecipeChange({
      ...recipe,
      multiPitch: { enabled: true, pitches: next },
    });
    if (next.length > 0 && !next.some(p => Math.abs(p.hz - settings.targetHz) < 1)) {
      const mid = next[Math.floor(next.length / 2)];
      onRecipeChange({
        ...recipe,
        multiPitch: { enabled: true, pitches: next },
        settings: { ...settings, targetHz: mid.hz },
      });
    }
  }, [activeVowelProfile, settings, recipe, onRecipeChange]);

  const handleExport = async () => {
    if (!prepared || exporting || !vowelFile) return;
    setExporting(true);
    try {
      const folderName = settings.name || `otonashi-${format}`;
      let files: Array<{ path: string; bytes: Uint8Array }> | null = null;

      const hasMultiLayerExport = multiPitchEnabled || timbreExportPresets.length > 0;
      if (hasMultiLayerExport) {
        const monoById = new Map<string, { samples: Float32Array; sampleRate: number }>();
        const getMono = (f: AudioFile) => {
          let hit = monoById.get(f.id);
          if (!hit) {
            hit = monoOf(f.buffer);
            monoById.set(f.id, hit);
          }
          return hit;
        };
        const extraSources: ExtraVowelSources = {};
        let hasExtra = false;
        for (const [vowelKey, fileId] of Object.entries(activeVowelSourceIds)) {
          const f = filesListRef.current.find(x => x.id === fileId);
          if (!f) continue;
          extraSources[vowelKey] = getMono(f);
          hasExtra = true;
        }
        const extraConsonants: ExtraConsonantSources = {};
        let hasExtraCons = false;
        for (const [cKey, fileId] of Object.entries(activeConsonantSourceIds)) {
          const f = filesListRef.current.find(x => x.id === fileId);
          if (!f) continue;
          extraConsonants[cKey] = getMono(f);
          hasExtraCons = true;
        }
        files = await synthClientRef.current!.exportMultiPitch(
          {
            vowel: getMono(vowelFile),
            consonant: consonantFile ? getMono(consonantFile) : undefined,
            extraVowelSources: hasExtra ? extraSources : undefined,
            extraConsonantSources: hasExtraCons ? extraConsonants : undefined,
            settings,
            language: bankLanguage,
            format,
            includeCc,
            baked: bakedAudio,
            pitches: multiPitchEnabled ? multiPitchPitches : [],
            timbres: timbreExportPresets.length > 0 ? timbreExportPresets : undefined,
          },
          { onProgress: (done, total) => setExportProgress([done, total]) },
        );
      } else {
        // Reuse the already-completed worker build when inputs haven't changed (avoids rebuilding from scratch).
        let result = bank && bank.token === buildInputToken ? bank : null;
        if (!result) {
          result = await buildBank(prepared, buildInputToken);
          if (!result) return;
          setBank(result);
        }
        if (result.check.errors > 0 && !(await feedback.confirm({ message: text.exportWithErrors(result.check.errors), danger: true }))) return;
        try {
          files = await synthClientRef.current!.exportFiles(result.buildId, {
            onProgress: (done, total) => setExportProgress([done, total]),
          });
        } catch {
          // Worker was reset or cache expired: rebuild once and encode files.
          const rebuilt = await buildBank(prepared, buildInputToken);
          if (!rebuilt) return;
          setBank(rebuilt);
          files = await synthClientRef.current!.exportFiles(rebuilt.buildId, {
            onProgress: (done, total) => setExportProgress([done, total]),
          });
        }
      }
      if (!files) return;
      let sampleWavBytes: Uint8Array | null = null;
      if (includeSampleWav && synthClientRef.current) {
        try {
          const rendered = await synthClientRef.current.renderTestPhrase(
            prepared,
            settings,
            bankLanguage,
            bakedAudio,
            {
              presetId: phrasePresetId,
              customLyrics: phrasePresetId === 'custom' ? customLyrics : undefined,
              cpvStyle: cpvPreviewStyle,
            },
          );
          if (rendered && rendered.samples.length > 0) {
            const g = gainForPeak(peakOf(rendered.samples), -1);
            const normalized = new Float32Array(rendered.samples.length);
            for (let i = 0; i < rendered.samples.length; i++) normalized[i] = rendered.samples[i] * g;
            sampleWavBytes = encodeWav16({ sampleRate: rendered.sampleRate, channels: [normalized] });
          }
        } catch {
          // Non-fatal: still export the voicebank even if sample.wav preview rendering fails.
        }
      }
      const packagedFiles = applyVoicebankPackageExtras(files, {
        encoding: bankLanguage === 'ja' ? 'shift_jis' : 'utf-8',
        iconBytes: bankIcon?.bytes ?? null,
        iconFilename: bankIcon?.filename ?? null,
        sampleWavBytes,
        otoOverrides,
      });
      const zipEntries: ZipFileInput[] = packagedFiles.map(f => ({
        path: `${folderName}/${f.path}`,
        data: f.bytes,
        store: /\.wav$/i.test(f.path),
      }));
      zipEntries.push({
        path: `${folderName}/otonashi-easy-recipe.json`,
        data: JSON.stringify({ ...recipe, rendererVersion: EASY_RENDERER_VERSION }, null, 2),
      });
      const blob = await buildZipBlobAsync(zipEntries);
      triggerBlobDownload(blob, `${folderName}.zip`);
      setRuntimeError(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setRuntimeError(`${text.errorExport}: ${msg}`);
    } finally {
      setExporting(false);
      setExportProgress(null);
    }
  };

  const openExportPreview = async () => {
    if (!prepared) return;
    setExportPreviewOpen(true);
    setExportPreviewLoading(true);
    setExportPreviewError(null);
    setExportPreviewEntries(null);
    try {
      let result = bank && bank.token === buildInputToken ? bank : null;
      if (!result) {
        result = await buildBank(prepared, buildInputToken);
        if (!result) {
          setExportPreviewOpen(false);
          return;
        }
        setBank(result);
      }
      exportPreviewBuildIdRef.current = result.buildId;
      let entries = null;
      try {
        entries = await synthClientRef.current!.listExportFiles(result.buildId);
      } catch {
        const rebuilt = await buildBank(prepared, buildInputToken);
        if (!rebuilt) {
          setExportPreviewOpen(false);
          return;
        }
        setBank(rebuilt);
        exportPreviewBuildIdRef.current = rebuilt.buildId;
        entries = await synthClientRef.current!.listExportFiles(rebuilt.buildId);
      }
      if (!entries) {
        setExportPreviewError(text.errorExport);
        return;
      }
      setExportPreviewEntries(entries);
    } catch (err) {
      setExportPreviewError(err instanceof Error ? err.message : String(err));
    } finally {
      setExportPreviewLoading(false);
    }
  };

  const fetchExportPreviewFile = async (path: string): Promise<Uint8Array | null> => {
    const buildId = exportPreviewBuildIdRef.current;
    if (buildId === null) return null;
    const f = await synthClientRef.current!.getExportFile(buildId, path);
    return f ? f.bytes : null;
  };

  const buildOtoTabSession = async (): Promise<OtoTabSession | null> => {
    if (!prepared || !synthClientRef.current) {
      feedback.toast(
        language === 'ko'
          ? '간편 모드에서 먼저 모음 소스를 선택해 주세요.'
          : language === 'ja'
            ? 'かんたんモードで先に母音素材を選択してください。'
            : 'Please select a vowel source in Easy Mode first.',
        'warning',
      );
      return null;
    }
    const client = synthClientRef.current;
    let result = bank && bank.token === buildInputToken ? bank : null;
    if (!result) {
      result = await buildBank(prepared, buildInputToken);
      if (!result) return null;
      setBank(result);
    }
    let buildId = result.buildId;
    let entries = null;
    try {
      entries = await client.listExportFiles(buildId);
    } catch {
      const rebuilt = await buildBank(prepared, buildInputToken);
      if (!rebuilt) return null;
      setBank(rebuilt);
      buildId = rebuilt.buildId;
      entries = await client.listExportFiles(buildId);
    }
    if (!entries) return null;

    const encoding: 'shift_jis' | 'utf-8' = bankLanguage === 'ja' ? 'shift_jis' : 'utf-8';
    const otoPaths = entries.filter(e => {
      const low = e.path.toLowerCase();
      return low === 'oto.ini' || low.endsWith('/oto.ini');
    });
    if (otoPaths.length === 0) return null;

    const otoEntries: ParsedOtoEntry[] = [];
    for (const op of otoPaths) {
      const f = await client.getExportFile(buildId, op.path);
      if (!f) continue;
      for (const item of parseOtoIni(decodeOtoText(f.bytes, encoding))) {
        otoEntries.push(item);
      }
    }
    if (otoEntries.length === 0) return null;

    const pathByLower = new Map<string, string>();
    for (const e of entries) {
      pathByLower.set(e.path.toLowerCase(), e.path);
      const base = e.path.split('/').pop()?.toLowerCase();
      if (base && !pathByLower.has(base)) pathByLower.set(base, e.path);
    }

    return {
      token: Date.now(),
      source: 'easy',
      encoding,
      entries: otoEntries,
      wavBytesByPath: {},
      fetchWavBytes: async filename => {
        const resolved = pathByLower.get(filename.toLowerCase()) ?? pathByLower.get(filename.split('/').pop()?.toLowerCase() ?? '');
        if (!resolved) return null;
        const f = await client.getExportFile(buildId, resolved);
        return f ? f.bytes : null;
      },
    };
  };

  if (otoImportRef) {
    otoImportRef.current = buildOtoTabSession;
  }
  useEffect(() => {
    return () => {
      if (otoImportRef) otoImportRef.current = null;
    };
  }, [otoImportRef]);

  const handleSavePreset = () => {
    const name = newPresetName.trim() || `${settings.name || 'preset'} (${settings.level}/5)`;
    const preset = createPresetFromRecipe(name, recipe);
    const next = [preset, ...recipePresets];
    setRecipePresets(next);
    saveRecipePresets(next);
    setSelectedPresetId(preset.id);
    setNewPresetName('');
  };

  const handleApplyPreset = (id: string) => {
    const hit = recipePresets.find(p => p.id === id);
    if (!hit) return;
    onRecipeChange(applyPresetToRecipe(recipe, hit));
    setSelectedPresetId(id);
  };

  const handleDeletePreset = (id: string) => {
    const next = recipePresets.filter(p => p.id !== id);
    setRecipePresets(next);
    saveRecipePresets(next);
    if (selectedPresetId === id) setSelectedPresetId(next[0]?.id ?? '');
  };

  const handleExportPresetsJson = () => {
    const blob = new Blob([JSON.stringify(recipePresets, null, 2)], { type: 'application/json' });
    triggerBlobDownload(blob, 'otonashi-easy-presets.json');
  };

  const handleImportPresetsJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!Array.isArray(parsed)) return;
      const valid = parsed.filter(
        (p): p is EasyRecipePreset =>
          Boolean(p && typeof p === 'object' && typeof p.id === 'string' && typeof p.name === 'string' && p.settings && typeof p.settings === 'object'),
      );
      if (valid.length === 0) return;
      const merged = [...valid, ...recipePresets.filter(old => !valid.some(v => v.id === old.id))];
      setRecipePresets(merged);
      saveRecipePresets(merged);
      setSelectedPresetId(valid[0].id);
    } catch { /* ignore invalid JSON */ }
  };

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const dropped = Array.from(e.dataTransfer.files ?? []);
    if (dropped.length === 0) return;
    autoSelectRef.current = true;
    await onUploadFiles(dropped);
  };

  const selectedEntry = bankEntries.find(e => e.alias === selected) ?? null;
  const selectedSet = useMemo(() => new Set(selectedAliases), [selectedAliases]);
  const selectedEntries = useMemo(
    () => bankEntries.filter(e => selectedSet.has(e.alias)),
    [bankEntries, selectedSet],
  );
  const o: EntryOverride = (selected && settings.overrides[selected]) || {};
  const bankIssues = (bank?.check.issues ?? []).filter(i => !i.alias);
  const aliasIssues = (bank?.check.issues ?? []).filter(i => Boolean(i.alias));
  const pitchLabel = PITCH_OPTIONS.find(p => Math.abs(p.hz - settings.targetHz) < 0.5)?.label ?? `${settings.targetHz.toFixed(1)} Hz`;
  const outdated = recipe.rendererVersion !== EASY_RENDERER_VERSION;

  const issueCellCount = useMemo(
    () => bankEntries.filter(e => (issuesByAlias.get(e.alias)?.length ?? 0) > 0).length,
    [bankEntries, issuesByAlias],
  );
  const editedCellCount = useMemo(
    () => bankEntries.filter(e => Boolean(settings.overrides[e.alias])).length,
    [bankEntries, settings.overrides],
  );

  const normalizedGridSearch = gridSearch.trim().toLowerCase();
  const matchesCellFilter = useCallback((entry: TandokuEntry) => {
    if (gridFilter === 'issues' && (issuesByAlias.get(entry.alias)?.length ?? 0) === 0) return false;
    if (gridFilter === 'edited' && !settings.overrides[entry.alias]) return false;
    if (normalizedGridSearch) {
      const hay = `${entry.alias} ${entry.label ?? ''} ${entry.roman}`.toLowerCase();
      if (!hay.includes(normalizedGridSearch)) return false;
    }
    return true;
  }, [gridFilter, issuesByAlias, normalizedGridSearch, settings.overrides]);

  const isFilteringGrid = gridFilter !== 'all' || normalizedGridSearch.length > 0;
  const visibleGrid = useMemo(() => {
    if (!isFilteringGrid) return grid;
    return grid
      .map(rowItem => ({
        ...rowItem,
        cells: rowItem.cells.map(cell => (cell && matchesCellFilter(cell) ? cell : null)),
      }))
      .filter(rowItem => rowItem.cells.some(c => c !== null));
  }, [grid, isFilteringGrid, matchesCellFilter]);

  const keyboardStateRef = useRef({
    playing,
    renderingPhrase,
    selected,
    selectedEntry,
    selectedAliases,
    prepared,
    visibleGrid,
    gridOpen,
    playCell,
    playTestPhrase,
    stop,
  });
  keyboardStateRef.current = {
    playing,
    renderingPhrase,
    selected,
    selectedEntry,
    selectedAliases,
    prepared,
    visibleGrid,
    gridOpen,
    playCell,
    playTestPhrase,
    stop,
  };

  useEffect(() => {
    if (!isActive || importModalOpen || otoSplitOpen || rangePicker !== null || qualityHelpOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (target && (target.isContentEditable || tag === 'input' || tag === 'textarea' || tag === 'select')) return;
      if (document.querySelector('[role="dialog"]')) return;

      const cur = keyboardStateRef.current;
      if (e.code === 'Space') {
        if (tag === 'button') return;
        if (!cur.prepared) return;
        e.preventDefault();
        if (cur.playing || cur.renderingPhrase) {
          cur.stop();
        } else if (cur.selectedEntry) {
          cur.playCell(cur.selectedEntry);
        } else {
          void cur.playTestPhrase();
        }
        return;
      }

      if (e.key === 'Escape') {
        if (cur.playing || cur.renderingPhrase) {
          e.preventDefault();
          cur.stop();
        } else if (cur.selectedAliases.length > 0 || cur.selected) {
          e.preventDefault();
          setSelectedAliases([]);
          setSelected(null);
        }
        return;
      }

      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        if (!cur.prepared || !cur.gridOpen || cur.visibleGrid.length === 0) return;
        const rows = cur.visibleGrid;
        let curRowIdx = -1;
        let curColIdx = -1;
        if (cur.selected) {
          for (let r = 0; r < rows.length; r++) {
            const c = rows[r].cells.findIndex(cell => cell?.alias === cur.selected);
            if (c !== -1) { curRowIdx = r; curColIdx = c; break; }
          }
        }
        let nextEntry: TandokuEntry | null = null;
        if (curRowIdx === -1) {
          for (const row of rows) {
            const first = row.cells.find((cell): cell is TandokuEntry => cell !== null);
            if (first) { nextEntry = first; break; }
          }
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          const flat: TandokuEntry[] = [];
          for (const row of rows) {
            for (const cell of row.cells) {
              if (cell) flat.push(cell);
            }
          }
          const idx = flat.findIndex(cell => cell.alias === cur.selected);
          if (idx !== -1 && flat.length > 0) {
            const delta = e.key === 'ArrowRight' ? 1 : -1;
            nextEntry = flat[(idx + delta + flat.length) % flat.length];
          }
        } else {
          const delta = e.key === 'ArrowDown' ? 1 : -1;
          for (let step = 1; step <= rows.length; step++) {
            const r = (curRowIdx + delta * step + rows.length) % rows.length;
            const candidate = rows[r].cells[curColIdx];
            if (candidate) { nextEntry = candidate; break; }
            const nearest = rows[r].cells
              .map((cell, idx) => (cell ? { cell, dist: Math.abs(idx - curColIdx) } : null))
              .filter((x): x is { cell: TandokuEntry; dist: number } => x !== null)
              .sort((a, b) => a.dist - b.dist)[0];
            if (nearest) { nextEntry = nearest.cell; break; }
          }
        }
        if (nextEntry) {
          e.preventDefault();
          setSelected(nextEntry.alias);
          setSelectedAliases([nextEntry.alias]);
          cur.playCell(nextEntry);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActive, importModalOpen, otoSplitOpen, rangePicker, qualityHelpOpen]);

  return (
    <div data-testid="easy-mode-screen" className={`flex-1 flex flex-col overflow-y-auto custom-scrollbar font-sans ${isMobile ? 'p-3 pb-24 gap-3' : 'p-6 gap-5'}`}>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className={`flex items-center gap-2 font-black text-slate-800 ${isMobile ? 'text-base' : 'text-xl'}`}><Wand2 size={isMobile ? 18 : 22} className="text-indigo-500" /> {text.title}</h2>
            <button
              type="button"
              data-testid="easy-quality-help-button"
              onClick={() => setQualityHelpOpen(true)}
              title={text.qualityGuideButton}
              aria-label={text.qualityGuideButton}
              className="flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-black text-indigo-700 transition-colors hover:bg-indigo-100"
            >
              <HelpCircle size={14} />
              <span>{text.qualityGuideButton}</span>
            </button>
          </div>
          {!isMobile && <p className="mt-1 text-xs font-bold text-slate-500">{text.subtitle}</p>}
        </div>
        {!isMobile && (
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            data-testid="easy-export-preview"
            onClick={() => void openExportPreview()}
            disabled={!prepared || exporting}
            className="flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-3 text-xs font-black text-slate-700 shadow-sm hover:bg-slate-50 disabled:opacity-40"
          >
            <Eye size={15} />
            {text.exportPreview}
          </button>
          <button
            data-testid="easy-export"
            onClick={handleExport}
            disabled={!prepared || exporting}
            className="flex items-center gap-2 rounded-xl bg-slate-800 px-6 py-3 text-sm font-black text-white shadow-md hover:bg-slate-900 disabled:bg-slate-300"
          >
            {exporting ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />} {exporting ? (exportProgress ? `${text.exporting} ${(multiPitchEnabled || timbreExportPresets.length > 0) ? text.timbreExportLayer(exportProgress[0], exportProgress[1]) : `${exportProgress[0]}/${exportProgress[1]}`}` : text.exporting) : text.export}
          </button>
        </div>
        )}
      </div>

      {isMobile && (
        <div
          data-testid="easy-mobile-tabs"
          role="tablist"
          className="sticky top-0 z-20 -mx-3 grid grid-cols-3 gap-1 border-y border-slate-200 bg-white/95 px-3 py-1.5 backdrop-blur-sm"
        >
          {(['source', 'grid', 'tune'] as const).map(tab => {
            const active = mobileTab === tab;
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                data-testid={`easy-mobile-tab-${tab}`}
                aria-selected={active}
                onClick={() => { setMobileTab(tab); setMobileSheetOpen(false); }}
                className={`rounded-lg py-2 text-xs font-black transition-colors ${active ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-500 hover:bg-slate-100'}`}
              >
                {mobileTabLabels[tab]}
              </button>
            );
          })}
        </div>
      )}

      {isMobile && vowelFile && (
        <EasyTestPhraseCard
          title={phraseSpec.title}
          lyrics={phraseSpec.lyrics}
          languageLabel={text.bankLanguages[bankLanguage]}
          prepared={Boolean(prepared)}
          isPlaying={playing === 'test-phrase'}
          isRendering={renderingPhrase}
          className="mb-0"
          presetId={phrasePresetId}
          customLyrics={customLyrics}
          cpvPreviewStyle={cpvPreviewStyle}
          onPlay={() => void playTestPhrase()}
          onPresetChange={setPhrasePresetId}
          onCustomLyricsChange={setCustomLyrics}
          onCpvPreviewStyleChange={setCpvPreviewStyle}
          labels={{
            play: text.testPhraseButton,
            stop: text.testPhraseStop,
            rendering: text.testPhraseRendering,
            presets: text.phrasePresets,
            customPlaceholder: text.customLyricsPlaceholder,
            cpvPreviewLabel: text.cpvPreviewLabel,
          }}
        />
      )}

      {runtimeError && (
        <div data-testid="easy-runtime-error" className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-bold text-rose-800">
          <span className="flex items-center gap-2"><XCircle size={15} className="shrink-0 text-rose-500" /> {runtimeError}</span>
          <button
            type="button"
            onClick={() => setRuntimeError(null)}
            aria-label={text.dismissError}
            className="rounded-md bg-white p-1 text-rose-700 shadow-sm hover:bg-rose-100"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {outdated && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-xs font-bold text-amber-800">
          {text.versionNotice}
          <button onClick={() => onRecipeChange({ ...recipe, rendererVersion: EASY_RENDERER_VERSION })} className="rounded-md bg-white px-3 py-1 font-black text-amber-800 shadow-sm">{text.versionOk}</button>
        </div>
      )}

      <div className="flex flex-col gap-5 xl:flex-row">
        <div className={`w-full flex-col gap-4 xl:w-80 xl:shrink-0 ${isMobile && mobileTab !== 'source' ? 'hidden' : 'flex'}`}>
          <div
            data-testid="easy-drop"
            onDragOver={e => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            onClick={() => uploadRef.current?.click()}
            className={`flex cursor-pointer flex-col items-center gap-2 rounded-2xl border-2 border-dashed px-4 py-6 text-center text-xs font-bold transition-colors ${dragOver ? 'border-indigo-400 bg-indigo-50 text-indigo-700' : 'border-slate-300 bg-white/60 text-slate-500 hover:border-slate-400'}`}
          >
            <Upload size={20} />
            {text.drop}
            <input
              ref={uploadRef}
              type="file"
              multiple
              accept=".wav,.mp3,audio/*"
              className="hidden"
              onChange={async e => {
                const picked = Array.from(e.target.files ?? []);
                e.target.value = '';
                if (picked.length === 0) return;
                autoSelectRef.current = true;
                await onUploadFiles(picked);
              }}
            />
          </div>

          {onRegisterAudioBuffers && (
            <button
              type="button"
              data-testid="easy-import-voicebank"
              onClick={() => setImportModalOpen(true)}
              className="flex items-center justify-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2.5 text-xs font-black text-indigo-700 hover:bg-indigo-100"
            >
              <FolderOpen size={15} /> {text.importBank}
            </button>
          )}
          {bulkNotice && (
            <div data-testid="easy-bulk-notice" className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] font-bold text-emerald-700">
              {bulkNotice}
            </div>
          )}

          <div className="block space-y-1">
            <span className="text-[11px] font-black text-slate-500">{text.vowelSource}</span>
            <div className="flex items-center gap-1.5">
              <select data-testid="easy-vowel-source" value={recipe.vowelSourceId ?? ''} onChange={e => onRecipeChange({ ...recipe, vowelSourceId: e.target.value || null })} className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-bold text-slate-800">
                <option value="">{text.pick}</option>
                {files.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
              {vowelFile && onRegisterAudioBuffers && (
                <button
                  type="button"
                  data-testid="easy-default-vowel-trim"
                  title={text.trimRange}
                  onClick={() => setRangePicker({ target: 'defaultVowel', title: text.vowelSource, file: vowelFile })}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
                >
                  <Scissors size={13} />
                </button>
              )}
            </div>
            {(activeVowelProfile || betterVowelProfile || suggestedConsonantProfile || advisingSources) && (
              <div data-testid="easy-source-advisor" className="mt-1.5 space-y-1.5 rounded-xl border border-indigo-200/80 bg-indigo-50/50 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1 text-[10px] font-black text-indigo-700">
                    <Wand2 size={11} /> {text.advisorTitle}
                  </span>
                  {advisingSources ? (
                    <span className="flex items-center gap-1 text-[10px] font-bold text-slate-400">
                      <Loader2 size={10} className="animate-spin" /> {text.advisorScanning}
                    </span>
                  ) : activeVowelProfile ? (
                    <span
                      data-testid="easy-source-kind-badge"
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-black ${
                        activeVowelProfile.kind === 'voice-rich'
                          ? 'bg-emerald-100 text-emerald-700'
                          : activeVowelProfile.kind === 'silent'
                            ? 'bg-rose-100 text-rose-700'
                            : 'bg-white text-indigo-700'
                      }`}
                    >
                      {text.advisorKinds[activeVowelProfile.kind]}
                    </span>
                  ) : null}
                </div>
                {activeVowelProfile && activeVowelProfile.vowelReasons.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {activeVowelProfile.vowelReasons.slice(0, 3).map(code => (
                      <span key={code} className="rounded bg-white/80 px-1.5 py-0.5 text-[9px] font-bold text-slate-600">
                        {text.advisorReasons[code]}
                      </span>
                    ))}
                  </div>
                )}
                {betterVowelProfile && (
                  <div data-testid="easy-advisor-vowel-swap" className="flex items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-white px-2 py-1">
                    <span className="min-w-0 truncate text-[10px] font-bold text-slate-700" title={betterVowelProfile.name}>
                      <b className="text-indigo-700">{text.advisorVowelSwap}:</b> {betterVowelProfile.name}
                    </span>
                    <button
                      type="button"
                      data-testid="easy-advisor-apply-vowel"
                      onClick={() => applyRecommendedSource('vowel', betterVowelProfile.id)}
                      className="shrink-0 rounded bg-indigo-600 px-2 py-0.5 text-[10px] font-black text-white hover:bg-indigo-700"
                    >
                      {text.advisorApplySource}
                    </button>
                  </div>
                )}
                {suggestedConsonantProfile && (
                  <div data-testid="easy-advisor-consonant-pick" className="flex items-center justify-between gap-2 rounded-lg border border-sky-200 bg-white px-2 py-1">
                    <span className="min-w-0 truncate text-[10px] font-bold text-slate-700" title={suggestedConsonantProfile.name}>
                      <b className="text-sky-700">{text.advisorConsonantPick}:</b> {suggestedConsonantProfile.name}
                    </span>
                    <button
                      type="button"
                      data-testid="easy-advisor-apply-consonant"
                      onClick={() => applyRecommendedSource('consonant', suggestedConsonantProfile.id)}
                      className="shrink-0 rounded bg-sky-600 px-2 py-0.5 text-[10px] font-black text-white hover:bg-sky-700"
                    >
                      {text.advisorApplySource}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div data-testid="easy-vowel-sources" className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                data-testid="easy-vowel-sources-toggle"
                aria-expanded={vowelSourcesOpen}
                onClick={() => setVowelSourcesOpen(o => !o)}
                className="flex items-center gap-1 text-[11px] font-black text-slate-600"
              >
                <ChevronDown size={13} className={`transition-transform ${vowelSourcesOpen ? '' : '-rotate-90'}`} />
                {text.perVowelSources}
              </button>
              <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-black ${activeVowelSourceCount > 0 ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-100 text-slate-500'}`}>
                {activeVowelSourceCount}/{langAdapter.vowels.length}
              </span>
            </div>
            {vowelSourcesOpen && (
              <div className="space-y-2 pt-1">
                <p className="text-[10px] font-bold leading-snug text-slate-400">{text.perVowelSourcesHint}</p>
                {onRegisterAudioBuffers && (
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      data-testid="easy-vowel-bulk-import"
                      onClick={() => vowelBulkRef.current?.click()}
                      className="flex items-center justify-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1.5 text-[10px] font-black text-indigo-700 hover:bg-indigo-100"
                    >
                      <Upload size={11} /> {text.bulkMapVowels}
                    </button>
                    <button
                      type="button"
                      data-testid="easy-oto-split-open"
                      onClick={() => setOtoSplitOpen(true)}
                      className="flex items-center justify-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2 py-1.5 text-[10px] font-black text-sky-700 hover:bg-sky-100"
                    >
                      <Scissors size={11} /> {text.otoSplitButton}
                    </button>
                    <input
                      ref={vowelBulkRef}
                      type="file"
                      multiple
                      accept=".wav,.mp3,audio/*"
                      className="hidden"
                      onChange={e => {
                        const picked: File[] = e.target.files ? Array.from(e.target.files) : [];
                        e.target.value = '';
                        void handleBulkSourceUpload(picked, 'vowel');
                      }}
                    />
                  </div>
                )}
                {activeVowelSourceCount > 0 && (
                  <div className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5">
                    <span className="shrink-0 text-[10px] font-black text-slate-500">{text.bulkVowelPitch}</span>
                    <select
                      data-testid="easy-vowel-pitch-bulk"
                      value=""
                      onChange={e => {
                        const val = e.target.value;
                        if (!val) return;
                        setAllVowelSourceHz(val === 'auto' ? null : Number(val));
                      }}
                      className="min-w-0 flex-1 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-bold text-slate-700"
                    >
                      <option value="">{text.bulkVowelPitchPlaceholder}</option>
                      <option value="auto">{text.bulkVowelPitchAuto}</option>
                      {SOURCE_PITCH_OPTIONS.map(p => <option key={p.label} value={p.hz}>{p.label} ({p.hz} Hz)</option>)}
                    </select>
                  </div>
                )}
                <div className="max-h-64 space-y-2 overflow-y-auto pr-1 custom-scrollbar">
                  {langAdapter.vowels.map(v => {
                    const currentId = activeVowelSourceIds[v.key] ?? '';
                    const currentFile = currentId ? files.find(f => f.id === currentId) ?? null : null;
                    const entryPrepared = prepared?.vowelSources?.[v.key];
                    const manualHz = settings.vowelSourceHz?.[v.key] ?? null;
                    const playKey = `vsrc:${v.key}`;
                    return (
                      <div key={v.key} className="space-y-1">
                        <div className="flex items-center gap-1.5">
                          <span className="w-20 shrink-0 truncate text-[11px] font-black text-slate-600" title={v.label}>{v.label}</span>
                          <select
                            data-testid={`easy-vowel-source-${v.key}`}
                            value={currentId}
                            onChange={e => setVowelSource(v.key, e.target.value || null)}
                            className={`min-w-0 flex-1 rounded-lg border px-2 py-1 text-[11px] font-bold ${currentId ? 'border-indigo-300 bg-indigo-50 text-indigo-800' : 'border-slate-200 bg-white text-slate-600'}`}
                          >
                            <option value="">{text.useDefaultVowel}</option>
                            {files.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                          </select>
                          {currentFile && onRegisterAudioBuffers && (
                            <button
                              type="button"
                              data-testid={`easy-vowel-trim-${v.key}`}
                              title={text.trimRange}
                              onClick={() => setRangePicker({ target: 'vowel', key: v.key, title: v.label, file: currentFile })}
                              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100"
                            >
                              <Scissors size={10} />
                            </button>
                          )}
                          <button
                            type="button"
                            data-testid={`easy-vowel-source-play-${v.key}`}
                            title={text.quickPlay}
                            disabled={!prepared}
                            onClick={() => playVowelPreview(v.key)}
                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100 disabled:opacity-40"
                          >
                            {playing === playKey ? <Square size={10} className="text-indigo-500" /> : <Play size={10} />}
                          </button>
                        </div>
                        {currentId && (
                          <div className="flex items-center gap-1.5 pl-2">
                            <span className="shrink-0 text-[10px] font-bold text-slate-400">{text.vowelPitchLabel}</span>
                            <select
                              data-testid={`easy-vowel-pitch-${v.key}`}
                              value={manualHz ?? ''}
                              onChange={e => setVowelSourceHz(v.key, e.target.value ? Number(e.target.value) : null)}
                              className="min-w-0 flex-1 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-bold text-slate-600"
                            >
                              <option value="">{text.sourcePitchAuto(entryPrepared?.detectedF0 ?? null)}</option>
                              {SOURCE_PITCH_OPTIONS.map(p => <option key={p.label} value={p.hz}>{p.label} ({p.hz} Hz)</option>)}
                            </select>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                {activeVowelSourceCount > 0 && (
                  <button
                    type="button"
                    data-testid="easy-vowel-sources-reset"
                    onClick={resetLanguageVowelSources}
                    className="flex items-center gap-1 text-[10px] font-black text-indigo-600"
                  >
                    <RotateCcw size={11} /> {text.resetVowelSources}
                  </button>
                )}
              </div>
            )}
          </div>

          <label className="block space-y-1">
            <span className="text-[11px] font-black text-slate-500">{text.consonantSource}</span>
            <select data-testid="easy-consonant-source" value={recipe.consonantSourceId ?? ''} onChange={e => onRecipeChange({ ...recipe, consonantSourceId: e.target.value || null })} className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-bold text-slate-800">
              <option value="">{text.none}</option>
              {files.filter(f => f.id !== recipe.vowelSourceId).map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </label>

          <div data-testid="easy-consonant-sources" className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                data-testid="easy-consonant-sources-toggle"
                aria-expanded={consonantSourcesOpen}
                onClick={() => setConsonantSourcesOpen(o => !o)}
                className="flex items-center gap-1 text-[11px] font-black text-slate-600"
              >
                <ChevronDown size={13} className={`transition-transform ${consonantSourcesOpen ? '' : '-rotate-90'}`} />
                {text.perConsonantSources}
              </button>
              <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-black ${activeConsonantSourceCount > 0 ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-100 text-slate-500'}`}>
                {activeConsonantSourceCount}/{langAdapter.consonants.length}
              </span>
            </div>
            {consonantSourcesOpen && (
              <div className="space-y-2 pt-1">
                <p className="text-[10px] font-bold leading-snug text-slate-400">{text.perConsonantSourcesHint}</p>
                <div className="space-y-1">
                  <span className="text-[10px] font-black text-slate-500">{text.consonantModeLabel}</span>
                  <div className="grid grid-cols-2 rounded-lg border border-slate-200 bg-slate-100 p-0.5">
                    {(['texture', 'clip'] as const).map(m => {
                      const active = (settings.consonantSourceMode ?? 'texture') === m;
                      return (
                        <button
                          key={m}
                          type="button"
                          data-testid={`easy-consonant-mode-${m}`}
                          aria-pressed={active}
                          onClick={() => setSettings({ consonantSourceMode: m === 'texture' ? undefined : 'clip' })}
                          className={`rounded-md py-1 text-[10px] font-black ${active ? 'bg-white text-sky-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
                        >
                          {m === 'texture' ? text.consonantModeTexture : text.consonantModeClip}
                        </button>
                      );
                    })}
                  </div>
                </div>
                {onRegisterAudioBuffers && (
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      data-testid="easy-consonant-bulk-import"
                      onClick={() => consonantBulkRef.current?.click()}
                      className="flex items-center justify-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1.5 text-[10px] font-black text-indigo-700 hover:bg-indigo-100"
                    >
                      <Upload size={11} /> {text.bulkMapConsonants}
                    </button>
                    <button
                      type="button"
                      data-testid="easy-consonant-oto-split-open"
                      onClick={() => setOtoSplitOpen(true)}
                      className="flex items-center justify-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2 py-1.5 text-[10px] font-black text-sky-700 hover:bg-sky-100"
                    >
                      <Scissors size={11} /> {text.otoSplitButton}
                    </button>
                    <input
                      ref={consonantBulkRef}
                      type="file"
                      multiple
                      accept=".wav,.mp3,audio/*"
                      className="hidden"
                      onChange={e => {
                        const picked: File[] = e.target.files ? Array.from(e.target.files) : [];
                        e.target.value = '';
                        void handleBulkSourceUpload(picked, 'consonant');
                      }}
                    />
                  </div>
                )}
                <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1 custom-scrollbar">
                  {langAdapter.consonants.map(c => {
                    const currentId = activeConsonantSourceIds[c.key] ?? '';
                    const currentFile = currentId ? files.find(f => f.id === currentId) ?? null : null;
                    const playKey = `csrc:${c.key}`;
                    return (
                      <div key={c.key} className="flex items-center gap-1.5">
                        <span className="w-16 shrink-0 truncate text-[11px] font-black text-slate-600" title={c.label}>{c.label}</span>
                        <select
                          data-testid={`easy-consonant-source-${c.key}`}
                          value={currentId}
                          onChange={e => setConsonantSource(c.key, e.target.value || null)}
                          className={`min-w-0 flex-1 rounded-lg border px-2 py-1 text-[11px] font-bold ${currentId ? 'border-indigo-300 bg-indigo-50 text-indigo-800' : 'border-slate-200 bg-white text-slate-600'}`}
                        >
                          <option value="">{text.useDefaultConsonant}</option>
                          {files.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                        </select>
                        {currentFile && onRegisterAudioBuffers && (
                          <button
                            type="button"
                            data-testid={`easy-consonant-trim-${c.key}`}
                            title={text.trimRange}
                            onClick={() => setRangePicker({ target: 'consonant', key: c.key, title: c.label, file: currentFile })}
                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100"
                          >
                            <Scissors size={10} />
                          </button>
                        )}
                        {c.previewAlias && (
                          <button
                            type="button"
                            data-testid={`easy-consonant-source-play-${c.key}`}
                            title={text.quickPlay}
                            disabled={!prepared}
                            onClick={() => playConsonantPreview(c.key, c.previewAlias)}
                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100 disabled:opacity-40"
                          >
                            {playing === playKey ? <Square size={10} className="text-indigo-500" /> : <Play size={10} />}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
                {activeConsonantSourceCount > 0 && (
                  <button
                    type="button"
                    data-testid="easy-consonant-sources-reset"
                    onClick={resetLanguageConsonantSources}
                    className="flex items-center gap-1 text-[10px] font-black text-indigo-600"
                  >
                    <RotateCcw size={11} /> {text.resetConsonantSources}
                  </button>
                )}
              </div>
            )}
          </div>

          {isMobile && (
            <button
              type="button"
              data-testid="easy-mobile-acc-output"
              aria-expanded={mobileAcc.output}
              onClick={() => toggleMobileAcc('output')}
              className="flex w-full items-center justify-between rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-black text-slate-700"
            >
              <span className="flex items-center gap-1.5">
                <ChevronDown size={14} className={`transition-transform ${mobileAcc.output ? '' : '-rotate-90'}`} />
                {mobileTabLabels.accOutput}
              </span>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                {bankLanguage.toUpperCase()} · {text.formats[format]}
              </span>
            </button>
          )}
          <div className={`flex-col gap-4 ${isMobile && !mobileAcc.output ? 'hidden' : 'flex'}`}>
          <div className="space-y-1.5 rounded-xl border border-slate-200 bg-white p-3">
            <span className="text-[11px] font-black text-slate-500">{text.bankLanguage}</span>
            <div className="grid grid-cols-3 rounded-lg border border-slate-200 bg-slate-100 p-1">
              {VOICEBANK_LANGUAGE_IDS.map(l => (
                <button
                  key={l}
                  data-testid={`easy-language-${l}`}
                  aria-pressed={bankLanguage === l}
                  onClick={() => {
                    setSelected(null);
                    setSelectedAliases([]);
                    setGridSearch('');
                    setGridFilter('all');
                    const nextAdapter = getLanguageAdapter(l);
                    const nextFormat = nextAdapter.resolveFormat(recipe.format);
                    const currentDefault = langAdapter.defaultBankName(format);
                    const nextDefault = nextAdapter.defaultBankName(nextFormat);
                    onRecipeChange({
                      ...recipe,
                      language: l,
                      format: nextFormat,
                      settings: settings.name === currentDefault ? { ...settings, name: nextDefault } : settings,
                    });
                  }}
                  className={`rounded-md py-1.5 text-xs font-black ${bankLanguage === l ? 'bg-white text-sky-700 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                >
                  {text.bankLanguages[l]}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
            <span className="text-[11px] font-black text-slate-500">{text.format}</span>
            <div className={`grid rounded-lg border border-slate-200 bg-slate-100 p-1 ${langAdapter.supportedFormats.length >= 4 ? 'grid-cols-2 gap-1' : langAdapter.supportedFormats.length === 3 ? 'grid-cols-3' : langAdapter.supportedFormats.length === 2 ? 'grid-cols-2' : 'grid-cols-1'}`}>
              {langAdapter.supportedFormats.map(f => (
                <button
                  key={f}
                  data-testid={`easy-format-${f}`}
                  aria-pressed={format === f}
                  onClick={() => onRecipeChange({
                    ...recipe,
                    format: f,
                    settings: settings.name === langAdapter.defaultBankName(format)
                      ? { ...settings, name: langAdapter.defaultBankName(f) }
                      : settings,
                  })}
                  className={`min-w-0 whitespace-nowrap rounded-md px-1.5 py-1.5 text-xs font-black ${format === f ? 'bg-white text-sky-700 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                >
                  {text.formats[f]}
                </button>
              ))}
            </div>
            {bankLanguage === 'ko' ? (
              <>
                <p data-testid="easy-ko-format-hint" className="text-[10px] font-bold leading-snug text-slate-500">
                  {format === 'ko-cvvc'
                    ? text.koCvvcHint
                    : format === 'ko-vcv'
                      ? text.koVcvHint(LINE_COUNT['ko-vcv'], ALIAS_COUNT['ko-vcv'])
                      : format === 'ko-cpv'
                        ? text.koCpvHint
                        : text.koFormatHint}
                </p>
                {format === 'ko-cvvc' && (
                  <label className="block space-y-1 text-[11px] font-bold text-slate-600">
                    <span className="flex items-center gap-2">
                      <input data-testid="easy-ko-cvvc-cc" type="checkbox" checked={includeCc} onChange={e => onRecipeChange({ ...recipe, includeCc: e.target.checked })} />
                      {text.includeCc}
                    </span>
                    <span className="block pl-5 text-[10px] leading-snug text-slate-400">{text.includeCcHint}</span>
                  </label>
                )}
              </>
            ) : bankLanguage === 'en' ? (
              <p data-testid="easy-en-format-hint" className="text-[10px] font-bold leading-snug text-slate-500">
                {format === 'en-cpv'
                  ? text.enCpvHint
                  : text.arpasingHint(LINE_COUNT.arpasing, ALIAS_COUNT.arpasing, ENGLISH_CC_CLUSTERS.length)}
              </p>
            ) : (
              <p className="text-[10px] font-bold leading-snug text-slate-400">{text.formatHint(format, LINE_COUNT[format], ALIAS_COUNT[format])}</p>
            )}
            <label className="block border-t border-slate-100 pt-2 space-y-0.5 text-[11px] font-bold text-slate-600">
              <span className="flex items-center gap-2">
                <input
                  data-testid="easy-include-extras"
                  type="checkbox"
                  checked={Boolean(settings.includeExtras)}
                  onChange={e => setSettings({ includeExtras: e.target.checked ? true : undefined })}
                />
                {text.includeExtras}
              </span>
              <span className="block pl-5 text-[10px] leading-snug text-slate-400">{text.includeExtrasHint}</span>
            </label>
          </div>

          <div className="space-y-1.5 rounded-xl border border-slate-200 bg-white p-3">
            <span className="text-[11px] font-black text-slate-500">{text.vowelMode}</span>
            <div className="grid grid-cols-2 rounded-lg border border-slate-200 bg-slate-100 p-1">
              {(['loop', 'stretch'] as VowelMode[]).map(m => (
                <button
                  key={m}
                  data-testid={`easy-vowel-mode-${m}`}
                  aria-pressed={vowelMode === m}
                  onClick={() => {
                    manualEditsRef.current.vowelModeManual = true;
                    setSettings({ vowelMode: m });
                  }}
                  className={`rounded-md py-1.5 text-xs font-black ${vowelMode === m ? 'bg-white text-sky-700 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                >
                  {text.vowelModes[m]}
                </button>
              ))}
            </div>
            <p data-testid="easy-vowel-mode-hint" className="text-[10px] font-bold leading-snug text-slate-400">
              {text.vowelModeHint(
                vowelMode,
                prepared ? Math.round((prepared.vowelSource.loop.length / prepared.vowelSource.sampleRate) * 1000) : null,
                prepared ? Math.round((prepared.vowelSource.tail.length / prepared.vowelSource.sampleRate) * 1000) : null,
              )}
            </p>
            {vowelMode === 'loop' && prepared && prepared.vowelSource.loop.length < prepared.vowelSource.sampleRate * 0.15 && (
              <p data-testid="easy-short-loop" className="flex gap-1.5 text-[10px] font-bold leading-snug text-amber-700"><AlertTriangle size={12} className="mt-0.5 shrink-0" /> {text.shortLoop}</p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-[11px] font-black text-slate-500">{text.pitch}</span>
              <select value={settings.targetHz} onChange={e => selectPreviewPitch(Number(e.target.value))} className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-bold text-slate-800">
                {PITCH_OPTIONS.map(p => <option key={p.label} value={p.hz}>{p.label} ({p.hz} Hz)</option>)}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] font-black text-slate-500">{text.name}</span>
              <input value={settings.name} onChange={e => setSettings({ name: e.target.value })} className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-bold text-slate-800" />
            </label>
          </div>

          </div>

          {isMobile && (
            <button
              type="button"
              data-testid="easy-mobile-acc-advanced"
              aria-expanded={mobileAcc.advanced}
              onClick={() => toggleMobileAcc('advanced')}
              className="flex w-full items-center justify-between rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-black text-slate-700"
            >
              <span className="flex items-center gap-1.5">
                <ChevronDown size={14} className={`transition-transform ${mobileAcc.advanced ? '' : '-rotate-90'}`} />
                {mobileTabLabels.accAdvanced}
              </span>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                {multiPitchEnabled ? `${multiPitchPitches.length}P` : '1P'}{timbreExportPresets.length > 0 ? ` · ${timbreExportPresets.length}T` : ''}
              </span>
            </button>
          )}
          <div className={`flex-col gap-4 ${isMobile && !mobileAcc.advanced ? 'hidden' : 'flex'}`}>
          <EasyMultiPitchCard
            multiPitchEnabled={multiPitchEnabled}
            multiPitchPitches={multiPitchPitches}
            targetHz={settings.targetHz}
            recommendedBasePitchHz={activeVowelProfile?.recommendedBasePitchHz ?? settings.targetHz}
            addPitchHz={addPitchHz}
            onAddPitchHzChange={setAddPitchHz}
            pitchOptions={PITCH_OPTIONS}
            format={format}
            singlePitchEstimate={SINGLE_PITCH_ESTIMATE}
            timbreExportCount={timbreExportPresets.length}
            onUpdateMultiPitch={updateMultiPitch}
            onApplyPreset={applyMultiPitchPreset}
            onSelectPreviewPitch={selectPreviewPitch}
            labels={{
              title: text.multiPitchTitle,
              clear: text.multiPitchClear,
              enable: text.multiPitchEnable,
              auto2: text.multiPitchAuto2,
              auto3: text.multiPitchAuto3,
              add: text.multiPitchAdd,
              maxHint: text.multiPitchMaxHint,
              heavyWarn: text.multiPitchHeavyWarn,
              estimate: text.multiPitchEstimate,
            }}
          />

          <EasyTimbreSetCard
            timbreSet={timbreSet}
            allTimbrePresets={allTimbrePresets}
            timbreExportCount={timbreExportPresets.length}
            timbreLabel={timbreLabel}
            onToggleEnable={checked => onRecipeChange({
              ...recipe,
              timbreSet: {
                ...timbreSet,
                enabled: checked && (timbreSet.selectedPresetIds.length > 0 || allTimbrePresets.length > 0),
                selectedPresetIds: checked && timbreSet.selectedPresetIds.length === 0
                  ? ['power', 'soft', 'falsetto']
                  : timbreSet.selectedPresetIds,
              },
            })}
            onTogglePresetId={toggleTimbreExportId}
            onOpenAdvanced={onOpenTimbreEditor ? () => { stopAllPreview(); onOpenTimbreEditor(); } : undefined}
            labels={{
              title: text.timbreSetTitle,
              enable: text.timbreSetEnable,
              editAdvanced: text.timbreEditAdvanced,
            }}
          />

          <EasyVoicebankPackageCard
            icon={bankIcon}
            onIconChange={setBankIcon}
            includeSampleWav={includeSampleWav}
            onIncludeSampleWavChange={setIncludeSampleWav}
            otoOverrideCount={Object.keys(otoOverrides).length}
            onClearOtoOverrides={() => onClearOtoOverrides?.()}
          />

          <label className="block space-y-1">
            <span className="text-[11px] font-black text-slate-500">{text.sourcePitch}</span>
            <select
              data-testid="easy-source-pitch"
              value={settings.sourceHz ?? ''}
              onChange={e => setSettings({ sourceHz: e.target.value ? Number(e.target.value) : null })}
              className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs font-bold text-slate-800"
            >
              <option value="">{text.sourcePitchAuto(prepared?.detectedF0 ?? null)}</option>
              {SOURCE_PITCH_OPTIONS.map(p => <option key={p.label} value={p.hz}>{p.label} ({p.hz} Hz)</option>)}
            </select>
            <p className="text-[10px] font-bold leading-snug text-slate-400">{text.sourcePitchHint}</p>
          </label>
          <label className="flex items-start gap-2 rounded-xl border border-slate-200 bg-white p-3">
            <input
              type="checkbox"
              data-testid="easy-flatten-pitch"
              checked={settings.flattenPitch !== false}
              onChange={e => setSettings({ flattenPitch: e.target.checked })}
              className="mt-0.5"
            />
            <span className="space-y-0.5">
              <span className="block text-[11px] font-black text-slate-600">{text.flattenPitch}</span>
              {prepared && settings.flattenPitch !== false && (
                <span data-testid="easy-flatten-info" className="block text-[10px] font-bold leading-snug text-slate-400">
                  {text.flattenInfo(
                    prepared.vowelSource.pitchFlatten?.spreadBefore ?? null,
                    prepared.vowelSource.pitchFlatten?.spreadAfter ?? null,
                    prepared.vowelSource.pitchFlatten?.applied ?? false,
                    Boolean(settings.sourceHz),
                  )}
                </span>
              )}
            </span>
          </label>
          </div>

          <button data-testid="easy-reroll" onClick={() => setSettings({ seed: Math.floor(Math.random() * 1e9) })} disabled={!prepared} className="flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-black text-slate-600 hover:bg-slate-50 disabled:opacity-40">
            <Dices size={14} /> {text.reroll}
          </button>

        </div>

        <div className={`min-w-0 flex-1 ${isMobile && mobileTab !== 'grid' ? 'hidden' : ''}`}>
          {!vowelFile ? (
            <div className="flex h-full min-h-[260px] flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-slate-300 bg-white/50 p-6 text-center text-sm font-bold text-slate-400">
              <span>{text.noSource}</span>
              {isMobile && (
                <button
                  type="button"
                  onClick={() => setMobileTab('source')}
                  className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-black text-white shadow-sm"
                >
                  {mobileTabLabels.goSource}
                </button>
              )}
            </div>
          ) : (
            <>
              {(multiPitchEnabled || timbreExportPresets.length > 0) && (
                <div data-testid="easy-multipitch-tabs" className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border border-indigo-200 bg-white px-3 py-2">
                  {multiPitchEnabled && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-black text-slate-500">{text.multiPitchTabLabel}</span>
                      {multiPitchPitches.map(p => {
                        const active = Math.abs(settings.targetHz - p.hz) < 1;
                        return (
                          <button
                            key={p.label}
                            type="button"
                            data-testid={`easy-multipitch-tab-${p.label}`}
                            aria-pressed={active}
                            onClick={() => selectPreviewPitch(p.hz)}
                            className={`rounded-lg px-2.5 py-1 text-xs font-black transition-colors ${active ? 'bg-indigo-600 text-white shadow-sm' : 'border border-slate-200 bg-slate-50 text-slate-600 hover:border-indigo-300'}`}
                          >
                            {p.label} <span className={`font-mono text-[10px] ${active ? 'text-indigo-100' : 'text-slate-400'}`}>{Math.round(p.hz)} Hz</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {timbreExportPresets.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-black text-slate-500">{text.timbreTabLabel}</span>
                      <button
                        type="button"
                        data-testid="easy-timbre-tab-base"
                        aria-pressed={!timbreSet.activePresetId}
                        onClick={() => selectPreviewTimbre(null)}
                        className={`rounded-lg px-2.5 py-1 text-xs font-black transition-colors ${!timbreSet.activePresetId ? 'bg-sky-600 text-white shadow-sm' : 'border border-slate-200 bg-slate-50 text-slate-600 hover:border-sky-300'}`}
                      >
                        {text.timbreBaseLabel}
                      </button>
                      {timbreExportPresets.map(p => {
                        const active = timbreSet.activePresetId === p.id;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            data-testid={`easy-timbre-tab-${p.id}`}
                            aria-pressed={active}
                            onClick={() => selectPreviewTimbre(p.id)}
                            className={`rounded-lg px-2.5 py-1 text-xs font-black transition-colors ${active ? 'bg-sky-600 text-white shadow-sm' : 'border border-slate-200 bg-slate-50 text-slate-600 hover:border-sky-300'}`}
                          >
                            {timbreLabel(p)}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
              {!isMobile && (
              <EasyTestPhraseCard
                title={phraseSpec.title}
                lyrics={phraseSpec.lyrics}
                languageLabel={text.bankLanguages[bankLanguage]}
                prepared={Boolean(prepared)}
                isPlaying={playing === 'test-phrase'}
                isRendering={renderingPhrase}
                presetId={phrasePresetId}
                customLyrics={customLyrics}
                cpvPreviewStyle={cpvPreviewStyle}
                onPlay={() => void playTestPhrase()}
                onPresetChange={setPhrasePresetId}
                onCustomLyricsChange={setCustomLyrics}
                onCpvPreviewStyleChange={setCpvPreviewStyle}
                labels={{
                  play: text.testPhraseButton,
                  stop: text.testPhraseStop,
                  rendering: text.testPhraseRendering,
                  presets: text.phrasePresets,
                  customPlaceholder: text.customLyricsPlaceholder,
                  cpvPreviewLabel: text.cpvPreviewLabel,
                }}
              />
              )}
              <div data-testid="easy-grid" className={`space-y-1.5 overflow-x-auto rounded-2xl border border-slate-200 bg-white/70 p-4 ${isMobile && mobileTab !== 'grid' ? 'hidden' : ''}`}>
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <button data-testid="easy-grid-toggle" aria-expanded={gridOpen} onClick={toggleGrid} className="flex items-center gap-1 text-xs font-black text-slate-700">
                  <ChevronDown size={14} className={`transition-transform ${gridOpen ? '' : '-rotate-90'}`} /> {text.quickListen}
                  <span className="font-bold text-slate-400">({bankEntries.length})</span>
                </button>
                <label className="flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-2 py-0.5 text-[11px] font-bold text-slate-700">
                  <span className="shrink-0 text-[10px] font-black text-indigo-700">{text.quickPitchLabel}</span>
                  <select
                    data-testid="easy-quick-pitch-select"
                    value={String(PITCH_OPTIONS.find(p => Math.abs(p.hz - settings.targetHz) < 0.5)?.hz ?? settings.targetHz)}
                    onChange={e => selectPreviewPitch(Number(e.target.value))}
                    className="bg-transparent text-[11px] font-black text-slate-800 outline-none"
                  >
                    {multiPitchEnabled && (
                      <optgroup label={text.quickPitchMultiGroup}>
                        {multiPitchPitches.map(p => (
                          <option key={`mp-${p.label}`} value={String(PITCH_OPTIONS.find(o => Math.abs(o.hz - p.hz) < 0.5)?.hz ?? p.hz)}>
                            ★ {p.label} ({Math.round(p.hz)} Hz)
                          </option>
                        ))}
                      </optgroup>
                    )}
                    <optgroup label={text.quickPitchAllGroup}>
                      {PITCH_OPTIONS.map(p => (
                        <option key={`all-${p.label}`} value={String(p.hz)}>
                          {p.label} ({Math.round(p.hz)} Hz)
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </label>
                <label className="flex items-center gap-1.5 rounded-lg border border-sky-200 bg-white px-2 py-0.5 text-[11px] font-bold text-slate-700">
                  <span className="shrink-0 text-[10px] font-black text-sky-700">{text.timbreTabLabel}</span>
                  <select
                    data-testid="easy-quick-timbre-select"
                    value={timbreSet.activePresetId ?? ''}
                    onChange={e => selectPreviewTimbre(e.target.value || null)}
                    className="bg-transparent text-[11px] font-black text-slate-800 outline-none"
                  >
                    <option value="">{text.timbreBaseLabel}</option>
                    {allTimbrePresets.map(p => (
                      <option key={`qtp-${p.id}`} value={p.id}>
                        {timbreLabel(p)}
                      </option>
                    ))}
                  </select>
                </label>
                {gridOpen && <span className="text-[11px] font-bold text-slate-400">{text.cellHint}</span>}
                {gridOpen && (
                  <div className="ml-auto flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="easy-multi-select-toggle"
                      aria-pressed={multiSelectMode}
                      onClick={() => setMultiSelectMode(v => !v)}
                      className={`flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-black transition-colors ${multiSelectMode ? 'border-indigo-400 bg-indigo-600 text-white' : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300'}`}
                    >
                      <CheckSquare size={11} /> {text.multiSelectMode}
                    </button>
                    <button
                      type="button"
                      data-testid="easy-select-all-cells"
                      onClick={() => {
                        const all = bankEntries.map(e => e.alias);
                        setSelectedAliases(all);
                        setSelected(all[0] ?? null);
                      }}
                      className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-black text-slate-600 hover:border-indigo-300"
                    >
                      {text.selectAllCells}
                    </button>
                    {selectedEntries.length > 0 && (
                      <button
                        type="button"
                        data-testid="easy-clear-selection"
                        onClick={() => { setSelectedAliases([]); setSelected(null); }}
                        className="rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-black text-indigo-700 hover:bg-indigo-100"
                      >
                        {text.clearSelection} ({selectedEntries.length})
                      </button>
                    )}
                    {bakedCount > 0 && (
                      <button
                        type="button"
                        data-testid="easy-clear-all-baked"
                        onClick={clearAllBaked}
                        className="flex items-center gap-1 rounded-full border border-orange-200 bg-orange-50 px-2.5 py-0.5 text-[10px] font-black text-orange-700 hover:bg-orange-100"
                      >
                        <Flame size={11} /> {text.clearAllBaked(bakedCount)}
                      </button>
                    )}
                  </div>
                )}
              </div>
                {gridOpen && (
                  <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200/80 bg-slate-50/80 px-2.5 py-2">
                    <div className="relative flex min-w-[150px] flex-1 items-center">
                      <Search size={12} className="pointer-events-none absolute left-2.5 text-slate-400" />
                      <input
                        data-testid="easy-grid-search"
                        type="text"
                        value={gridSearch}
                        onChange={e => setGridSearch(e.target.value)}
                        placeholder={text.gridSearchPlaceholder}
                        className="w-full rounded-lg border border-slate-200 bg-white py-1 pl-7 pr-6 text-[11px] font-bold text-slate-700 outline-none focus:border-indigo-400"
                      />
                      {gridSearch && (
                        <button
                          type="button"
                          onClick={() => setGridSearch('')}
                          className="absolute right-1.5 rounded p-0.5 text-slate-400 hover:text-slate-600"
                        >
                          <X size={11} />
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-0.5">
                      {([
                        { id: 'all', label: text.gridFilterAll, count: null },
                        { id: 'issues', label: text.gridFilterIssues, count: issueCellCount },
                        { id: 'edited', label: text.gridFilterEdited, count: editedCellCount },
                      ] as const).map(item => (
                        <button
                          key={item.id}
                          type="button"
                          data-testid={`easy-grid-filter-${item.id}`}
                          aria-pressed={gridFilter === item.id}
                          onClick={() => setGridFilter(item.id)}
                          className={`rounded-md px-2 py-0.5 text-[10px] font-black transition-colors ${gridFilter === item.id ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                        >
                          {item.label}{item.count !== null && item.count > 0 ? ` (${item.count})` : ''}
                        </button>
                      ))}
                    </div>
                    <span className="hidden lg:inline text-[10px] font-bold text-slate-400">{text.gridKeyboardHint}</span>
                  </div>
                )}
              {gridOpen && visibleGrid.length === 0 && (
                <p data-testid="easy-grid-empty" className="py-6 text-center text-xs font-bold text-slate-400">{text.gridNoMatch}</p>
              )}
              {gridOpen && visibleGrid.map(({ row, label, cells }) => {
                const rowEntries = cells.filter((c): c is TandokuEntry => c !== null);
                const rowAllSelected = rowEntries.length > 0 && rowEntries.every(c => selectedSet.has(c.alias));
                return (
                <React.Fragment key={row}>
                {bankLanguage === 'ko' && row === 'ko-batchim-a' && <p className="pt-2 text-[11px] font-black text-slate-500">{text.batchim}</p>}
                {bankLanguage === 'en' && row === 'en-V-1' && <p className="pt-1 text-[11px] font-black text-slate-500">{text.englishVowelsLabel}</p>}
                {bankLanguage === 'en' && row === 'en-p' && <p className="pt-2 text-[11px] font-black text-slate-500">{text.englishConsonantsLabel}</p>}
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid={`easy-row-select-${row}`}
                    title={text.selectRow}
                    onClick={() => toggleRowSelection(cells)}
                    disabled={!prepared}
                    className={`flex h-9 w-7 shrink-0 items-center justify-center rounded-lg border text-[10px] font-black transition-colors disabled:opacity-40 ${rowAllSelected ? 'border-indigo-400 bg-indigo-600 text-white' : 'border-slate-200 bg-slate-50 text-slate-400 hover:border-indigo-300 hover:text-indigo-600'}`}
                  >
                    <CheckSquare size={12} />
                  </button>
                  <button
                    data-testid={`easy-row-${row}`}
                    title={text.rowPlay}
                    onClick={() => (playing === `row:${row}` ? stop() : void playRow(row))}
                    disabled={!prepared}
                    className="flex h-9 w-12 shrink-0 items-center justify-center gap-1 rounded-lg border border-slate-200 bg-slate-50 text-[10px] font-black text-slate-500 hover:bg-slate-100 disabled:opacity-40"
                  >
                    {renderingRow === row ? <Loader2 size={11} className="animate-spin text-indigo-500" /> : playing === `row:${row}` ? <Square size={11} /> : <Play size={11} />} {label}
                  </button>
                  {cells.map((entry, k) => {
                    if (!entry) return <div key={k} className={`h-9 flex-1 ${bankLanguage === 'ko' ? 'min-w-[2.75rem]' : bankLanguage === 'en' ? 'min-w-[3.25rem]' : ''}`} />;
                    const issues = issuesByAlias.get(entry.alias) ?? [];
                    const tone = issues.some(i => i.severity === 'error') ? 'border-rose-400 bg-rose-50' : issues.length > 0 ? 'border-amber-300 bg-amber-50' : 'border-slate-200 bg-white';
                    const isSel = selectedSet.has(entry.alias) || selected === entry.alias;
                    return (
                      <button
                        key={entry.alias}
                        data-testid={`easy-cell-${entry.roman}`}
                        onClick={e => handleCellClick(entry, e)}
                        disabled={!prepared}
                        title={entry.label ? entry.alias : undefined}
                        className={`relative h-9 flex-1 rounded-lg border font-black text-slate-800 transition-all hover:border-indigo-300 disabled:opacity-40 ${bankLanguage === 'ko' ? 'min-w-[2.75rem] text-sm' : bankLanguage === 'en' ? 'min-w-[3.25rem] text-xs' : 'text-sm'} ${tone} ${isSel ? 'ring-2 ring-indigo-500 bg-indigo-50/70' : ''} ${playing === entry.alias ? 'bg-indigo-100' : ''}`}
                      >
                        {entry.label ?? entry.alias}
                        {settings.overrides[entry.alias] && !settings.overrides[entry.alias].baked && <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-indigo-500" />}
                        {settings.overrides[entry.alias]?.baked && <Flame data-testid={`easy-cell-baked-${entry.roman}`} size={11} className="absolute right-1 top-1 text-orange-500" />}
                      </button>
                    );
                  })}
                </div>
                </React.Fragment>
                );
              })}
              {gridOpen && (
                <div data-testid="easy-grid-extras" className="space-y-1.5 pt-3">
                  <p className="pt-2 text-[11px] font-black text-slate-500">{text.extrasSectionLabel}</p>
                  <div className="flex items-center gap-1.5">
                    <span className="flex h-9 w-[4.75rem] shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 px-1 text-[10px] font-black text-slate-500">
                      {text.extrasBreathRow}
                    </span>
                    {(['br1', 'br2', 'vf'] as const).map(alias => {
                      const key = `extra:${alias}`;
                      const active = playing === key;
                      return (
                        <button
                          key={alias}
                          type="button"
                          data-testid={`easy-extra-${alias}`}
                          onClick={() => playExtraPart(alias)}
                          disabled={!prepared}
                          className={`flex h-9 flex-1 items-center justify-center gap-1 rounded-lg border text-xs font-black text-slate-800 transition-all hover:border-indigo-300 disabled:opacity-40 ${active ? 'border-indigo-400 bg-indigo-100 ring-2 ring-indigo-500' : 'border-slate-200 bg-white'}`}
                        >
                          {active ? <Square size={11} /> : <Play size={11} />}
                          {text.extraLabels[alias]}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex items-start gap-1.5">
                    <span className="flex h-9 w-[4.75rem] shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 px-1 text-[10px] font-black text-slate-500">
                      {text.extrasVfRow}
                    </span>
                    <div className="grid flex-1 gap-1.5" style={{ gridTemplateColumns: bankLanguage === 'en' ? 'repeat(8, minmax(3.25rem, 1fr))' : `repeat(${extraEndingVowelKeys(bankLanguage).length}, minmax(2.75rem, 1fr))` }}>
                      {extraEndingVowelKeys(bankLanguage).map(vk => {
                        const alias = `vf ${vk}`;
                        const key = `extra:${alias}`;
                        const active = playing === key;
                        return (
                          <button
                            key={alias}
                            type="button"
                            data-testid={`easy-extra-vf-${vk}`}
                            onClick={() => playExtraPart(alias)}
                            disabled={!prepared}
                            className={`h-9 rounded-lg border font-black text-slate-800 transition-all hover:border-indigo-300 disabled:opacity-40 ${bankLanguage === 'en' ? 'text-xs' : 'text-xs'} ${active ? 'border-indigo-400 bg-indigo-100 ring-2 ring-indigo-500' : 'border-slate-200 bg-white'}`}
                          >
                            {alias}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="flex items-start gap-1.5">
                    <span className="flex h-9 w-[4.75rem] shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 px-1 text-[10px] font-black text-slate-500">
                      {text.extrasEndingRow}
                    </span>
                    <div className="grid flex-1 gap-1.5" style={{ gridTemplateColumns: bankLanguage === 'en' ? 'repeat(8, minmax(3.25rem, 1fr))' : `repeat(${extraEndingVowelKeys(bankLanguage).length}, minmax(2.75rem, 1fr))` }}>
                      {extraEndingVowelKeys(bankLanguage).map(vk => {
                        const alias = `${vk} R`;
                        const key = `extra:${alias}`;
                        const active = playing === key;
                        return (
                          <button
                            key={alias}
                            type="button"
                            data-testid={`easy-extra-end-${vk}`}
                            onClick={() => playExtraPart(alias)}
                            disabled={!prepared}
                            className={`h-9 rounded-lg border font-black text-slate-800 transition-all hover:border-indigo-300 disabled:opacity-40 ${bankLanguage === 'en' ? 'text-xs' : 'text-sm'} ${active ? 'border-indigo-400 bg-indigo-100 ring-2 ring-indigo-500' : 'border-slate-200 bg-white'}`}
                          >
                            {alias}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
              </div>
            </>
          )}
          {vowelFile && format !== 'tandoku' && bank && bank.lines.length > 0 && (() => {
            const issuesOf = (l: BankLine) => bank.check.issues.filter(i => i.alias === l.name || (i.alias !== undefined && l.aliases.includes(i.alias)));
            const problemLineCount = bank.lines.reduce((acc, l) => acc + (issuesOf(l).length > 0 ? 1 : 0), 0);
            const shown = bank.lines.filter(l => !problemOnly || issuesOf(l).length > 0);
            return (
              <div data-testid="easy-lines" className={`mt-4 rounded-2xl border border-slate-200 bg-white/70 p-3 ${isMobile && mobileTab !== 'grid' ? 'hidden' : ''}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    data-testid="easy-lines-toggle"
                    aria-expanded={linesOpen}
                    onClick={() => setLinesOpen(o => !o)}
                    className="flex items-center gap-1.5 text-xs font-black text-slate-700 hover:text-indigo-600"
                  >
                    <ChevronDown size={14} className={`transition-transform ${linesOpen ? '' : '-rotate-90'}`} />
                    <span>{text.lines} · {bank.lines.length}</span>
                    {problemLineCount > 0 && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-black text-amber-700">
                        {problemLineCount}
                      </span>
                    )}
                  </button>
                  {linesOpen && (
                    <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-500">
                      <input type="checkbox" data-testid="easy-lines-problem-only" checked={problemOnly} onChange={e => setProblemOnly(e.target.checked)} />
                      {text.problemOnly}
                    </label>
                  )}
                </div>
                {linesOpen && (
                  <div className="mt-2 space-y-2">
                    <p className="text-[10px] font-bold text-slate-400">{text.linesHint}</p>
                    {shown.length === 0 && <p data-testid="easy-lines-empty" className="text-[11px] font-bold text-emerald-600">{text.noProblemLines}</p>}
                    <div className="max-h-72 space-y-1 overflow-y-auto pr-1 custom-scrollbar">
                      {shown.map(l => {
                        const issues = issuesOf(l);
                        const key = `line:${l.name}`;
                        return (
                          <div key={l.name} data-testid={`easy-line-${l.name}`} className="flex items-center gap-2 rounded-lg bg-white px-2 py-1">
                            <button onClick={() => (playing === key ? stop() : void playSamples(l.samples, key))} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                              {playing === key ? <Square size={11} className="shrink-0 text-indigo-500" /> : <Play size={11} className="shrink-0 text-slate-400" />}
                              <span className="w-16 shrink-0 font-mono text-[10px] text-slate-400">{l.name}</span>
                              <span className="truncate text-xs font-bold text-slate-700">{l.morae}</span>
                            </button>
                            {issues.length > 0 && (
                              <span title={issues.map(i => `${i.alias}: ${text.codes[i.code] ?? i.code}`).join('\n')} className={`shrink-0 rounded px-1.5 text-[10px] font-black ${issues.some(i => i.severity === 'error') ? 'bg-rose-100 text-rose-600' : 'bg-amber-100 text-amber-700'}`}>{issues.length}</span>
                            )}
                            {l.rerollable && (
                              <button
                                data-testid={`easy-line-reroll-${l.name}`}
                                title={text.rerollLine}
                                onClick={() => setSettings({ lineSeeds: { ...(settings.lineSeeds ?? {}), [l.name]: Math.floor(Math.random() * 1e9) } })}
                                className="shrink-0 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                              >
                                <Dices size={12} />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        </div>

        {/* Right column: the bank's state and its voice, then the selected cell (left: sources and output). */}
        <div className={`w-full flex-col gap-4 xl:w-72 xl:shrink-0 ${isMobile && mobileTab !== 'tune' && !mobileSheetOpen ? 'hidden' : 'flex'}`}>
          <div data-testid="easy-check" className={`space-y-2 rounded-xl border border-slate-200 bg-white p-3 ${isMobile && mobileTab !== 'tune' ? 'hidden' : ''}`}>
            <div className="flex items-center justify-between gap-2">
              <button data-testid="easy-check-toggle" aria-expanded={checkOpen} onClick={toggleCheck} className="flex items-center gap-1 text-xs font-black text-slate-700">
                <ChevronDown size={14} className={`transition-transform ${checkOpen ? '' : '-rotate-90'}`} /> {text.check}
              </button>
              {checking || analyzing ? (
                <span className="flex items-center gap-1 text-[11px] font-bold text-slate-400">
                  <Loader2 size={12} className="animate-spin" />
                  {analyzing
                    ? (analyzeProgress ? `${text.analyzing} ${analyzeProgress[0]}/${analyzeProgress[1]}` : text.analyzing)
                    : progress
                      ? text.building(progress[0], progress[1])
                      : text.checking}
                </span>
              ) : bank ? (
                bank.check.errors === 0 && bank.check.warnings === 0 ? (
                  <span data-testid="easy-check-summary" className="flex items-center gap-1 text-[11px] font-black text-emerald-600"><CheckCircle2 size={13} /> {text.checkOk}</span>
                ) : (
                  <span data-testid="easy-check-summary" className="flex items-center gap-2 text-[11px] font-black">
                    {bank.check.errors > 0 && <span className="text-rose-600">{text.errors(bank.check.errors)}</span>}
                    {bank.check.warnings > 0 && <span className="text-amber-600">{text.warnings(bank.check.warnings)}</span>}
                  </span>
                )
              ) : null}
            </div>
            {checkOpen && autoFixSummary && autoFixSummary.total > 0 && (
              <p data-testid="easy-autofix-notice" className="flex items-center gap-1.5 rounded-lg bg-emerald-50 px-2 py-1 text-[10px] font-bold leading-snug text-emerald-700">
                <Wand2 size={11} className="shrink-0" />
                {text.autoFixedNotice(autoFixSummary)}
              </p>
            )}
            {checkOpen && oneClickUndo && (
              <div data-testid="easy-oneclick-undo-bar" className="flex items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1.5 text-[10px] font-bold text-indigo-800">
                <span className="min-w-0 truncate" title={oneClickUndo.summaryParts.join(' · ')}>
                  {text.oneClickApplied(oneClickUndo.summaryParts)}
                </span>
                <button
                  type="button"
                  data-testid="easy-oneclick-undo"
                  onClick={undoOneClickFix}
                  className="flex shrink-0 items-center gap-1 rounded bg-white px-2 py-0.5 text-[10px] font-black text-indigo-700 shadow-sm hover:bg-indigo-100"
                >
                  <RotateCcw size={10} /> {text.oneClickUndo}
                </button>
              </div>
            )}
            {checkOpen && oneClickPlan && activeVowelProfile && (
              <div data-testid="easy-oneclick-card" className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50/80 p-2">
                {(() => {
                  const selectedActionCount = oneClickPlan.actions.filter(a => {
                    if (a.group === 'pitch') return oneClickIncludePitch;
                    if (a.group === 'trim') return oneClickIncludeTrim;
                    return true;
                  }).length;
                  const canApply = selectedActionCount > 0;
                  const pitchAction = oneClickPlan.actions.find(a => a.kind === 'target-pitch');
                  const trimAction = oneClickPlan.actions.find(a => a.kind === 'trim-normalize');
                  return (
                    <>
                      <button
                        type="button"
                        data-testid="easy-oneclick-apply"
                        disabled={!canApply}
                        onClick={applyOneClickFix}
                        className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-[11px] font-black text-white shadow-sm transition-colors hover:bg-indigo-700 disabled:bg-slate-300 disabled:text-slate-500"
                      >
                        <Wand2 size={12} />
                        {canApply ? text.oneClickApplyCount(selectedActionCount) : text.oneClickApply}
                      </button>
                      {!oneClickPlan.hasAnyChange && (
                        <p className="text-[10px] font-bold text-emerald-700">{text.oneClickOptimal}</p>
                      )}
                      {oneClickPlan.defaultChanged && (
                        <div className="flex flex-wrap gap-1">
                          {oneClickPlan.actions
                            .filter(a => a.group === 'settings')
                            .map((a, idx) => (
                              <span key={`${a.kind}-${idx}`} className="rounded bg-white px-1.5 py-0.5 text-[9px] font-bold text-slate-600 border border-slate-200">
                                {text.oneClickActionLabels[a.kind]?.(a.fromValue, a.toValue) ?? a.toValue}
                              </span>
                            ))}
                        </div>
                      )}
                      {(pitchAction || (trimAction && onRegisterAudioBuffers)) && (
                        <div className="space-y-1 border-t border-slate-200/80 pt-1.5">
                          {pitchAction && (
                            <label className="flex items-center gap-1.5 text-[10px] font-bold text-slate-600">
                              <input
                                type="checkbox"
                                data-testid="easy-oneclick-opt-pitch"
                                checked={oneClickIncludePitch}
                                onChange={e => setOneClickIncludePitch(e.target.checked)}
                              />
                              <span className="truncate">{text.oneClickOptPitch(pitchAction.toValue)}</span>
                            </label>
                          )}
                          {trimAction && onRegisterAudioBuffers && (
                            <label className="flex items-center gap-1.5 text-[10px] font-bold text-slate-600">
                              <input
                                type="checkbox"
                                data-testid="easy-oneclick-opt-trim"
                                checked={oneClickIncludeTrim}
                                onChange={e => setOneClickIncludeTrim(e.target.checked)}
                              />
                              <span className="truncate">{text.oneClickOptTrim(trimAction.toValue)}</span>
                            </label>
                          )}
                        </div>
                      )}
                      <p className="text-[9px] font-bold leading-snug text-slate-400">{text.oneClickDefaultNote}</p>
                    </>
                  );
                })()}
              </div>
            )}
            {checkOpen && bankIssues.map((i, idx) => (
              <p key={`${i.code}-${idx}`} className="flex gap-1.5 text-[10px] font-bold leading-snug text-amber-700">
                <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                {i.message.includes('[') ? i.message : (text.sourceNotice[i.code] ?? i.message)}
              </p>
            ))}
            {checkOpen && aliasIssues.length > 0 && (
              <div className="space-y-1">
                <div className="max-h-56 space-y-1 overflow-y-auto pr-1 custom-scrollbar">
                  {(showAllIssues ? aliasIssues : aliasIssues.slice(0, 8)).map((i, k) => (
                    <button
                      key={k}
                      onClick={() => {
                        setSelected(i.alias!);
                        setSelectedAliases([i.alias!]);
                        if (!gridOpen) setGridOpen(true);
                        if (isFilteringGrid) {
                          setGridSearch('');
                          setGridFilter('all');
                        }
                        const target = bankEntries.find(e => e.alias === i.alias);
                        if (target) playCell(target);
                      }}
                      className={`flex w-full gap-1.5 rounded-md px-1 py-0.5 text-left text-[10px] font-bold leading-snug hover:bg-slate-50 ${i.severity === 'error' ? 'text-rose-600' : 'text-amber-700'}`}
                    >
                      {i.severity === 'error' ? <XCircle size={12} className="mt-0.5 shrink-0" /> : <AlertTriangle size={12} className="mt-0.5 shrink-0" />}
                      <span><b>{i.alias}</b> {text.codes[i.code] ?? i.code}: {i.message}</span>
                    </button>
                  ))}
                </div>
                {aliasIssues.length > 8 && (
                  <button
                    type="button"
                    data-testid="easy-check-show-all"
                    onClick={() => setShowAllIssues(v => !v)}
                    className="text-[10px] font-black text-indigo-600 hover:underline"
                  >
                    {showAllIssues ? text.showFewerIssues : text.showAllIssues(aliasIssues.length)}
                  </button>
                )}
              </div>
            )}
          </div>
          <div className={isMobile && (!mobileSheetOpen || !(selectedEntries.length > 1 || (selectedEntry && prepared))) ? 'hidden' : (isMobile && mobileSheetOpen ? 'fixed inset-0 z-50 flex items-end bg-slate-900/40 backdrop-blur-[1px]' : '')} onClick={isMobile && mobileSheetOpen ? e => { if (e.target === e.currentTarget) setMobileSheetOpen(false); } : undefined}>
          <div className={isMobile && mobileSheetOpen && (selectedEntries.length > 1 || (selectedEntry && prepared)) ? 'max-h-[80vh] w-full overflow-y-auto rounded-t-3xl border-t border-slate-200 bg-slate-50 p-3 shadow-2xl' : ''}>
          {isMobile && mobileSheetOpen && (selectedEntries.length > 1 || (selectedEntry && prepared)) && (
            <div className="mb-2 flex items-center justify-between px-1">
              <div className="h-1 w-10 rounded-full bg-slate-300" />
              <button
                type="button"
                data-testid="easy-mobile-sheet-close"
                onClick={() => setMobileSheetOpen(false)}
                className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-black text-slate-600"
              >
                <X size={13} /> {mobileTabLabels.closeSheet}
              </button>
            </div>
          )}
          {selectedEntries.length > 1 && prepared ? (() => {
            const editable = selectedEntries.filter(e => !settings.overrides[e.alias]?.baked);
            const bakedInSel = selectedEntries.length - editable.length;
            const editableCons = editable.filter(e => Boolean(e.consonant));
            const shared = <T,>(list: TandokuEntry[], get: (ov: EntryOverride) => T): { mixed: boolean; value: T | undefined } => {
              if (list.length === 0) return { mixed: false, value: undefined };
              const first = get(settings.overrides[list[0].alias] ?? {});
              const same = list.every(e => get(settings.overrides[e.alias] ?? {}) === first);
              return { mixed: !same, value: first };
            };
            const cScale = shared(editableCons, ov => ov.consonantScale ?? 1);
            const cGain = shared(editableCons, ov => ov.consonantGainDb ?? 0);
            const cTrans = shared(editableCons, ov => ov.transitionScale ?? 1);
            const vLevel = shared(editable, ov => ov.level);
            const vLen = shared(editable, ov => ov.vowelMs ?? settings.vowelMs);
            const selAliases = selectedEntries.map(e => e.alias);
            const hasAnyOverride = editable.some(e => Boolean(settings.overrides[e.alias]));
            const previewLabels = selectedEntries.slice(0, 10).map(e => e.label ?? e.alias).join(', ');
            return (
              <div data-testid="easy-bulk-cell-editor" className="space-y-3 rounded-2xl border border-indigo-200 bg-white p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-black text-indigo-700">{text.bulkCellsTitle(selectedEntries.length)}</span>
                  <button
                    type="button"
                    onClick={() => { setSelectedAliases([]); setSelected(null); }}
                    className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-black text-slate-600 hover:bg-slate-100"
                  >
                    {text.clearSelection}
                  </button>
                </div>
                <p className="truncate rounded-lg bg-indigo-50/70 px-2.5 py-1 text-[10px] font-bold text-indigo-700">
                  {previewLabels}{selectedEntries.length > 10 ? ` +${selectedEntries.length - 10}` : ''}
                </p>
                {bakedInSel > 0 && (
                  <p className="flex items-center gap-1.5 text-[10px] font-bold text-orange-700">
                    <Flame size={11} className="shrink-0" /> {text.bulkSkippedBaked(bakedInSel)}
                  </p>
                )}
                {editableCons.length > 0 && (
                  <>
                    <Slider
                      key={`bulk:clen:${editableCons.length}`}
                      testId="easy-bulk-consonant-length"
                      label={text.consonantLength}
                      value={cScale.value ?? 1}
                      min={0.5}
                      max={2}
                      step={0.05}
                      display={cScale.mixed ? text.bulkMixed : `x${(cScale.value ?? 1).toFixed(2)}`}
                      onChange={v => setBulkOverride(selAliases, { consonantScale: v === 1 ? undefined : v }, true)}
                    />
                    <Slider
                      key={`bulk:cgain:${editableCons.length}`}
                      testId="easy-bulk-consonant-gain"
                      label={text.consonantStrength}
                      value={cGain.value ?? 0}
                      min={-12}
                      max={12}
                      step={0.5}
                      display={cGain.mixed ? text.bulkMixed : `${(cGain.value ?? 0) >= 0 ? '+' : ''}${(cGain.value ?? 0).toFixed(1)} dB`}
                      onChange={v => setBulkOverride(selAliases, { consonantGainDb: v === 0 ? undefined : v }, true)}
                    />
                    <Slider
                      key={`bulk:trans:${editableCons.length}`}
                      testId="easy-bulk-transition"
                      label={text.transition}
                      value={cTrans.value ?? 1}
                      min={0.5}
                      max={2}
                      step={0.05}
                      display={cTrans.mixed ? text.bulkMixed : `x${(cTrans.value ?? 1).toFixed(2)}`}
                      onChange={v => setBulkOverride(selAliases, { transitionScale: v === 1 ? undefined : v }, true)}
                    />
                  </>
                )}
                {editable.length > 0 && (
                  <>
                    <Slider
                      key={`bulk:vlevel:${editable.length}`}
                      testId="easy-bulk-vowel-level"
                      label={text.vowelLevel}
                      value={vLevel.value ?? settings.level}
                      min={0}
                      max={5}
                      step={1}
                      display={vLevel.mixed ? text.bulkMixed : (vLevel.value === undefined ? text.followBank : `${vLevel.value} / 5`)}
                      onChange={v => setBulkOverride(selAliases, { level: v })}
                    />
                    <Slider
                      key={`bulk:vlen:${editable.length}`}
                      testId="easy-bulk-vowel-length"
                      label={text.vowelLength}
                      value={vLen.value ?? settings.vowelMs}
                      min={250}
                      max={1200}
                      step={10}
                      display={vLen.mixed ? text.bulkMixed : `${vLen.value ?? settings.vowelMs} ms`}
                      onChange={v => setBulkOverride(selAliases, { vowelMs: v === settings.vowelMs ? undefined : v })}
                    />
                  </>
                )}
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    data-testid="easy-bulk-reroll"
                    disabled={editable.length === 0}
                    onClick={() => setBulkOverride(selAliases, 'reroll')}
                    className="flex items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white py-1.5 text-[11px] font-black text-slate-600 disabled:opacity-40"
                  >
                    <Dices size={12} /> {text.bulkReroll}
                  </button>
                  <button
                    type="button"
                    data-testid="easy-bulk-reset"
                    disabled={!hasAnyOverride}
                    onClick={() => setBulkOverride(selAliases, null)}
                    className="flex items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white py-1.5 text-[11px] font-black text-slate-600 disabled:opacity-40"
                  >
                    <RotateCcw size={12} /> {text.bulkReset}
                  </button>
                </div>
              </div>
            );
          })() : selectedEntry && prepared ? (
            <div data-testid="easy-cell-editor" className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black text-slate-600">{text.cell}</span>
                <button onClick={() => playCell(selectedEntry)} className="flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3 py-1.5 text-xs font-black text-white"><Play size={12} /> {selectedEntry.alias}</button>
              </div>
              {o.baked && (
                <div data-testid="easy-cell-baked-note" className="space-y-2 rounded-lg border border-orange-200 bg-orange-50 p-2.5">
                  <p className="flex gap-1.5 text-[10px] font-bold leading-snug text-orange-800"><Flame size={12} className="mt-0.5 shrink-0" /> {bakedAudio[selectedEntry.alias] ? text.bakedNote : text.bakedMissing}</p>
                  <button data-testid="easy-cell-unbake" onClick={() => setOverride(selectedEntry.alias, { baked: undefined })} className="w-full rounded-md border border-orange-300 bg-white py-1 text-[11px] font-black text-orange-700">{text.unbake}</button>
                </div>
              )}
              <button data-testid="easy-cell-open-studio" onClick={() => openInStudio(selectedEntry)} className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white py-1.5 text-[11px] font-black text-slate-700">
                <Scissors size={12} /> {text.openStudio}
              </button>
              {!o.baked && selectedEntry.consonant && (
                <>
                  <Slider key={`${selectedEntry.alias}:clen`} testId="easy-cell-consonant-length" label={text.consonantLength} value={o.consonantScale ?? 1} min={0.5} max={2} step={0.05} display={`x${(o.consonantScale ?? 1).toFixed(2)}`} onChange={v => setOverride(selectedEntry.alias, { consonantScale: v === 1 ? undefined : v })} />
                  <Slider key={`${selectedEntry.alias}:cgain`} testId="easy-cell-consonant-gain" label={text.consonantStrength} value={o.consonantGainDb ?? 0} min={-12} max={12} step={0.5} display={`${(o.consonantGainDb ?? 0) >= 0 ? '+' : ''}${(o.consonantGainDb ?? 0).toFixed(1)} dB`} onChange={v => setOverride(selectedEntry.alias, { consonantGainDb: v === 0 ? undefined : v })} />
                  <Slider key={`${selectedEntry.alias}:trans`} label={text.transition} value={o.transitionScale ?? 1} min={0.5} max={2} step={0.05} display={`x${(o.transitionScale ?? 1).toFixed(2)}`} onChange={v => setOverride(selectedEntry.alias, { transitionScale: v === 1 ? undefined : v })} />
                </>
              )}
              {!o.baked && <Slider key={`${selectedEntry.alias}:vlevel`} label={text.vowelLevel} value={o.level ?? settings.level} min={0} max={5} step={1} display={o.level === undefined ? text.followBank : `${o.level} / 5`} onChange={v => setOverride(selectedEntry.alias, { level: v })} />}
              {!o.baked && <Slider key={`${selectedEntry.alias}:vlen`} label={text.vowelLength} value={o.vowelMs ?? settings.vowelMs} min={250} max={1200} step={10} display={`${o.vowelMs ?? settings.vowelMs} ms`} onChange={v => setOverride(selectedEntry.alias, { vowelMs: v === settings.vowelMs ? undefined : v })} />}
              {!o.baked && (selectedEntry.consonant || selectedEntry.coda) && (
                <button
                  data-testid="easy-cell-open-advanced"
                  onClick={() => {
                    const cellLevel = o.level ?? settings.level;
                    const coda = selectedEntry.coda;
                    // A batchim's coda is not stretched with the bank's consonant length (it is held).
                    const bankLengthFactor = coda ? 1 : consonantLengthFactor(settings, cellLevel);
                    const bankLevelDb = prepared ? consonantLevelDb(prepared, settings, cellLevel) : 0;
                    const cellSpec = coda ? o.consonant ?? coda.spec : cellConsonantSpec(selectedEntry, o)!;
                    onOpenInAdvanced({
                      alias: selectedEntry.alias,
                      consonantId: coda ? coda.id : selectedEntry.consonant!,
                      label: selectedEntry.label,
                      consonantLabel: selectedEntry.label ? `${cellSpec.id}${coda ? ` ${text.batchim}` : ''}` : undefined,
                      vowel: selectedEntry.vowel ?? 'a',
                      spec: withBankConsonant(cellSpec, bankLengthFactor, bankLevelDb),
                      noiseSourceId: resolveConsonantSourceId(recipeSourceMapping(recipe), coda ? coda.id : (cellSpec.id ?? selectedEntry.consonant)),
                      voiceSourceId: resolveVowelSourceId(recipeSourceMapping(recipe), selectedEntry.vowelKey ?? selectedEntry.korean ?? selectedEntry.vowel),
                      bankLengthFactor,
                      bankLevelDb,
                    });
                  }}
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 py-1.5 text-[11px] font-black text-indigo-700"
                >
                  <Wand2 size={12} /> {text.openAdvanced}
                </button>
              )}
              {!o.baked && selectedEntry.vowel && (!selectedEntry.formants || selectedEntry.korean || (selectedEntry.vowelKey && selectedEntry.vowelKey in ENGLISH_VOWEL_SHAPES)) && prepared && onOpenInTract && (
                <button
                  data-testid="easy-cell-open-tract"
                  onClick={() => {
                    const entry = selectedEntry;
                    const base = settings;
                    const korean = entry.korean;
                    const englishKey = entry.vowelKey && entry.vowelKey in ENGLISH_VOWEL_SHAPES ? (entry.vowelKey as EnglishVowel) : undefined;
                    const vowelSet: 'ja' | 'ko' | 'en' = korean ? 'ko' : englishKey ? 'en' : 'ja';
                    const key = korean ?? englishKey ?? entry.vowel!;
                    const bankShape = (
                      korean ? base.koreanVowelTracts?.[korean]
                        : englishKey ? base.englishVowelTracts?.[englishKey]
                          : base.vowelTracts?.[entry.vowel!]
                    ) ?? defaultCellTract(key, tractSetFor(vowelSet));
                    onOpenInTract({
                      target: 'cell',
                      alias: entry.alias,
                      label: entry.label,
                      vowel: key,
                      vowelSet,
                      tract: o.tract ?? bankShape,
                      base: bankShape,
                      level: o.level ?? base.level,
                      live: liveVowel(key, vowelSet),
                      render: (tract, level) => {
                        const { settings: curBase, prepared: curPrepared } = latestRef.current;
                        if (!curPrepared) return { samples: new Float32Array(1), sampleRate: UTAU_SAMPLE_RATE, vowelStartSec: 0 };
                        const own = curBase.overrides[entry.alias] ?? {};
                        const st = { ...curBase, overrides: { ...curBase.overrides, [entry.alias]: { ...own, tract, level } } };
                        const r = renderTandokuEntry(curPrepared, entry, st);
                        const v = r.phonemes.find(ph => ph.kind === 'vowel');
                        return { samples: r.samples, sampleRate: UTAU_SAMPLE_RATE, vowelStartSec: (v?.start ?? 0) / UTAU_SAMPLE_RATE };
                      },
                    });
                  }}
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-orange-200 bg-orange-50 py-1.5 text-[11px] font-black text-orange-700"
                >
                  <Wand2 size={12} /> {text.openTract}
                </button>
              )}
              {o.consonant && <p data-testid="easy-cell-advanced-note" className="text-[10px] font-bold text-indigo-600">{text.editedInAdvanced}</p>}
              {o.tract && <p data-testid="easy-cell-tract-note" className="text-[10px] font-bold text-orange-600">{text.editedInTract}</p>}
              <div className="grid grid-cols-2 gap-2 pt-1">
                <button data-testid="easy-cell-reroll" onClick={() => setOverride(selectedEntry.alias, { seed: Math.floor(Math.random() * 1e9) })} className="flex items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white py-1.5 text-[11px] font-black text-slate-600"><Dices size={12} /> {text.rerollCell}</button>
                <button onClick={() => setOverride(selectedEntry.alias, null)} disabled={!settings.overrides[selectedEntry.alias]} className="flex items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white py-1.5 text-[11px] font-black text-slate-600 disabled:opacity-40"><RotateCcw size={12} /> {text.resetCell}</button>
              </div>
              {(issuesByAlias.get(selectedEntry.alias) ?? []).map((i, k) => (
                <p key={k} className={`text-[10px] font-bold leading-snug ${i.severity === 'error' ? 'text-rose-600' : 'text-amber-700'}`}>{text.codes[i.code] ?? i.code}: {i.message}</p>
              ))}
            </div>
          ) : null}
          <p className={`${selectedEntries.length > 1 || selectedEntry ? 'mt-2 ' : ''}text-center text-[10px] font-bold text-slate-400`}>{text.pitch}: {pitchLabel} · {text.level} {settings.level} · {text.material} {settings.material ?? 5 - settings.level}</p>
          </div>
          </div>
          <div className={`flex flex-col gap-4 ${isMobile && mobileTab !== 'tune' ? 'hidden' : ''}`}>
          <div data-testid="easy-clarity-balance-card" className="space-y-2 rounded-xl border border-indigo-200 bg-indigo-50/40 p-3">
            <Slider
              testId="easy-clarity-balance"
              label={text.clarityBalance}
              value={clarityBalanceStep ?? (settings.rawVowelDirect ? 0 : Math.max(1, Math.min(5, settings.level || 1)))}
              min={0}
              max={5}
              step={1}
              display={clarityBalanceStep !== null ? `${clarityBalanceStep} / 5 · ${text.clarityLevels[clarityBalanceStep]}` : text.clarityCustom}
              onChange={applyClarityBalance}
            />
            <div className="grid grid-cols-6 gap-1">
              {CLARITY_BALANCE_PRESETS.map(p => (
                <button
                  key={p.step}
                  type="button"
                  data-testid={`easy-clarity-step-${p.step}`}
                  onClick={() => applyClarityBalance(p.step)}
                  title={text.clarityLevels[p.step]}
                  className={`rounded-md py-1 text-[10px] font-black transition-colors ${clarityBalanceStep === p.step ? 'bg-indigo-600 text-white shadow-sm' : 'border border-slate-200 bg-white text-slate-600 hover:border-indigo-300'}`}
                >
                  {p.step}
                </button>
              ))}
            </div>
            <p className="text-[10px] font-bold leading-snug text-slate-500">{text.clarityBalanceHint}</p>
          </div>
          <div className="space-y-1 rounded-xl border border-slate-200 bg-white p-3">
            <Slider testId="easy-level" label={text.level} value={settings.level} min={0} max={5} step={1} display={`${settings.level} / 5`} onChange={v => setSettings({ level: v, rawVowelDirect: v > 0 ? undefined : settings.rawVowelDirect })} />
            <p className="text-[10px] font-bold leading-snug text-slate-400">{text.levelHint}</p>
            <div className="pt-2">
              <Slider testId="easy-material" label={text.material} value={settings.material ?? 5 - settings.level} min={0} max={5} step={1} display={`${settings.material ?? 5 - settings.level} / 5${settings.material === undefined ? ` · ${text.materialLinked}` : ''}`} onChange={v => setSettings({ material: v, rawVowelDirect: v < 5 ? undefined : settings.rawVowelDirect })} />
            </div>
            <p className="text-[10px] font-bold leading-snug text-slate-400">{text.materialHint}</p>
            <div className="pt-2">
              <Slider testId="easy-gender" label={text.gender} value={settings.formantScale ?? 1} min={0.75} max={1.35} step={0.01} display={`x${(settings.formantScale ?? 1).toFixed(2)}`} onChange={v => setSettings({ formantScale: Math.abs(v - 1) < 0.005 ? undefined : v })} />
            </div>
            <p className="text-[10px] font-bold leading-snug text-slate-400">{text.genderHint}</p>
            {settings.material !== undefined && (
              <button data-testid="easy-material-link" onClick={() => setSettings({ material: undefined })} className="flex items-center gap-1 text-[10px] font-black text-indigo-600"><RotateCcw size={11} /> {text.materialUnlink}</button>
            )}
          </div>

          {onOpenInTract && (
          <div className="space-y-1.5 rounded-xl border border-slate-200 bg-white p-3">
              <span className="text-[11px] font-black text-slate-500">{text.vowelShapes}</span>
              <div className={`grid gap-1.5 ${bankLanguage === 'ko' ? 'grid-cols-7' : bankLanguage === 'en' ? 'grid-cols-4' : 'grid-cols-5'}`}>
                {langAdapter.vowels.map(v => {
                  const edited = !!(
                    bankLanguage === 'ko'
                      ? settings.koreanVowelTracts?.[v.key as 'a']
                      : bankLanguage === 'en'
                        ? settings.englishVowelTracts?.[v.key as EnglishVowel]
                        : settings.vowelTracts?.[v.key as 'a']
                  );
                  return (
                    <button
                      key={v.key}
                      data-testid={`easy-vowel-shape-${v.key}`}
                      title={v.label}
                      disabled={!prepared}
                      onClick={() => openVowelInTract(v.key)}
                      className={`rounded-lg border py-1.5 text-xs font-black disabled:opacity-40 ${edited ? 'border-orange-300 bg-orange-50 text-orange-700' : 'border-slate-300 bg-white text-slate-700'}`}
                    >
                      {v.shortLabel}{edited && <span className="block text-[9px]">{text.vowelShapeEdited}</span>}
                    </button>
                  );
                })}
              </div>
              <p className="text-[10px] font-bold leading-snug text-slate-400">{text.vowelShapesHint}</p>
              {(() => {
                const activeShapes = bankLanguage === 'ko'
                  ? settings.koreanVowelTracts
                  : bankLanguage === 'en'
                    ? settings.englishVowelTracts
                    : settings.vowelTracts;
                return activeShapes && Object.keys(activeShapes).length > 0 ? (
                  <button
                    data-testid="easy-vowel-shapes-reset"
                    onClick={() => setSettings(
                      bankLanguage === 'ko'
                        ? { koreanVowelTracts: undefined }
                        : bankLanguage === 'en'
                          ? { englishVowelTracts: undefined }
                          : { vowelTracts: undefined },
                    )}
                    className="flex items-center gap-1 text-[10px] font-black text-indigo-600"
                  >
                    <RotateCcw size={11} /> {text.resetCell}
                  </button>
                ) : null;
              })()}
            </div>
          )}
          {isMobile && (
            <button
              type="button"
              data-testid="easy-mobile-acc-tune"
              aria-expanded={mobileAcc.tune}
              onClick={() => toggleMobileAcc('tune')}
              className="flex w-full items-center justify-between rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-black text-slate-700"
            >
              <span className="flex items-center gap-1.5">
                <ChevronDown size={14} className={`transition-transform ${mobileAcc.tune ? '' : '-rotate-90'}`} />
                {mobileTabLabels.accTune}
              </span>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                {recipePresets.length > 0 ? `${recipePresets.length}` : text.consonantModeLabel}
              </span>
            </button>
          )}
          <div className={`flex-col gap-4 ${isMobile && !mobileAcc.tune ? 'hidden' : 'flex'}`}>
          <div className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-black text-slate-500">{text.consonantModeLabel}</span>
                {activeConsonantSourceCount > 0 && (
                  <span className="rounded-full bg-indigo-100 px-1.5 py-0.5 text-[10px] font-black text-indigo-700">
                    {activeConsonantSourceCount}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 rounded-lg border border-slate-200 bg-slate-100 p-0.5">
                {(['texture', 'clip'] as const).map(m => {
                  const active = (settings.consonantSourceMode ?? 'texture') === m;
                  return (
                    <button
                      key={m}
                      type="button"
                      data-testid={`easy-main-consonant-mode-${m}`}
                      aria-pressed={active}
                      onClick={() => setSettings({ consonantSourceMode: m === 'texture' ? undefined : 'clip' })}
                      className={`rounded-md py-1.5 text-[11px] font-black transition-colors ${active ? 'bg-white text-sky-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
                    >
                      {m === 'texture' ? text.consonantModeTexture : text.consonantModeClip}
                    </button>
                  );
                })}
              </div>
              <p className="text-[10px] font-bold leading-snug text-slate-400">{text.consonantModeHint}</p>
            </div>
            <div className="border-t border-slate-100 pt-2 space-y-2">
              <Slider testId="easy-consonant-length" label={text.bankConsonantLength} value={settings.consonantLength ?? 1} min={0.5} max={2} step={0.1} display={`x${(settings.consonantLength ?? 1).toFixed(1)}`} onChange={v => setSettings({ consonantLength: v })} />
              <Slider testId="easy-consonant-gain" label={text.bankConsonantGain} value={settings.consonantGainDb ?? 0} min={-12} max={12} step={1} display={`${(settings.consonantGainDb ?? 0) > 0 ? '+' : ''}${settings.consonantGainDb ?? 0} dB`} onChange={v => { manualEditsRef.current.bankConsonantGainManual = true; setSettings({ consonantGainDb: v }); }} />
              <p data-testid="easy-consonant-hint" className="text-[10px] font-bold leading-snug text-slate-400">{text.consonantHint(prepared ? consonantLoudnessMatchDb(prepared, settings, settings.level) : null)}</p>
            </div>
          </div>
          <div data-testid="easy-recipe-presets" className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[11px] font-black text-slate-500">
                <Bookmark size={12} /> {text.recipePresetsTitle}
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleExportPresetsJson}
                  disabled={recipePresets.length === 0}
                  className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-bold text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                >
                  {text.exportPresets}
                </button>
                <button
                  type="button"
                  onClick={() => presetFileInputRef.current?.click()}
                  className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-bold text-slate-600 hover:bg-slate-100"
                >
                  {text.importPresets}
                </button>
                <input ref={presetFileInputRef} type="file" accept=".json,application/json" className="hidden" onChange={e => void handleImportPresetsJson(e)} />
              </div>
            </div>
            <div className="flex gap-1.5">
              <input
                data-testid="easy-preset-name"
                type="text"
                value={newPresetName}
                onChange={e => setNewPresetName(e.target.value)}
                placeholder={text.presetNamePlaceholder}
                className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-bold text-slate-700 outline-none focus:border-sky-400 focus:bg-white"
              />
              <button
                type="button"
                data-testid="easy-preset-save"
                onClick={handleSavePreset}
                className="shrink-0 rounded-lg bg-slate-800 px-2.5 py-1 text-[10px] font-black text-white hover:bg-slate-900"
              >
                {text.savePreset}
              </button>
            </div>
            {recipePresets.length === 0 ? (
              <p className="text-[10px] font-bold text-slate-400">{text.noPresets}</p>
            ) : (
              <div className="flex items-center gap-1.5">
                <select
                  data-testid="easy-preset-select"
                  value={selectedPresetId}
                  onChange={e => setSelectedPresetId(e.target.value)}
                  className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-bold text-slate-700 outline-none focus:border-sky-400"
                >
                  <option value="">{text.applyPreset}...</option>
                  {recipePresets.map(p => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
                <button
                  type="button"
                  data-testid="easy-preset-apply"
                  disabled={!selectedPresetId}
                  onClick={() => handleApplyPreset(selectedPresetId)}
                  className="shrink-0 rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-[10px] font-black text-sky-700 hover:bg-sky-100 disabled:opacity-40"
                >
                  {text.applyPreset}
                </button>
                <button
                  type="button"
                  data-testid="easy-preset-delete"
                  disabled={!selectedPresetId}
                  onClick={() => handleDeletePreset(selectedPresetId)}
                  aria-label={text.deletePreset}
                  className="shrink-0 rounded-lg border border-slate-200 bg-white p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            )}
          </div>
          </div>
          </div>
        </div>
      </div>
      {importModalOpen && onRegisterAudioBuffers && (
        <VoicebankImportModal
          audioContext={audioContext}
          recipe={recipe}
          onRegisterAudioBuffers={onRegisterAudioBuffers}
          onApply={next => {
            resetManualEdits();
            onRecipeChange(next);
            if (Object.keys(next.vowelSources ?? {}).length > 0) setVowelSourcesOpen(true);
            if (Object.keys(next.consonantSources ?? {}).length > 0) setConsonantSourcesOpen(true);
          }}
          onClose={() => setImportModalOpen(false)}
        />
      )}
      {otoSplitOpen && onRegisterAudioBuffers && (
        <OtoSplitModal
          audioContext={audioContext}
          languageId={bankLanguage}
          onRegisterAudioBuffers={onRegisterAudioBuffers}
          onApplySplits={res => {
            const nextVowels = { ...(recipe.vowelSources ?? {}), ...res.vowelSources };
            const nextConsonants = { ...(recipe.consonantSources ?? {}), ...res.consonantSources };
            const nextDefault = recipe.vowelSourceId ?? res.defaultVowelId ?? Object.values(res.vowelSources)[0] ?? null;
            onRecipeChange({
              ...recipe,
              vowelSourceId: nextDefault,
              vowelSources: nextVowels,
              consonantSources: nextConsonants,
            });
            if (Object.keys(res.vowelSources).length > 0) setVowelSourcesOpen(true);
            if (Object.keys(res.consonantSources).length > 0) setConsonantSourcesOpen(true);
            setOtoSplitOpen(false);
          }}
          onClose={() => setOtoSplitOpen(false)}
        />
      )}
      {rangePicker && onRegisterAudioBuffers && (
        <SourceRangePickerModal
          audioContext={audioContext}
          monitorGainValue={monitorGainValue}
          title={rangePicker.title}
          fileName={rangePicker.file.name}
          buffer={rangePicker.file.buffer}
          kind={rangePicker.target === 'consonant' ? 'consonant' : 'vowel'}
          onApply={trimmed => {
            const [newId] = onRegisterAudioBuffers([trimmed]);
            if (newId) {
              if (rangePicker.target === 'defaultVowel') {
                onRecipeChange({ ...recipe, vowelSourceId: newId });
              } else if (rangePicker.target === 'vowel' && rangePicker.key) {
                setVowelSource(rangePicker.key, newId);
              } else if (rangePicker.target === 'consonant' && rangePicker.key) {
                setConsonantSource(rangePicker.key, newId);
              }
            }
            setRangePicker(null);
          }}
          onClose={() => setRangePicker(null)}
        />
      )}
      {qualityHelpOpen && (
        <EasyQualityHelpModal onClose={() => setQualityHelpOpen(false)} />
      )}
      <ExportPreviewModal
        isOpen={exportPreviewOpen}
        onClose={() => setExportPreviewOpen(false)}
        audioContext={audioContext}
        entries={exportPreviewEntries}
        loading={exportPreviewLoading}
        error={exportPreviewError}
        onFetchFile={fetchExportPreviewFile}
        onDownloadZip={() => void handleExport()}
        encoding={bankLanguage === 'ja' ? 'shift_jis' : 'utf-8'}
        otoOverrides={otoOverrides}
        onOpenOtoTab={onOpenOtoEditor}
      />
      {isMobile && (
        <div
          data-testid="easy-mobile-action-bar"
          className="fixed bottom-0 left-0 right-0 z-30 flex items-center gap-2 border-t border-slate-200 bg-white/95 px-3 py-2.5 shadow-[0_-4px_16px_rgba(15,23,42,0.08)] backdrop-blur-sm"
          style={{ paddingBottom: 'max(0.625rem, env(safe-area-inset-bottom))' }}
        >
          <button
            type="button"
            data-testid="easy-export-preview"
            onClick={() => void openExportPreview()}
            disabled={!prepared || exporting}
            className="flex shrink-0 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-black text-slate-700 shadow-sm hover:bg-slate-50 disabled:opacity-40"
          >
            <Eye size={15} />
            {text.exportPreview}
          </button>
          <button
            data-testid="easy-export"
            onClick={handleExport}
            disabled={!prepared || exporting}
            className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-slate-800 px-4 py-2.5 text-xs font-black text-white shadow-md hover:bg-slate-900 disabled:bg-slate-300"
          >
            {exporting ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />} {exporting ? (exportProgress ? `${text.exporting} ${(multiPitchEnabled || timbreExportPresets.length > 0) ? text.timbreExportLayer(exportProgress[0], exportProgress[1]) : `${exportProgress[0]}/${exportProgress[1]}`}` : text.exporting) : text.export}
          </button>
        </div>
      )}
    </div>
  );
};

export default EasyModeScreen;
