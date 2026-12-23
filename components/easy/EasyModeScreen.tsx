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
import { matchFilenameToConsonantKey, matchFilenameToVowelKey } from '../../packages/engine-renderer/src/voicebank/otoParser';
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
import VoicebankImportModal, { type RegisteredAudioInput } from './VoicebankImportModal';
import EasyQualityHelpModal from './EasyQualityHelpModal';
import SourceRangePickerModal from './SourceRangePickerModal';
import OtoSplitModal from './OtoSplitModal';
import ExportPreviewModal, { type ExportPreviewEntry } from './ExportPreviewModal';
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
  /** Exports the cell (at bank loudness) to the rack and opens it in the studio. */
  onOpenInStudio: (cell: { alias: string; samples: Float32Array; gain: number; phonemes: BakeRequest['phonemes']; original: Float32Array }) => void;
}

const TEXT = {
  ko: {
    title: '간편 모드',
    subtitle: '소리를 넣고, 기본·모음별 소스와 강도를 고른 뒤 일본어(단독음·CVVC·연속음)·한국어(단독음·CVVC)·영어(ARPAsing) 음원 ZIP을 받습니다.',
    vowelSource: '기본 모음 소스 (필수)',
    perVowelSources: '모음별 개별 소스 (선택)',
    perVowelSourcesHint: '개별 WAV를 지정한 모음은 해당 소스를 독립 분석·피치 보정해 사용합니다. 비워 둔 모음은 기본 모음 소스를 사용합니다.',
    useDefaultVowel: '기본 모음 소스 사용',
    resetVowelSources: '모두 기본으로',
    consonantSource: '기본 자음 소스 (선택)',
    perConsonantSources: '자음별 개별 소스 (선택)',
    perConsonantSourcesHint: '특정 자음에 개별 WAV를 지정하면 해당 자음의 노이즈·질감에 우선 사용합니다. 비워 두면 기본 자음 소스 또는 프리셋을 사용합니다.',
    useDefaultConsonant: '기본 자음 소스 / 프리셋',
    resetConsonantSources: '자음 소스 초기화',
    vowelPitchLabel: '음고',
    bulkVowelPitch: '원본 음고 일괄 설정',
    bulkVowelPitchPlaceholder: '모든 개별 모음 음고 변경...',
    bulkVowelPitchAuto: '자동 (일괄 초기화)',
    otoSplitButton: 'OTO로 자·모음 자동 분할',
    trimRange: '구간 수동 선택',
    quickPlay: '미리듣기',
    importBank: '기존 UTAU 음원 불러와 확장',
    bulkMapVowels: '모음 WAV 일괄 매핑',
    bulkMapConsonants: '자음 WAV 일괄 매핑',
    bulkMapResult: (matched: number, total: number) => `${total}개 중 ${matched}개 자동 매핑됨`,
    consonantModeLabel: '자음 적용 방식',
    consonantModeTexture: '질감 재사용',
    consonantModeClip: '원본 클립 접합',
    consonantModeHint: '개별 자음 WAV(또는 불러온 음원 자음)가 있을 때, 질감만 재사용해 새로 합성할지 원본 자음 클립을 그대로 접합할지 언제든 바꿀 수 있습니다.',
    testPhraseButton: '테스트 노래 미리부르기',
    testPhraseStop: '테스트 노래 정지',
    testPhraseRendering: '노래 합성 중...',
    clarityBalance: '개성 ↔ 발음 명료도 밸런스',
    clarityBalanceHint: '모음 강도·소재 강도·자음 길이·자음 세기를 한 번에 조절합니다. 0은 인공 성대 펄스·Klatt 없이 원본 음원 그대로 직통 출력, 1~5는 개성에서 명료도 순으로 조절합니다.',
    clarityLevels: ['원본 직통 (Klatt 0)', '개성 최우선', '개성 위주', '균형', '발음 위주', '명료도 최우선'] as readonly string[],
    clarityCustom: '사용자 지정',
    qualityGuideButton: '품질 확인 가이드',
    clearAllBaked: (n: number) => `구운 칸 ${n}개 모두 해제`,
    errorAnalyze: '소스 분석 중 오류가 발생했습니다',
    errorBuild: '음원 점검 중 오류가 발생했습니다',
    errorPreview: '미리듣기 합성 중 오류가 발생했습니다',
    errorExport: 'ZIP 내보내기 중 오류가 발생했습니다',
    dismissError: '닫기',
    none: '없음 (자음 프리셋 사용)',
    pick: '보관함에서 선택',
    drop: '소리 파일을 끌어다 놓거나 눌러서 추가',
    level: '모음 강도',
    levelHint: '모음 포먼트를 얼마나 입힐지. 0은 소재 그대로(피치만 맞추고, 자음이 들리도록 자음 바로 뒤에만 짧게 포먼트를 입힘), 5는 모음 포먼트를 최대로 입힙니다.',
    material: '소재 강도',
    materialHint: '포먼트를 입히는 바탕에 소재를 얼마나 남길지. 5는 소재 위주, 0은 소재 45%에 성대 음을 섞습니다. 모음 강도를 올리면 모음이 들리도록 5에서도 성대 음의 배음을 조금 깔아 줍니다(모음 강도 5에서 0일 때의 30%). 높을수록 파열음(か·た·ぱ)에도 소재의 어택이 섞입니다. 모음 강도가 0이면 모음에는 차이가 거의 없습니다.',
    materialLinked: '자동',
    gender: '젠더 (포먼트)',
    genderHint: '모든 모음과 자음 이음새의 포먼트를 함께 옮깁니다. 낮추면 굵고 어두운(남성적인) 목소리, 올리면 가늘고 밝은(여성적인) 목소리가 됩니다.',
    materialUnlink: '모음 강도에 연동',
    vowelShapes: '모음 모양 (음원 전체)',
    vowelShapesHint: '성도 탭에서 혀·입술로 모음 모양을 바꿉니다. 이 모음을 부르는 모든 칸과 CVVC·연속음 줄에 쓰입니다. 칸에서 따로 편집한 모음은 그 칸의 것이 쓰입니다.',
    vowelShapeEdited: '편집됨',
    format: '형식',
    bankLanguage: '언어',
    bankLanguages: { ja: '일본어', ko: '한국어', en: '영어' } as Record<EasyBankLanguage, string>,
    koFormatHint: 'OpenUtau 한국어 CV 포네마이저용 단독음: 초성 19 × 모음 17 = 323개와 받침 49개. oto.ini는 UTF-8입니다.',
    koCvvcHint: 'OpenUtau의 KO CVVC 포네마이저용입니다. CV·VC·모음 연결·받침·어말 별칭을 만들며 oto.ini는 UTF-8입니다.',
    koVcvHint: (lines: number, aliases: number) => `OpenUtau의 KO VCV 포네마이저용 연속음입니다. 모음·공명음 뒤 평음 유성음화(ㄱ/ㄷ/ㅂ/ㅈ)와 ㄹ 뒤 설측음화를 적용해 녹음 줄 ${lines}개·별칭 ${aliases}개를 생성하며 oto.ini는 UTF-8입니다.`,
    koCpvHint: '자음과 모음을 따로 분리해 생성하는 형식입니다. oto.ini는 UTF-8입니다.',
    arpasingHint: (lines: number, aliases: number, cc: number) => `OpenUtau의 영어 ARPAsing 포네마이저용입니다. 16개 영어 모음·26개 자음과 필수 CC 자음군 ${cc}종을 포함해 녹음 줄 ${lines}개, 별칭 ${aliases}개를 생성하며 oto.ini는 UTF-8입니다.`,
    enCpvHint: '자음과 모음을 따로 분리해 생성하는 형식입니다. oto.ini는 UTF-8입니다.',
    includeCc: '받침→초성 CC 연결음 포함',
    includeCcHint: '끄면 CC 연결 샘플을 생략합니다. OpenUtau가 CV와 받침으로 이어 부릅니다.',
    includeExtras: '숨소리·어미숨·보컬 프라이 포함',
    includeExtrasHint: 'br1·br2(숨소리), vf·vf V(보컬 프라이), 어미숨(V R)을 함께 생성합니다.',
    extrasSectionLabel: '숨소리 · 보컬 프라이 · 어미숨',
    extrasBreathRow: '숨/프라이',
    extrasVfRow: '프라이+모음',
    extrasEndingRow: '어미숨',
    extraLabels: { br1: 'br1 (짧은 숨)', br2: 'br2 (긴 숨)', vf: 'vf (보컬 프라이)' } as Record<string, string>,
    exportPreview: '미리보기',
    phrasePresets: { twinkle: '반짝반짝 작은 별', consonants: '자음·발음 체크', vowels: '모음 체크', custom: '직접 입력' } as Record<TestPhrasePresetId, string>,
    customLyricsPlaceholder: '예: 가나다라 / あいうえお·sakura / cat stop sing',
    cpvPreviewLabel: 'C+V 끊어듣기',
    recipePresetsTitle: '레시피 프리셋',
    savePreset: '현재 설정 저장',
    presetNamePlaceholder: '프리셋 이름...',
    deletePreset: '삭제',
    exportPresets: '내보내기',
    importPresets: '가져오기',
    noPresets: '저장된 프리셋 없음',
    applyPreset: '적용',
    batchim: '받침',
    englishVowelsLabel: '영어 모음 (16)',
    englishConsonantsLabel: '자음 + 모음 미리듣기',
    formats: { tandoku: '단독음', cvvc: 'CVVC', vcv: '연속음', 'ko-cvvc': 'CVVC', 'ko-vcv': '연속음', 'ko-cpv': 'C+V', arpasing: 'ARPAsing', 'en-cpv': 'C+V' } as Record<EasyBankFormat, string>,
    vowelMode: '모음 늘리는 방식',
    vowelModes: { loop: '반복 (루프)', stretch: '통째로 늘리기' } as Record<VowelMode, string>,
    vowelModeHint: (mode: VowelMode, loopMs: number | null, tailMs: number | null) => mode === 'loop'
      ? `소리의 안정된 구간${loopMs !== null ? `(${loopMs} ms)` : ''}을 반복해 모음을 늘립니다. 구간이 짧으면 반복이 빠르게 들립니다.`
      : `어택 뒤 소리 전체${tailMs !== null ? `(${tailMs} ms)` : ''}를 음높이는 그대로 모음 길이만큼 늘립니다. 짧은 효과음에 어울립니다.`,
    shortLoop: '반복 구간이 짧아 반복이 빠르게 들릴 수 있습니다. "통째로 늘리기"를 써 보세요.',
    formatHint: (format: EasyBankFormat, lines: number, aliases: number) => format === 'cvvc'
      ? `단독음 ${JAPANESE_TANDOKU.length}개에 VC·VV·끝음 ${aliases}개(녹음 줄 ${lines}개)를 더합니다. OpenUtau의 일본어 CVVC 포네마이저로 부릅니다.`
      : format === 'vcv'
        ? `녹음 줄 ${lines}개를 한 음높이로 이어 부른 뒤 잘라 별칭 ${aliases}개(「a か」 등)를 만듭니다. OpenUtau의 일본어 VCV 포네마이저로 부릅니다.`
        : '한 음에 파일 하나. UTAU와 OpenUtau 어디서나 바로 씁니다.',
    lines: '녹음 줄',
    linesHint: '줄을 누르면 들을 수 있습니다. 소리가 마음에 들지 않는 줄만 다시 뽑을 수 있습니다.',
    problemOnly: '문제 있는 줄만',
    rerollLine: '이 줄 다시 뽑기',
    noProblemLines: '문제 있는 줄이 없습니다.',
    building: (done: number, total: number) => `줄 ${done}/${total} 만드는 중`,
    pitch: '목표 음고',
    name: '음원 이름',
    sourcePitch: '원본 음고',
    sourcePitchAuto: (hz: number | null) => hz ? `자동 (감지: ${hz.toFixed(0)} Hz)` : '자동 (감지 못함)',
    sourcePitchHint: '음고를 찾지 못했거나 잘못 찾았을 때, 소리의 음을 직접 고르면 그 음에서 목표 음고로 옮깁니다.',
    flattenPitch: '음 흔들림 펴기',
    flattenInfo: (before: number | null, after: number | null, applied: boolean, manual: boolean) => manual
      ? '원본 음고를 직접 골랐을 때는 흔들림을 펴지 않습니다.'
      : before === null ? '음높이를 따라갈 수 없는 소리라 펴지 않습니다.'
        : applied ? `소리 자체의 음 흔들림 ${before.toFixed(0)} → ${(after ?? before).toFixed(0)} cents`
          : `음 흔들림이 작아(${before.toFixed(0)} cents) 그대로 둡니다.`,
    bankConsonantLength: '자음 길이 (전체)',
    bankConsonantGain: '자음 세기 (전체)',
    consonantHint: (match: number | null) => `자음 소리 크기는 소재가 실제로 들리는 크기에 자동으로 맞춥니다${match !== null ? ` (지금 ${match >= 0 ? '+' : ''}${match.toFixed(1)} dB)` : ''}. 강도가 낮을수록 자음을 조금 더 길게(0에서 1.4배) 만듭니다. 두 슬라이더는 그 위에 더합니다.`,
    reroll: '전체 다시 뽑기',
    export: 'ZIP 내보내기',
    exporting: '만드는 중...',
    analyzing: '소스 분석 중...',
    noSource: '모음 소스를 고르면 50음표가 채워집니다.',
    check: '음원 점검',
    checking: '점검 중...',
    checkOk: '문제 없음',
    errors: (n: number) => `오류 ${n}`,
    warnings: (n: number) => `경고 ${n}`,
    autoFixedNotice: (s: AutoFixSummary) => {
      const parts: string[] = [];
      if (s.levelRatioFixed > 0) parts.push(`자음 레벨 ${s.levelRatioFixed}칸`);
      if (s.shortVowelFixed > 0) parts.push(`짧은 모음 ${s.shortVowelFixed}칸`);
      if (s.stretchEnabled) parts.push('통째로 늘리기 전환');
      if (s.seamFixed > 0) parts.push(`이음새 ${s.seamFixed}줄`);
      return `자동 보정됨: ${parts.join(' · ')}`;
    },
    exportWithErrors: (n: number) => `음원 점검 오류가 ${n}개 있습니다. 그래도 내보낼까요?`,
    rowPlay: '행 듣기',
    cell: '선택한 칸',
    cellHint: '칸을 누르면 바로 듣습니다. (Ctrl/Shift+클릭 또는 다중 선택으로 여러 칸 일괄 편집)',
    multiSelectMode: '다중 선택',
    selectAllCells: '전체 선택',
    clearSelection: '선택 해제',
    selectRow: '이 행 전체 선택/해제',
    bulkCellsTitle: (n: number) => `선택한 칸 (${n}개 일괄 편집)`,
    bulkMixed: '혼합',
    bulkSkippedBaked: (n: number) => `구운 칸 ${n}개는 일괄 슬라이더에서 제외됩니다.`,
    bulkReroll: '선택 칸 다시 뽑기',
    bulkReset: '선택 칸 초기화',
    quickListen: '바로 듣기',
    consonantLength: '자음 길이',
    consonantStrength: '자음 세기',
    vowelLevel: '모음 강도',
    followBank: '전체 설정 따름',
    transition: '전이 속도',
    vowelLength: '모음 길이',
    rerollCell: '이 칸 다시 뽑기',
    openAdvanced: '고급에서 열기',
    openTract: '성도 탭에서 모음 편집',
    editedInTract: '성도 탭에서 편집한 모음을 쓰는 중',
    openStudio: '스튜디오에서 편집 (굽기)',
    bakedNote: '구운 칸입니다. 스튜디오에서 편집한 파형을 그대로 쓰고, 다시 뽑기나 자연스러움 강도 변경에서 빠집니다.',
    bakedMissing: '구운 파일이 보관함에 없어 다시 렌더한 소리를 쓰고 있습니다.',
    unbake: '굽기 해제',
    editedInAdvanced: '고급에서 편집한 자음을 쓰는 중',
    resetCell: '기본값으로',
    versionNotice: '이 레시피는 이전 렌더러 버전으로 만들어져 소리가 달라질 수 있습니다.',
    versionOk: '확인',
    sourceNotice: {
      'source-not-sustained': '모음 소스에 지속되는 구간이 짧아 아주 짧은 구간을 반복해 모음을 만듭니다.',
      'source-unpitched': '모음 소스에서 음높이를 찾지 못해 목표 음고로 옮기지 않았습니다. "원본 음고"에서 소리의 음을 직접 고를 수 있습니다.',
    } as Record<string, string>,
    codes: {
      clipped: '클리핑', silent: '무음', missing: '누락', 'oto-invalid': 'oto 값 오류', 'level-ratio': '자음/모음 레벨비', 'short-vowel': '짧은 모음', seam: '이음새',
      'source-not-sustained': '지속 구간 부족', 'source-unpitched': '음높이 없음',
    } as Record<string, string>,
    gridSearchPlaceholder: '음절 검색 (예: か, 가, ka)...',
    gridFilterAll: '전체',
    gridFilterIssues: '문제',
    gridFilterEdited: '편집됨',
    gridNoMatch: '조건에 맞는 칸이 없습니다.',
    gridKeyboardHint: '방향키 이동 · Space 재생/정지 · Esc 해제',
    showAllIssues: (n: number) => `이슈 ${n}개 모두 보기`,
    showFewerIssues: '간략히 보기',
    advisorTitle: '소재 추천',
    advisorScanning: '보관함 분석 중...',
    advisorKinds: {
      'voice-rich': '음성·배음 풍부',
      'tonal-sparse': '단조·배음 적음',
      'percussive-short': '짧은 타격음',
      'noisy-unpitched': '노이즈·자음형',
      silent: '무음 주의',
    } as Record<SourceKind, string>,
    advisorReasons: {
      'steady-long': '안정 구간 충분',
      'steady-short': '안정 구간 짧음',
      pitched: '음고 감지',
      unpitched: '무음고',
      'pitch-far': '음고 차 큼',
      'harmonic-rich': '배음 풍부',
      'harmonic-sparse': '배음 적음',
      percussive: '어택 강함',
      'noisy-bright': '고역 노이즈',
      'lead-tail-silence': '앞뒤 무음 큼',
      clipped: '클리핑 주의',
      quiet: '음량 작음',
      silent: '무음',
      'distinct-from-vowel': '별도 파일',
    } as Record<SourceReasonCode, string>,
    advisorVowelSwap: '더 적합한 모음 후보',
    advisorConsonantPick: '추천 자음 소스',
    advisorApplySource: '적용',
    oneClickTitle: '원클릭 보정',
    oneClickApply: '원클릭 보정 적용',
    oneClickApplyCount: (n: number) => `원클릭 보정 (${n})`,
    oneClickOptPitch: (toLabel: string) => `목표 음고 조정 포함 (${toLabel})`,
    oneClickOptTrim: (label: string) => `무음 트림·정규화 새 파일 등록 (${label})`,
    oneClickApplied: (parts: string[]) => `보정 적용됨: ${parts.join(' · ')}`,
    oneClickUndo: '되돌리기',
    oneClickOptimal: '현재 소재에 맞는 설정입니다.',
    oneClickActionLabels: {
      clarity: (from: string, to: string) => `명료도 ${from}→${to}`,
      'vowel-mode': (from: string, to: string) => `모음 늘리기 ${from}→${to}`,
      'flatten-pitch': () => '음 흔들림 펴기 ON',
      'target-pitch': (from: string, to: string) => `목표 음고 ${from}→${to}`,
      'trim-normalize': (_from: string, to: string) => `트림/정규화 (${to})`,
    } as Record<string, (from: string, to: string) => string>,
    oneClickDefaultNote: '기본은 설정 슬라이더만 변경하며, 음고·트림은 선택 항목입니다.',
    multiPitchTitle: '다중 음계 (prefix.map)',
    multiPitchEnable: '다중 음계 내보내기 사용 (서브폴더)',
    multiPitchAuto2: '2음계 자동',
    multiPitchAuto3: '3음계 자동',
    multiPitchAdd: '음계 추가',
    multiPitchMaxHint: '최대 4음계까지 지원합니다.',
    multiPitchTabLabel: '음계 전환',
    multiPitchExporting: (done: number, total: number) => `음계 ${done}/${total}`,
    multiPitchEstimate: (files: number, mb: string) => `예상: 약 ${files.toLocaleString()}파일 · ${mb} MB (비압축)`,
    multiPitchHeavyWarn: '파일 수/용량이 커서 내보내기에 시간과 메모리가 많이 소요될 수 있습니다.',
    multiPitchPreviewNote: '미리보기는 현재 선택한 음계 탭 기준으로 생성됩니다.',
    quickPitchLabel: '미리듣기 음계',
    quickPitchMultiGroup: '등록된 다중 음계',
    quickPitchAllGroup: '전체 음계 (C3~C6)',
    multiPitchClear: '초기화',
    timbreSetTitle: '음색 변주 세트 (Voice Color)',
    timbreSetEnable: '음색 변주 함께 내보내기',
    timbreBaseLabel: '기본',
    timbreTabLabel: '음색 전환',
    timbreEditAdvanced: '고급 탭에서 음색 편집',
    timbreBuiltInNames: { power: '파워', soft: '소프트', falsetto: '팔세토(가성)' } as Record<string, string>,
    timbreExportLayer: (done: number, total: number) => `레이어 ${done}/${total}`,
  },
  en: {
    title: 'Easy Mode',
    subtitle: 'Drop in sounds, pick default or per-vowel sources and strengths, listen, and get a Japanese (CV/CVVC/VCV), Korean (CV/CVVC), or English (ARPAsing) voicebank ZIP.',
    vowelSource: 'Default vowel source (required)',
    perVowelSources: 'Per-vowel sources (optional)',
    perVowelSourcesHint: 'Assigned vowels use their own WAV (analyzed and pitch-matched independently). Unassigned vowels fall back to the default vowel source.',
    useDefaultVowel: 'Use default vowel source',
    resetVowelSources: 'Reset all to default',
    consonantSource: 'Default consonant source (optional)',
    perConsonantSources: 'Per-consonant sources (optional)',
    perConsonantSourcesHint: 'Assign a WAV to a specific consonant to drive its noise/texture. Unassigned consonants fall back to the default consonant source or preset.',
    useDefaultConsonant: 'Default source / preset',
    resetConsonantSources: 'Reset consonant sources',
    vowelPitchLabel: 'Pitch',
    bulkVowelPitch: 'Set pitch for all vowels',
    bulkVowelPitchPlaceholder: 'Apply pitch to all vowels...',
    bulkVowelPitchAuto: 'Auto (reset all)',
    otoSplitButton: 'Auto-split via oto.ini',
    trimRange: 'Pick range',
    quickPlay: 'Preview',
    importBank: 'Import & Expand Existing UTAU',
    bulkMapVowels: 'Auto-map vowel WAVs',
    bulkMapConsonants: 'Auto-map consonant WAVs',
    bulkMapResult: (matched: number, total: number) => `Auto-mapped ${matched} of ${total} files`,
    consonantModeLabel: 'Consonant mode',
    consonantModeTexture: 'Texture (Klatt)',
    consonantModeClip: 'Direct clip',
    consonantModeHint: 'When per-consonant WAVs (or imported bank consonants) are set, switch anytime between reshaping their texture or splicing the original consonant clips directly.',
    testPhraseButton: 'Sing test phrase',
    testPhraseStop: 'Stop test phrase',
    testPhraseRendering: 'Rendering song...',
    clarityBalance: 'Character <-> Clarity balance',
    clarityBalanceHint: 'Adjusts vowel strength, material strength, consonant length, and consonant gain together. 0 outputs raw original WAVs directly with zero Klatt/glottal synthesis; 1–5 balance character to clarity.',
    clarityLevels: ['Raw direct (No Klatt)', 'Raw character', 'Character focus', 'Balanced', 'Clarity focus', 'Max clarity'] as readonly string[],
    clarityCustom: 'Custom',
    qualityGuideButton: 'Quality guide',
    clearAllBaked: (n: number) => `Unbake all ${n} cells`,
    errorAnalyze: 'Source analysis failed',
    errorBuild: 'Voicebank check failed',
    errorPreview: 'Preview rendering failed',
    errorExport: 'ZIP export failed',
    dismissError: 'Dismiss',
    none: 'None (use consonant presets)',
    pick: 'Pick from the rack',
    drop: 'Drop a sound file here or click to add',
    level: 'Vowel strength',
    levelHint: 'How much vowel formant to apply. 0 keeps the material (pitch only, with a short formant transition right after each consonant so it is heard); 5 applies the vowel formants fully.',
    material: 'Material strength',
    materialHint: 'How much of the material the formants shape. 5 = mostly the material, 0 = 45% material mixed with a glottal voice. As the vowel strength rises, some glottal harmonics are laid under it even at 5 so the vowels are heard (30% of what 0 gives, at vowel strength 5). Higher also puts the material’s attack into the stops (か·た·ぱ). At vowel strength 0 the vowels barely change.',
    materialLinked: 'auto',
    gender: 'Gender (formants)',
    genderHint: 'Moves every formant (vowels and the consonant joins) together: lower for a deeper, darker (masculine) voice, higher for a thinner, brighter (feminine) one.',
    materialUnlink: 'Link to vowel strength',
    vowelShapes: 'Vowel shapes (whole bank)',
    vowelShapesHint: 'Reshape a vowel with the tongue and lips in the tract tab. Used by every cell and CVVC / VCV line that sings it; a cell with its own vowel edit keeps its own.',
    vowelShapeEdited: 'edited',
    format: 'Format',
    bankLanguage: 'Language',
    bankLanguages: { ja: 'Japanese', ko: 'Korean', en: 'English' } as Record<EasyBankLanguage, string>,
    koFormatHint: 'Standalone CV for OpenUtau\'s KO CV phonemizer: 19 onsets x 17 vowels = 323 cells and 49 batchim. oto.ini is UTF-8.',
    koCvvcHint: 'For OpenUtau\'s built-in KO CVVC phonemizer. Includes CV, VC, vowel joins, batchim, and endings. oto.ini is UTF-8.',
    koVcvHint: (lines: number, aliases: number) => `For OpenUtau's built-in KO VCV phonemizer. Applies intervocalic/post-sonorant lenis voicing (ㄱ/ㄷ/ㅂ/ㅈ) and post-ㄹ lateralization across ${lines} lines and ${aliases} aliases. oto.ini is UTF-8.`,
    koCpvHint: 'A format that generates consonants and vowels separately. oto.ini is UTF-8.',
    arpasingHint: (lines: number, aliases: number, cc: number) => `For OpenUtau's built-in English ARPAsing phonemizer. Generates ${lines} recording lines and ${aliases} diphone aliases across 16 vowels, 26 consonants, and ${cc} mandatory CC clusters. oto.ini is UTF-8.`,
    enCpvHint: 'A format that generates consonants and vowels separately. oto.ini is UTF-8.',
    includeCc: 'Include batchim-to-onset CC transitions',
    includeCcHint: 'When off, OpenUtau connects the CV and batchim samples without a CC transition sample.',
    includeExtras: 'Include breath, ending breath & vocal fry',
    includeExtrasHint: 'Adds br1/br2 breaths, vf & vf V vocal fry, and ending breaths (V R).',
    extrasSectionLabel: 'Breath · Vocal Fry · Ending Breath',
    extrasBreathRow: 'Breath',
    extrasVfRow: 'Fry+V',
    extrasEndingRow: 'Ending',
    extraLabels: { br1: 'br1 (short)', br2: 'br2 (long)', vf: 'vf (fry)' } as Record<string, string>,
    exportPreview: 'Preview files',
    phrasePresets: { twinkle: 'Twinkle Star', consonants: 'Consonant check', vowels: 'Vowel check', custom: 'Custom lyrics' } as Record<TestPhrasePresetId, string>,
    customLyricsPlaceholder: 'e.g. cat stop sing / 가나다라 / あいうえお·sakura',
    cpvPreviewLabel: 'C+V choppy preview',
    recipePresetsTitle: 'Recipe Presets',
    savePreset: 'Save current',
    presetNamePlaceholder: 'Preset name...',
    deletePreset: 'Delete',
    exportPresets: 'Export',
    importPresets: 'Import',
    noPresets: 'No saved presets',
    applyPreset: 'Apply',
    batchim: 'Batchim',
    englishVowelsLabel: 'English vowels (16)',
    englishConsonantsLabel: 'Consonant + vowel preview',
    formats: { tandoku: 'Standalone CV', cvvc: 'CVVC', vcv: 'VCV', 'ko-cvvc': 'CVVC', 'ko-vcv': 'VCV', 'ko-cpv': 'C+V', arpasing: 'ARPAsing', 'en-cpv': 'C+V' } as Record<EasyBankFormat, string>,
    vowelMode: 'Vowel length from',
    vowelModes: { loop: 'Loop', stretch: 'Stretch whole sound' } as Record<VowelMode, string>,
    vowelModeHint: (mode: VowelMode, loopMs: number | null, tailMs: number | null) => mode === 'loop'
      ? `Repeats the sound's steady stretch${loopMs !== null ? ` (${loopMs} ms)` : ''}. A short stretch repeats audibly fast.`
      : `Stretches everything after the attack${tailMs !== null ? ` (${tailMs} ms)` : ''} to the vowel's length, pitch kept. Suits short effects.`,
    shortLoop: 'The steady stretch is short, so the loop may repeat audibly fast. Try "Stretch whole sound".',
    formatHint: (format: EasyBankFormat, lines: number, aliases: number) => format === 'cvvc'
      ? `Adds ${aliases} VC / VV / ending aliases (${lines} recording lines) to the ${JAPANESE_TANDOKU.length} CVs, for OpenUtau's Japanese CVVC phonemizer.`
      : format === 'vcv'
        ? `Sings ${lines} recording lines at one pitch and cuts them into ${aliases} aliases ("a か" ...), for OpenUtau's Japanese VCV phonemizer.`
        : 'One file per mora; works as is in UTAU and OpenUtau.',
    lines: 'Recording lines',
    linesHint: 'Click a line to hear it. Re-roll only the lines you do not like.',
    problemOnly: 'Problem lines only',
    rerollLine: 'Re-roll this line',
    noProblemLines: 'No line has a problem.',
    building: (done: number, total: number) => `Building line ${done}/${total}`,
    pitch: 'Target pitch',
    name: 'Voicebank name',
    sourcePitch: 'Source pitch',
    sourcePitchAuto: (hz: number | null) => hz ? `Auto (detected: ${hz.toFixed(0)} Hz)` : 'Auto (not found)',
    sourcePitchHint: "When the source's pitch is not found or found wrong, pick its note and it is moved from there to the target pitch.",
    flattenPitch: 'Even out pitch wobble',
    flattenInfo: (before: number | null, after: number | null, applied: boolean, manual: boolean) => manual
      ? 'Not applied while the source pitch is set by hand.'
      : before === null ? 'The pitch of this sound cannot be followed, so it is left as is.'
        : applied ? `The sound's own pitch wobble ${before.toFixed(0)} -> ${(after ?? before).toFixed(0)} cents`
          : `Pitch is already steady (${before.toFixed(0)} cents), left as is.`,
    bankConsonantLength: 'Consonant length (all)',
    bankConsonantGain: 'Consonant strength (all)',
    consonantHint: (match: number | null) => `Consonant loudness follows how loud the material actually sounds${match !== null ? ` (now ${match >= 0 ? '+' : ''}${match.toFixed(1)} dB)` : ''}. Lower strengths lengthen consonants a little (x1.4 at 0). The sliders add on top.`,
    reroll: 'Re-roll all',
    export: 'Export ZIP',
    exporting: 'Building...',
    analyzing: 'Analyzing source...',
    noSource: 'Pick a vowel source to fill the grid.',
    check: 'Voicebank check',
    checking: 'Checking...',
    checkOk: 'No problems',
    errors: (n: number) => `${n} error${n === 1 ? '' : 's'}`,
    warnings: (n: number) => `${n} warning${n === 1 ? '' : 's'}`,
    autoFixedNotice: (s: AutoFixSummary) => {
      const parts: string[] = [];
      if (s.levelRatioFixed > 0) parts.push(`consonant level (${s.levelRatioFixed})`);
      if (s.shortVowelFixed > 0) parts.push(`short vowel (${s.shortVowelFixed})`);
      if (s.stretchEnabled) parts.push('stretch mode');
      if (s.seamFixed > 0) parts.push(`seam (${s.seamFixed})`);
      return `Auto-fixed: ${parts.join(' · ')}`;
    },
    exportWithErrors: (n: number) => `The voicebank check found ${n} error(s). Export anyway?`,
    rowPlay: 'Play row',
    cell: 'Selected cell',
    cellHint: 'Click a cell to hear it. (Ctrl/Shift+click or Multi-select to bulk-edit multiple cells)',
    multiSelectMode: 'Multi-select',
    selectAllCells: 'Select all',
    clearSelection: 'Clear',
    selectRow: 'Select / deselect row',
    bulkCellsTitle: (n: number) => `Selected cells (${n})`,
    bulkMixed: 'Mixed',
    bulkSkippedBaked: (n: number) => `${n} baked cell(s) are skipped by bulk sliders.`,
    bulkReroll: 'Re-roll selected',
    bulkReset: 'Reset selected',
    quickListen: 'Quick listen',
    consonantLength: 'Consonant length',
    consonantStrength: 'Consonant strength',
    vowelLevel: 'Vowel strength',
    followBank: 'Follows the bank setting',
    transition: 'Transition speed',
    vowelLength: 'Vowel length',
    rerollCell: 'Re-roll this cell',
    openAdvanced: 'Open in advanced',
    openTract: 'Edit the vowel in the tract tab',
    editedInTract: 'Uses a vowel edited in the tract tab',
    openStudio: 'Edit in studio (bake)',
    bakedNote: 'Baked: this cell uses the waveform edited in the studio and is skipped by re-rolls and naturalness changes.',
    bakedMissing: 'The baked file is no longer in the rack, so the rendered sound is used.',
    unbake: 'Unbake',
    editedInAdvanced: 'Uses a consonant edited in advanced mode',
    resetCell: 'Reset',
    versionNotice: 'This recipe was made with an earlier renderer; it may sound different now.',
    versionOk: 'OK',
    sourceNotice: {
      'source-not-sustained': 'The vowel source has little steady sound, so vowels loop a very short stretch.',
      'source-unpitched': 'No pitch was found in the vowel source, so it was not moved to the target pitch. You can pick its note under "Source pitch".',
    } as Record<string, string>,
    codes: {
      clipped: 'Clipping', silent: 'Silent', missing: 'Missing', 'oto-invalid': 'oto values', 'level-ratio': 'Consonant/vowel level', 'short-vowel': 'Short vowel', seam: 'Seam',
      'source-not-sustained': 'No steady part', 'source-unpitched': 'No pitch',
    } as Record<string, string>,
    gridSearchPlaceholder: 'Search cells (e.g. か, 가, ka)...',
    gridFilterAll: 'All',
    gridFilterIssues: 'Issues',
    gridFilterEdited: 'Edited',
    gridNoMatch: 'No cells match the current filter.',
    gridKeyboardHint: 'Arrows navigate · Space play/stop · Esc clear',
    showAllIssues: (n: number) => `Show all ${n} issues`,
    showFewerIssues: 'Show fewer',
    advisorTitle: 'Source advice',
    advisorScanning: 'Scanning rack...',
    advisorKinds: {
      'voice-rich': 'Rich voice',
      'tonal-sparse': 'Sparse tonal',
      'percussive-short': 'Short percussive',
      'noisy-unpitched': 'Noise / consonant',
      silent: 'Silent / weak',
    } as Record<SourceKind, string>,
    advisorReasons: {
      'steady-long': 'Steady sustain',
      'steady-short': 'Short sustain',
      pitched: 'Pitched',
      unpitched: 'Unpitched',
      'pitch-far': 'Large pitch shift',
      'harmonic-rich': 'Rich harmonics',
      'harmonic-sparse': 'Sparse harmonics',
      percussive: 'Strong attack',
      'noisy-bright': 'Bright noise',
      'lead-tail-silence': 'Long silence',
      clipped: 'Clipped',
      quiet: 'Low level',
      silent: 'Silent',
      'distinct-from-vowel': 'Separate file',
    } as Record<SourceReasonCode, string>,
    advisorVowelSwap: 'Better vowel candidate',
    advisorConsonantPick: 'Suggested consonant source',
    advisorApplySource: 'Use',
    oneClickTitle: 'One-click fix',
    oneClickApply: 'Apply one-click fix',
    oneClickApplyCount: (n: number) => `One-click fix (${n})`,
    oneClickOptPitch: (toLabel: string) => `Include target pitch (${toLabel})`,
    oneClickOptTrim: (label: string) => `Trim / normalize into new file (${label})`,
    oneClickApplied: (parts: string[]) => `Applied: ${parts.join(' · ')}`,
    oneClickUndo: 'Undo',
    oneClickOptimal: 'Settings already match this source.',
    oneClickActionLabels: {
      clarity: (from: string, to: string) => `Clarity ${from}→${to}`,
      'vowel-mode': (from: string, to: string) => `Vowel mode ${from}→${to}`,
      'flatten-pitch': () => 'Flatten pitch ON',
      'target-pitch': (from: string, to: string) => `Target pitch ${from}→${to}`,
      'trim-normalize': (_from: string, to: string) => `Trim/norm (${to})`,
    } as Record<string, (from: string, to: string) => string>,
    oneClickDefaultNote: 'Sliders apply by default; pitch and trim are opt-in.',
    multiPitchTitle: 'Multi-pitch (prefix.map)',
    multiPitchEnable: 'Export multi-pitch subfolders',
    multiPitchAuto2: 'Auto 2 pitches',
    multiPitchAuto3: 'Auto 3 pitches',
    multiPitchAdd: 'Add pitch',
    multiPitchMaxHint: 'Up to 4 pitches supported.',
    multiPitchTabLabel: 'Pitch layer',
    multiPitchExporting: (done: number, total: number) => `Pitch ${done}/${total}`,
    multiPitchEstimate: (files: number, mb: string) => `Est: ~${files.toLocaleString()} files · ${mb} MB raw`,
    multiPitchHeavyWarn: 'Large bank: export may take longer and use more memory.',
    multiPitchPreviewNote: 'Preview shows the currently selected pitch tab.',
    quickPitchLabel: 'Preview pitch',
    quickPitchMultiGroup: 'Multi-pitch layers',
    quickPitchAllGroup: 'All pitches (C3–C6)',
    multiPitchClear: 'Clear',
    timbreSetTitle: 'Timbre variations (Voice Color)',
    timbreSetEnable: 'Export voice color variations',
    timbreBaseLabel: 'Base',
    timbreTabLabel: 'Timbre',
    timbreEditAdvanced: 'Edit timbres in Advanced',
    timbreBuiltInNames: { power: 'Power', soft: 'Soft', falsetto: 'Falsetto' } as Record<string, string>,
    timbreExportLayer: (done: number, total: number) => `Layer ${done}/${total}`,
  },
  ja: {
    title: '簡単モード',
    subtitle: '音を入れて、基本・母音別ソースと強さを選び、日本語 (単独音・CVVC・連続音)・韓国語 (単独音・CVVC)・英語 (ARPAsing) の音源 ZIP を受け取ります。',
    vowelSource: '基本母音ソース (必須)',
    perVowelSources: '母音別ソース (任意)',
    perVowelSourcesHint: '個別に WAV を指定した母音はそのソースを独立解析・音高補正して使います。未指定の母音は基本母音ソースを使います。',
    useDefaultVowel: '基本母音ソースを使用',
    resetVowelSources: 'すべて基本に戻す',
    consonantSource: '基本子音ソース (任意)',
    perConsonantSources: '子音別ソース (任意)',
    perConsonantSourcesHint: '特定の子音に WAV を指定すると、その子音のノイズ・質感に優先使用します。未指定は基本子音ソースまたはプリセットを使います。',
    useDefaultConsonant: '基本子音ソース / プリセット',
    resetConsonantSources: '子音ソースをリセット',
    vowelPitchLabel: '音高',
    bulkVowelPitch: '母音音高を一括設定',
    bulkVowelPitchPlaceholder: '個別母音の音高を一括変更...',
    bulkVowelPitchAuto: '自動 (一括リセット)',
    otoSplitButton: 'oto.ini で自動分割',
    trimRange: '区間を手動選択',
    quickPlay: '試聴',
    importBank: '既存 UTAU 音源から拡張',
    bulkMapVowels: '母音 WAV 一括割当',
    bulkMapConsonants: '子音 WAV 一括割当',
    bulkMapResult: (matched: number, total: number) => `${total} 件中 ${matched} 件を自動割当`,
    consonantModeLabel: '子音の適用方式',
    consonantModeTexture: '質感再利用',
    consonantModeClip: '元クリップ接合',
    consonantModeHint: '子音別 WAV (または読み込んだ音源の子音) がある場合、質感を再利用して合成するか元クリップをそのまま接合するかをいつでも切り替えられます。',
    testPhraseButton: 'テスト歌唱を試聴',
    testPhraseStop: 'テスト歌唱を停止',
    testPhraseRendering: '歌唱を合成中...',
    clarityBalance: '個性 ↔ 発音明瞭度バランス',
    clarityBalanceHint: '母音の強さ・素材の強さ・子音の長さ・子音の強さをまとめて調整します。0 は人工声帯パルス・Klatt なしで原音をそのまま直通出力、1〜5 は個性から明瞭さへ調整します。',
    clarityLevels: ['原音直通 (Klatt 0)', '個性最優先', '個性重視', 'バランス', '発音重視', '明瞭度最優先'] as readonly string[],
    clarityCustom: 'カスタム',
    qualityGuideButton: '品質ガイド',
    clearAllBaked: (n: number) => `焼き込み ${n} 件をすべて解除`,
    errorAnalyze: 'ソース解析中にエラーが発生しました',
    errorBuild: '音源チェック中にエラーが発生しました',
    errorPreview: '試聴の合成中にエラーが発生しました',
    errorExport: 'ZIP 書き出し中にエラーが発生しました',
    dismissError: '閉じる',
    none: 'なし (子音プリセットを使用)',
    pick: 'ラックから選択',
    drop: '音声ファイルをドロップ、またはクリックして追加',
    level: '母音の強さ',
    levelHint: '母音フォルマントをどれだけかけるか。0 は素材そのまま (ピッチのみ合わせ、子音が聞こえるよう子音の直後だけ短くフォルマントをかける)、5 は母音フォルマントを最大にかけます。',
    material: '素材の強さ',
    materialHint: 'フォルマントをかける土台に素材をどれだけ残すか。5 は素材中心、0 は素材 45% に声帯音を混ぜます。母音の強さを上げると、母音が聞こえるよう 5 でも声帯音の倍音を少し敷きます (母音の強さ 5 で 0 のときの 30%)。高いほど破裂音 (か·た·ぱ) にも素材のアタックが混ざります。母音の強さが 0 なら母音はほぼ変わりません。',
    materialLinked: '自動',
    gender: 'ジェンダー (フォルマント)',
    genderHint: 'すべての母音と子音のつなぎ目のフォルマントをまとめて動かします。下げると太く暗い (男性的な) 声、上げると細く明るい (女性的な) 声になります。',
    materialUnlink: '母音の強さに連動',
    vowelShapes: '母音の形 (音源全体)',
    vowelShapesHint: '声道タブで舌・唇を使って母音の形を変えます。この母音を歌うすべてのマスと CVVC・連続音の行に使われます。マスで個別に編集した母音はそのマスのものが使われます。',
    vowelShapeEdited: '編集済み',
    format: '形式',
    bankLanguage: '言語',
    bankLanguages: { ja: '日本語', ko: '韓国語', en: '英語' } as Record<EasyBankLanguage, string>,
    koFormatHint: 'OpenUtau の韓国語 KO CV フォネマイザー用の単独音: 初声 19 × 母音 17 = 323 個とパッチム 49 個。oto.ini は UTF-8 です。',
    koCvvcHint: 'OpenUtau 標準の KO CVVC フォネマイザー用です。CV・VC・母音接続・パッチム・語尾 alias を作成し、oto.ini は UTF-8 です。',
    koVcvHint: (lines: number, aliases: number) => `OpenUtau 標準の KO VCV フォネマイザー用の連続音です。母音・共鳴音後の平音有声化 (ㄱ/ㄷ/ㅂ/ㅈ) と ㄹ 後の側面音化を適用し、${lines} 行・${aliases} エイリアスを作成します。oto.ini は UTF-8 です。`,
    koCpvHint: '子音と母音を分けて別々に生成する形式です。oto.ini は UTF-8 です。',
    arpasingHint: (lines: number, aliases: number, cc: number) => `OpenUtau 標準の英語 ARPAsing フォネマイザー用です。16 母音・26 子音と必須 CC 子音群 ${cc} 種を含む ${lines} 行・${aliases} エイリアスを作成し、oto.ini は UTF-8 です。`,
    enCpvHint: '子音と母音を分けて別々に生成する形式です。oto.ini は UTF-8 です。',
    includeCc: 'パッチム→初声の CC 接続音を含める',
    includeCcHint: 'オフにすると CC 接続音を省略し、OpenUtau が CV とパッチムの音源を接続します。',
    includeExtras: '息・語尾ブレス・ボーカルフライを含める',
    includeExtrasHint: 'br1・br2 (息), vf・vf V (ボーカルフライ), 語尾ブレス (V R) を追加します。',
    extrasSectionLabel: '息 · ボーカルフライ · 語尾ブレス',
    extrasBreathRow: '息/フライ',
    extrasVfRow: 'フライ+母音',
    extrasEndingRow: '語尾ブレス',
    extraLabels: { br1: 'br1 (短)', br2: 'br2 (長)', vf: 'vf (フライ)' } as Record<string, string>,
    exportPreview: 'プレビュー',
    phrasePresets: { twinkle: 'きらきら星', consonants: '子音・発音チェック', vowels: '母音チェック', custom: '自由入力' } as Record<TestPhrasePresetId, string>,
    customLyricsPlaceholder: '例: あいうえお·sakura / 가나다라 / cat stop sing',
    cpvPreviewLabel: 'C+V ぶつ切り試聴',
    recipePresetsTitle: 'レシピプリセット',
    savePreset: '現在の設定を保存',
    presetNamePlaceholder: 'プリセット名...',
    deletePreset: '削除',
    exportPresets: '書き出し',
    importPresets: '読み込み',
    noPresets: '保存済みプリセットなし',
    applyPreset: '適用',
    batchim: 'パッチム',
    englishVowelsLabel: '英語母音 (16)',
    englishConsonantsLabel: '子音＋母音プレビュー',
    formats: { tandoku: '単独音', cvvc: 'CVVC', vcv: '連続音', 'ko-cvvc': 'CVVC', 'ko-vcv': '連続音', 'ko-cpv': 'C+V', arpasing: 'ARPAsing', 'en-cpv': 'C+V' } as Record<EasyBankFormat, string>,
    vowelMode: '母音の伸ばし方',
    vowelModes: { loop: 'ループ', stretch: '丸ごと伸ばす' } as Record<VowelMode, string>,
    vowelModeHint: (mode: VowelMode, loopMs: number | null, tailMs: number | null) => mode === 'loop'
      ? `音の安定した区間${loopMs !== null ? ` (${loopMs} ms)` : ''}を繰り返して母音を伸ばします。区間が短いと繰り返しが速く聞こえます。`
      : `アタック後の音全体${tailMs !== null ? ` (${tailMs} ms)` : ''}を音高はそのまま母音の長さまで伸ばします。短い効果音に向いています。`,
    shortLoop: '繰り返し区間が短く、ループが速く聞こえることがあります。「丸ごと伸ばす」を試してください。',
    formatHint: (format: EasyBankFormat, lines: number, aliases: number) => format === 'cvvc'
      ? `単独音 ${JAPANESE_TANDOKU.length} 個に VC・VV・語尾 ${aliases} 個 (録音行 ${lines} 行) を加えます。OpenUtau の日本語 CVVC フォネマイザーで歌います。`
      : format === 'vcv'
        ? `録音行 ${lines} 行を一つの音高で続けて歌い、切り分けて ${aliases} 個のエイリアス (「a か」など) を作ります。OpenUtau の日本語 VCV フォネマイザーで歌います。`
        : '1 音 1 ファイル。UTAU でも OpenUtau でもそのまま使えます。',
    lines: '録音行',
    linesHint: '行をクリックすると聴けます。気に入らない行だけ引き直せます。',
    problemOnly: '問題のある行のみ',
    rerollLine: 'この行を引き直し',
    noProblemLines: '問題のある行はありません。',
    building: (done: number, total: number) => `${done}/${total} 行目を作成中`,
    pitch: '目標の音高',
    name: '音源名',
    sourcePitch: '元の音高',
    sourcePitchAuto: (hz: number | null) => hz ? `自動 (検出: ${hz.toFixed(0)} Hz)` : '自動 (検出できず)',
    sourcePitchHint: '音高が見つからない・誤って検出されたときは、音の高さを直接選ぶとそこから目標の音高へ移します。',
    flattenPitch: '音の揺れをならす',
    flattenInfo: (before: number | null, after: number | null, applied: boolean, manual: boolean) => manual
      ? '元の音高を直接選んだときは揺れをならしません。'
      : before === null ? '音高を追えない音なので、そのままにします。'
        : applied ? `音そのものの音高の揺れ ${before.toFixed(0)} → ${(after ?? before).toFixed(0)} cents`
          : `揺れが小さい (${before.toFixed(0)} cents) のでそのままにします。`,
    bankConsonantLength: '子音の長さ (全体)',
    bankConsonantGain: '子音の強さ (全体)',
    consonantHint: (match: number | null) => `子音の音量は素材の聞こえる大きさに自動で合わせます${match !== null ? ` (現在 ${match >= 0 ? '+' : ''}${match.toFixed(1)} dB)` : ''}。強さが低いほど子音を少し長くします (0 で 1.4 倍)。スライダーはその上に加えます。`,
    reroll: '全体を引き直し',
    export: 'ZIP 書き出し',
    exporting: '作成中...',
    analyzing: 'ソースを解析中...',
    noSource: '母音ソースを選ぶと 50 音表が埋まります。',
    check: '音源チェック',
    checking: 'チェック中...',
    checkOk: '問題なし',
    errors: (n: number) => `エラー ${n}`,
    warnings: (n: number) => `警告 ${n}`,
    autoFixedNotice: (s: AutoFixSummary) => {
      const parts: string[] = [];
      if (s.levelRatioFixed > 0) parts.push(`子音音量 ${s.levelRatioFixed}件`);
      if (s.shortVowelFixed > 0) parts.push(`短い母音 ${s.shortVowelFixed}件`);
      if (s.stretchEnabled) parts.push('ストレッチ切替');
      if (s.seamFixed > 0) parts.push(`つなぎ目 ${s.seamFixed}行`);
      return `自動補正済み: ${parts.join(' · ')}`;
    },
    exportWithErrors: (n: number) => `音源チェックでエラーが ${n} 件あります。それでも書き出しますか？`,
    rowPlay: '行を聴く',
    cell: '選択したマス',
    cellHint: 'マスを押すとすぐ試聴できます。(Ctrl/Shift+クリックまたは複数選択で一括編集)',
    multiSelectMode: '複数選択',
    selectAllCells: '全選択',
    clearSelection: '選択解除',
    selectRow: 'この行を全選択/解除',
    bulkCellsTitle: (n: number) => `選択したマス (${n}件一括編集)`,
    bulkMixed: '混在',
    bulkSkippedBaked: (n: number) => `焼き込み済みの ${n} 件は一括スライダーの対象外です。`,
    bulkReroll: '選択マスを引き直し',
    bulkReset: '選択マスを初期化',
    quickListen: 'すぐに試聴',
    consonantLength: '子音の長さ',
    consonantStrength: '子音の強さ',
    vowelLevel: '母音の強さ',
    followBank: '全体設定に従う',
    transition: 'わたりの速さ',
    vowelLength: '母音の長さ',
    rerollCell: 'このマスを引き直し',
    openAdvanced: '詳細で開く',
    openTract: '声道タブで母音を編集',
    editedInTract: '声道タブで編集した母音を使用中',
    openStudio: 'スタジオで編集 (焼き込み)',
    bakedNote: '焼き込み済みのマスです。スタジオで編集した波形をそのまま使い、引き直しや自然さの変更の対象外です。',
    bakedMissing: '焼き込んだファイルがラックにないため、再レンダーした音を使っています。',
    unbake: '焼き込みを解除',
    editedInAdvanced: '詳細モードで編集した子音を使用中',
    resetCell: '既定値に戻す',
    versionNotice: 'このレシピは以前のレンダラーで作られたため、音が変わる場合があります。',
    versionOk: 'OK',
    sourceNotice: {
      'source-not-sustained': '母音ソースに持続する部分が少なく、ごく短い区間を繰り返して母音を作ります。',
      'source-unpitched': '母音ソースから音高が見つからず、目標の音高に移していません。「元の音高」で音の高さを直接選べます。',
    } as Record<string, string>,
    codes: {
      clipped: 'クリップ', silent: '無音', missing: '欠落', 'oto-invalid': 'oto 値', 'level-ratio': '子音/母音レベル比', 'short-vowel': '短い母音', seam: 'つなぎ目',
      'source-not-sustained': '持続部なし', 'source-unpitched': '音高なし',
    } as Record<string, string>,
    gridSearchPlaceholder: '音節を検索 (例: か, 가, ka)...',
    gridFilterAll: 'すべて',
    gridFilterIssues: '問題あり',
    gridFilterEdited: '編集済み',
    gridNoMatch: '条件に一致するマスがありません。',
    gridKeyboardHint: '矢印キー移動 · Space 再生/停止 · Esc 解除',
    showAllIssues: (n: number) => `全 ${n} 件を表示`,
    showFewerIssues: '折りたたむ',
    advisorTitle: '素材おすすめ',
    advisorScanning: 'ライブラリ解析中...',
    advisorKinds: {
      'voice-rich': '音声・倍音豊富',
      'tonal-sparse': '単調・倍音少',
      'percussive-short': '短い打撃音',
      'noisy-unpitched': 'ノイズ・子音向け',
      silent: '無音注意',
    } as Record<SourceKind, string>,
    advisorReasons: {
      'steady-long': '持続区間十分',
      'steady-short': '持続区間短い',
      pitched: '音高あり',
      unpitched: '無音高',
      'pitch-far': '音高差大きい',
      'harmonic-rich': '倍音豊富',
      'harmonic-sparse': '倍音少ない',
      percussive: 'アタック強い',
      'noisy-bright': '高域ノイズ',
      'lead-tail-silence': '前後無音長い',
      clipped: 'クリップ注意',
      quiet: '音量小さい',
      silent: '無音',
      'distinct-from-vowel': '別ファイル',
    } as Record<SourceReasonCode, string>,
    advisorVowelSwap: 'おすすめの母音候補',
    advisorConsonantPick: 'おすすめの子音ソース',
    advisorApplySource: '適用',
    oneClickTitle: 'ワンクリック補正',
    oneClickApply: 'ワンクリック補正を適用',
    oneClickApplyCount: (n: number) => `ワンクリック補正 (${n})`,
    oneClickOptPitch: (toLabel: string) => `目標音高の調整を含む (${toLabel})`,
    oneClickOptTrim: (label: string) => `無音トリム・正規化を新規登録 (${label})`,
    oneClickApplied: (parts: string[]) => `適用済み: ${parts.join(' · ')}`,
    oneClickUndo: '元に戻す',
    oneClickOptimal: '現在の素材に適した設定です。',
    oneClickActionLabels: {
      clarity: (from: string, to: string) => `明瞭度 ${from}→${to}`,
      'vowel-mode': (from: string, to: string) => `母音延長 ${from}→${to}`,
      'flatten-pitch': () => '音揺れ平坦化 ON',
      'target-pitch': (from: string, to: string) => `目標音高 ${from}→${to}`,
      'trim-normalize': (_from: string, to: string) => `トリム/正規化 (${to})`,
    } as Record<string, (from: string, to: string) => string>,
    oneClickDefaultNote: '既定では設定スライダーのみ適用し、音高・トリムは任意です。',
    multiPitchTitle: '多音階 (prefix.map)',
    multiPitchEnable: '多音階サブフォルダで書き出し',
    multiPitchAuto2: '2音階自動',
    multiPitchAuto3: '3音階自動',
    multiPitchAdd: '音階追加',
    multiPitchMaxHint: '最大4音階まで対応しています。',
    multiPitchTabLabel: '音階切替',
    multiPitchExporting: (done: number, total: number) => `音階 ${done}/${total}`,
    multiPitchEstimate: (files: number, mb: string) => `目安: 約 ${files.toLocaleString()}ファイル · ${mb} MB (非圧縮)`,
    multiPitchHeavyWarn: '大容量のため書き出しに時間とメモリが多くかかる場合があります。',
    multiPitchPreviewNote: 'プレビューは選択中の音階タブを基準に生成されます。',
    quickPitchLabel: '試聴音階',
    quickPitchMultiGroup: '登録済みの多音階',
    quickPitchAllGroup: '全音階 (C3〜C6)',
    multiPitchClear: 'クリア',
    timbreSetTitle: '音色バリエーション (Voice Color)',
    timbreSetEnable: '音色バリエーションを書き出し',
    timbreBaseLabel: '基本',
    timbreTabLabel: '音色切替',
    timbreEditAdvanced: '詳細タブで音色を編集',
    timbreBuiltInNames: { power: 'パワー', soft: 'ソフト', falsetto: 'ファルセット(裏声)' } as Record<string, string>,
    timbreExportLayer: (done: number, total: number) => `レイヤー ${done}/${total}`,
  },
} as const;

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const PITCH_OPTIONS = Array.from({ length: 37 }, (_, k) => {
  const midi = 48 + k; // C3..C6
  return { label: `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`, hz: Math.round(440 * Math.pow(2, (midi - 69) / 12) * 100) / 100 };
});

/** Approximate single-pitch output cost (measured via scripts/bench-multipitch.ts). */
const SINGLE_PITCH_ESTIMATE: Record<EasyBankFormat, { files: number; mb: number }> = {
  tandoku: { files: 210, mb: 7.2 },
  cvvc: { files: 270, mb: 24.2 },
  vcv: { files: 160, mb: 36.0 },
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

/**
 * A slider that moves freely under the finger: the value is handed up at most every 150 ms while
 * dragging and once more on release, since each hand-up re-renders the whole screen (slow on phones).
 */
const Slider: React.FC<{ label: string; value: number; min: number; max: number; step: number; display: string; onChange: (v: number) => void; testId?: string }> = ({ label, value, min, max, step, display, onChange, testId }) => {
  const [draft, setDraft] = useState<number | null>(null);
  const latest = useRef(value);
  const timer = useRef<number | null>(null);
  // The handler the drag began with: a value still pending goes there, even if the slider has
  // meanwhile been handed another cell's value and handler.
  const pending = useRef<((v: number) => void) | null>(null);
  // Not dragging: follow the value from above (a reset, an undo, another cell).
  if (timer.current === null && draft === null) latest.current = value;
  const commit = () => {
    if (timer.current !== null) { window.clearTimeout(timer.current); timer.current = null; }
    const to = pending.current;
    pending.current = null;
    if (to) to(latest.current);
  };
  const flush = () => {
    commit();
    setDraft(null);
  };
  // Once the value from above has caught up (nothing pending), show it, not the draft: a drag
  // that ended without a release event (touch cancelled) must not leave the handle behind.
  useEffect(() => {
    if (timer.current === null && pending.current === null) setDraft(null);
  }, [value]);
  // Unmounted mid-drag (another cell selected): the last value still reaches its own cell.
  useEffect(() => () => commit(), []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <label className="block space-y-1">
      <span className="flex items-center justify-between text-[11px] font-black text-slate-500">
        {label}
        <span className="font-mono text-slate-700">{display}</span>
      </span>
      <input
        data-testid={testId}
        type="range"
        min={min}
        max={max}
        step={step}
        value={draft ?? value}
        onChange={e => {
          const v = Number(e.target.value);
          latest.current = v;
          setDraft(v);
          if (!pending.current) pending.current = onChange;
          if (timer.current === null) {
            timer.current = window.setTimeout(() => {
              timer.current = null;
              const to = pending.current;
              pending.current = null;
              to?.(latest.current);
            }, 150);
          }
        }}
        onPointerUp={flush}
        onPointerCancel={flush}
        onTouchEnd={flush}
        onKeyUp={flush}
        onBlur={flush}
        className="w-full h-1.5 rounded-full appearance-none bg-slate-200 accent-indigo-500"
      />
    </label>
  );
};

const EasyModeScreen: React.FC<EasyModeScreenProps> = ({ audioContext, files, recipe, onRecipeChange, onUploadFiles, onRegisterAudioBuffers, isActive, monitorGainValue = 1, onOpenInAdvanced, onOpenInStudio, onOpenInTract, onOpenTimbreEditor }) => {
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
      const r = renderCell(entry);
      if (r) void playSamples(r.samples, entry.alias);
      return;
    }
    playCell(entry);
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
      const zipEntries: ZipFileInput[] = files.map(f => ({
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
    <div data-testid="easy-mode-screen" className="flex-1 p-6 flex flex-col gap-5 overflow-y-auto custom-scrollbar font-sans">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="flex items-center gap-2 text-xl font-black text-slate-800"><Wand2 size={22} className="text-indigo-500" /> {text.title}</h2>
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
          <p className="mt-1 text-xs font-bold text-slate-500">{text.subtitle}</p>
        </div>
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
      </div>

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
        <div className="flex w-full flex-col gap-4 xl:w-80 xl:shrink-0">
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

          <div data-testid="easy-multipitch-card" className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-black text-slate-600">{text.multiPitchTitle}</span>
              <div className="flex items-center gap-1.5">
                {multiPitchPitches.length > 0 && (
                  <button
                    type="button"
                    data-testid="easy-multipitch-clear"
                    onClick={() => updateMultiPitch(false, [])}
                    className="rounded px-1.5 py-0.5 text-[10px] font-bold text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                  >
                    {text.multiPitchClear}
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
                      : generateMultiPitchSuggestions(activeVowelProfile?.recommendedBasePitchHz ?? settings.targetHz, 2);
                    updateMultiPitch(true, base);
                  } else {
                    updateMultiPitch(false, multiPitchPitches);
                  }
                }}
              />
              {text.multiPitchEnable}
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                data-testid="easy-multipitch-auto-2"
                onClick={() => applyMultiPitchPreset(2)}
                className="rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1 text-[10px] font-black text-indigo-700 hover:bg-indigo-100"
              >
                {text.multiPitchAuto2}
              </button>
              <button
                type="button"
                data-testid="easy-multipitch-auto-3"
                onClick={() => applyMultiPitchPreset(3)}
                className="rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1 text-[10px] font-black text-indigo-700 hover:bg-indigo-100"
              >
                {text.multiPitchAuto3}
              </button>
            </div>
            {multiPitchPitches.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {multiPitchPitches.map(p => {
                  const active = Math.abs(settings.targetHz - p.hz) < 1;
                  return (
                    <span
                      key={p.label}
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-black ${active ? 'border-indigo-400 bg-indigo-100 text-indigo-800' : 'border-slate-200 bg-slate-50 text-slate-600'}`}
                    >
                      <button
                        type="button"
                        onClick={() => selectPreviewPitch(p.hz)}
                        title={`${p.hz} Hz`}
                      >
                        {p.label}
                      </button>
                      <button
                        type="button"
                        data-testid={`easy-multipitch-remove-${p.label}`}
                        onClick={() => updateMultiPitch(multiPitchEnabled, multiPitchPitches.filter(x => x.label !== p.label))}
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
                  onChange={e => setAddPitchHz(e.target.value)}
                  className="min-w-0 flex-1 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-1 text-[10px] font-bold text-slate-700"
                >
                  {PITCH_OPTIONS.map(p => <option key={p.label} value={p.hz}>{p.label} ({p.hz} Hz)</option>)}
                </select>
                <button
                  type="button"
                  data-testid="easy-multipitch-add-btn"
                  onClick={() => {
                    const hit = PITCH_OPTIONS.find(p => Math.abs(p.hz - Number(addPitchHz)) < 0.5);
                    if (!hit) return;
                    const next = [...multiPitchPitches, { label: hit.label, hz: hit.hz, suffix: `_${hit.label}` }];
                    updateMultiPitch(next.length >= 2, next);
                  }}
                  className="shrink-0 rounded-md border border-slate-300 bg-white px-2 py-1 text-[10px] font-black text-slate-700 hover:bg-slate-50"
                >
                  {text.multiPitchAdd}
                </button>
              </div>
            )}
            {(() => {
              const est = SINGLE_PITCH_ESTIMATE[format];
              const pitchCount = multiPitchEnabled ? Math.max(2, multiPitchPitches.length) : 1;
              const layerCount = pitchCount * (1 + timbreExportPresets.length);
              const estFiles = est.files * layerCount + 4;
              const estMb = est.mb * layerCount;
              const heavy = estFiles >= 900 || estMb >= 120;
              return (
                <>
                  {(multiPitchEnabled || timbreExportPresets.length > 0) && (
                    <p className={`rounded-lg px-2 py-1 text-[10px] font-bold ${heavy ? 'bg-amber-50 text-amber-800' : 'bg-slate-50 text-slate-600'}`}>
                      {text.multiPitchEstimate(estFiles, estMb.toFixed(1))}
                      {heavy ? ` · ${text.multiPitchHeavyWarn}` : ''}
                    </p>
                  )}
                  <p className="text-[10px] font-bold leading-snug text-slate-400">
                    {text.multiPitchMaxHint}
                  </p>
                </>
              );
            })()}
          </div>

          <div data-testid="easy-timbre-set-card" className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1 text-[11px] font-black text-slate-600">
                <Palette size={12} className="text-indigo-500" /> {text.timbreSetTitle}
              </span>
              {timbreExportPresets.length > 0 && (
                <span className="rounded-full bg-indigo-100 px-1.5 py-0.5 text-[10px] font-black text-indigo-700">
                  +{timbreExportPresets.length}
                </span>
              )}
            </div>
            <label className="flex items-center gap-2 text-[11px] font-bold text-slate-700">
              <input
                type="checkbox"
                data-testid="easy-timbre-enable"
                checked={timbreSet.enabled && timbreSet.selectedPresetIds.length > 0}
                onChange={e => onRecipeChange({
                  ...recipe,
                  timbreSet: {
                    ...timbreSet,
                    enabled: e.target.checked && (timbreSet.selectedPresetIds.length > 0 || allTimbrePresets.length > 0),
                    selectedPresetIds: e.target.checked && timbreSet.selectedPresetIds.length === 0
                      ? ['power', 'soft', 'falsetto']
                      : timbreSet.selectedPresetIds,
                  },
                })}
              />
              {text.timbreSetEnable}
            </label>
            <div className="flex flex-wrap gap-1.5">
              {allTimbrePresets.map(p => {
                const checked = timbreSet.selectedPresetIds.includes(p.id);
                return (
                  <label
                    key={p.id}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-black transition-colors ${checked ? 'border-indigo-300 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-slate-50 text-slate-500'}`}
                  >
                    <input
                      type="checkbox"
                      data-testid={`easy-timbre-toggle-${p.id}`}
                      checked={checked}
                      onChange={() => toggleTimbreExportId(p.id)}
                      className="h-3 w-3 accent-indigo-600"
                    />
                    {timbreLabel(p)}
                  </label>
                );
              })}
            </div>
            {onOpenTimbreEditor && (
              <button
                type="button"
                data-testid="easy-timbre-open-advanced"
                onClick={() => { stopAllPreview(); onOpenTimbreEditor(); }}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 py-1.5 text-[10px] font-black text-indigo-700 hover:bg-indigo-100"
              >
                <Palette size={11} /> {text.timbreEditAdvanced}
              </button>
            )}
          </div>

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

          <button data-testid="easy-reroll" onClick={() => setSettings({ seed: Math.floor(Math.random() * 1e9) })} disabled={!prepared} className="flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-black text-slate-600 hover:bg-slate-50 disabled:opacity-40">
            <Dices size={14} /> {text.reroll}
          </button>

        </div>

        <div className="min-w-0 flex-1">
          {!vowelFile ? (
            <div className="flex h-full min-h-[320px] items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white/50 text-sm font-bold text-slate-400">{text.noSource}</div>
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
              <div data-testid="easy-test-phrase" className="mb-4 space-y-2 rounded-2xl border border-indigo-200/80 bg-indigo-50/60 px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs font-black text-indigo-800">
                      <Music size={14} className="shrink-0 text-indigo-500" />
                      <span>{phraseSpec.title}</span>
                      <span className="rounded-full bg-white/80 px-1.5 py-0.5 text-[10px] font-bold text-indigo-600">{text.bankLanguages[bankLanguage]}</span>
                    </div>
                    <p data-testid="easy-test-phrase-lyrics" className="mt-0.5 truncate text-[11px] font-bold text-slate-600">{phraseSpec.lyrics}</p>
                  </div>
                  <button
                    type="button"
                    data-testid="easy-test-phrase-play"
                    disabled={!prepared}
                    onClick={() => void playTestPhrase()}
                    className={`flex shrink-0 items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-black shadow-sm transition-colors disabled:opacity-40 ${playing === 'test-phrase' || renderingPhrase ? 'bg-rose-600 text-white hover:bg-rose-700' : 'bg-indigo-600 text-white hover:bg-indigo-700'}`}
                  >
                    {renderingPhrase ? <Loader2 size={14} className="animate-spin" /> : playing === 'test-phrase' ? <Square size={12} /> : <Play size={13} />}
                    {renderingPhrase ? text.testPhraseRendering : playing === 'test-phrase' ? text.testPhraseStop : text.testPhraseButton}
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2 border-t border-indigo-200/60 pt-2">
                  <select
                    data-testid="easy-test-phrase-preset"
                    value={phrasePresetId}
                    onChange={e => setPhrasePresetId(e.target.value as TestPhrasePresetId)}
                    className="rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 outline-none focus:border-indigo-400"
                  >
                    {(['twinkle', 'consonants', 'vowels', 'custom'] as TestPhrasePresetId[]).map(id => (
                      <option key={id} value={id}>{text.phrasePresets[id]}</option>
                    ))}
                  </select>
                  {phrasePresetId === 'custom' && (
                    <input
                      data-testid="easy-test-phrase-custom"
                      type="text"
                      value={customLyrics}
                      onChange={e => setCustomLyrics(e.target.value)}
                      placeholder={text.customLyricsPlaceholder}
                      className="min-w-[160px] flex-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 outline-none focus:border-indigo-400"
                    />
                  )}
                  <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-[11px] font-bold text-indigo-800">
                    <input
                      data-testid="easy-test-phrase-cpv"
                      type="checkbox"
                      checked={cpvPreviewStyle}
                      onChange={e => setCpvPreviewStyle(e.target.checked)}
                    />
                    {text.cpvPreviewLabel}
                  </label>
                </div>
              </div>
              <div data-testid="easy-grid" className="space-y-1.5 overflow-x-auto rounded-2xl border border-slate-200 bg-white/70 p-4">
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
              <div data-testid="easy-lines" className="mt-4 rounded-2xl border border-slate-200 bg-white/70 p-3">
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
        <div className="flex w-full flex-col gap-4 xl:w-72 xl:shrink-0">
          <div data-testid="easy-check" className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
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
          <div>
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
      />
    </div>
  );
};

export default EasyModeScreen;
