
import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { Settings2, AudioLines, Activity, Wand2, Mic2, Wind, Waves, Download, Upload } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { useAppFeedback } from '../contexts/AppFeedbackContext';
import { AudioFile, AdvTrack, LarynxParams, LiveTractState, EQBand } from '../types';
import { AudioUtils } from '../utils/audioUtils';
import { renderTract, type TractConsonantSegment, type TractFrame, type TractRenderParams, type TractRenderSources, type TractSourceSpec, type TractSpecConsonant } from '../packages/engine-renderer/src/web/tractRender';
import { KOREAN_CODAS, KOREAN_ONSETS } from '../packages/engine-renderer/src/consonant/presets-ko';
import { toEqBandParams } from '../packages/engine-renderer/src/web/types';
import { generateNoise } from '../packages/engine-renderer/src/noise';
import { createPrng, type Prng } from '../packages/engine-renderer/src/oscillator';
import { randomSeed } from '../packages/engine-renderer/src/random';
import { sampleKeyframeTrack } from '../packages/engine-renderer/src/keyframes';
import ParametricEQ from './ParametricEQ';
import FormantAnalyzer from './FormantAnalyzer';
import TractVisualizer from './TractVisualizer';
import TimelineEditor from './TimelineEditor';
import ParamInput from './ui/ParamInput';
import EditorModeBar from './ui/EditorModeBar';
import KoreanVowelSynth from './KoreanVowelSynth';
import type { TractCellEditRequest } from './easy/recipe';
import { CELL_TRACT_TRACKS, cellTractAt, fromCellTract, toCellTract, type CellTract } from '../packages/engine-renderer/src/voicebank/tractVowel';
import { TRACT_VOWEL_PRESETS } from '../packages/engine-renderer/src/tract';
import type { VowelSynthFrame, CustomConsonantProfile, SavedVowelSourceState } from './KoreanVowelSynth';
import { isPlainObject, jsonEqual, type AdvancedTabHandle } from '../utils/projectStorage';

interface AdvancedTractTabProps {
    audioContext: AudioContext;
    files: AudioFile[];
    onAddToRack: (buffer: AudioBuffer, name: string) => void;
    isActive: boolean;
    monitorGainValue?: number;  // 0~1.0 (monitor)
    onSendToStudio?: (buffer: AudioBuffer, name: string) => void;
    onSendToVocoder?: (buffer: AudioBuffer, name: string) => void;
    preferredSidebarTab?: 'settings' | 'eq' | 'vowel';
    /** An easy-mode cell's vowel to edit: its tracks, previewed through the easy-mode engine. */
    cellEdit?: TractCellEditRequest | null;
    onCellEditReturn?: (tract: CellTract, level: number) => void;
    onCellEditCancel?: () => void;
    projectHandleRef?: React.MutableRefObject<AdvancedTabHandle | null>;
    onProjectStateChange?: () => void;
}

const ADVANCED_TRACT_TEXT = {
    ko: {
        settings: '설정',
        eq: 'EQ',
        vowelPresets: '모음 프리셋',
        semiVowel: '반모음',
        aiAnalyzer: '포먼트 분석',
        viewSim: '시뮬레이터',
        viewVowel: '자음·모음 생성',
        pitchAnalysis: '피치 분석',
        analyzeFilePlaceholder: '분석할 파일 선택',
        sensitivity: '민감도',
        selectFile: '파일 선택',
        duration: '길이 (초)',
        extractPitch: '피치 추출 후 적용',
        glottisSource: '성문 소스',
        waveform: '파형',
        waveSawtooth: '톱니파',
        waveSine: '사인파',
        waveSquare: '구형파',
        waveNoise: '노이즈',
        synth: '합성',
        file: '파일',
        simulationIntensity: '시뮬레이션 강도',
        spectrogram: '스펙트로그램',
        noiseSource: '노이즈 소스 (숨소리)',
        whiteNoise: '화이트 노이즈',
        fileSource: '파일 소스',
        noiseFilePlaceholder: '노이즈 파일 선택',
        pitch: '피치',
        gender: '성별',
        lips: '입술 열림',
        lipLen: '입술 길이',
        throat: '목',
        nasal: '비강',
        consonantGain: '자음 볼륨 (Cons gain)',
        sendLabel: '렌더 후 보내기',
        sendStudio: '스튜디오로',
        sendVocoder: '보코더로',
        sendStudioTitle: '현재 시뮬레이션을 렌더링해 스튜디오 탭으로 전송',
        sendVocoderTitle: '현재 시뮬레이션을 렌더링해 보코더 탭으로 전송',
    },
    en: {
        settings: 'Settings',
        eq: 'EQ',
        vowelPresets: 'Vowel Presets',
        semiVowel: 'Semi-vowel',
        aiAnalyzer: 'Formant Analyzer',
        viewSim: 'Simulator',
        viewVowel: 'Consonant & Vowel',
        pitchAnalysis: 'Pitch Analysis',
        analyzeFilePlaceholder: 'Select a file to analyze',
        sensitivity: 'Sensitivity',
        selectFile: 'Select file',
        duration: 'Duration (s)',
        extractPitch: 'Extract Pitch & Apply',
        glottisSource: 'Glottis Source',
        waveform: 'Waveform',
        waveSawtooth: 'Sawtooth',
        waveSine: 'Sine',
        waveSquare: 'Square',
        waveNoise: 'Noise',
        synth: 'Synth',
        file: 'File',
        simulationIntensity: 'Simulation Intensity',
        spectrogram: 'Spectrogram',
        noiseSource: 'Noise Source (Breath)',
        whiteNoise: 'White Noise',
        fileSource: 'File Source',
        noiseFilePlaceholder: 'Select a noise file',
        pitch: 'Pitch',
        gender: 'Gender',
        lips: 'Lip Open',
        lipLen: 'Lip Length',
        throat: 'Throat',
        nasal: 'Nasal',
        consonantGain: 'Consonant Volume (Cons gain)',
        sendLabel: 'Send after render',
        sendStudio: 'To Studio',
        sendVocoder: 'To Vocoder',
        sendStudioTitle: 'Render the current simulation and send it to the Studio tab',
        sendVocoderTitle: 'Render the current simulation and send it to the Vocoder tab',
    },
    ja: {
        settings: '設定',
        eq: 'EQ',
        vowelPresets: '母音プリセット',
        semiVowel: '半母音',
        aiAnalyzer: 'フォルマント分析',
        viewSim: 'シミュレーター',
        viewVowel: '子音・母音生成',
        pitchAnalysis: 'ピッチ分析',
        analyzeFilePlaceholder: '解析するファイルを選択',
        sensitivity: '感度',
        selectFile: 'ファイルを選択',
        duration: '長さ (秒)',
        extractPitch: 'ピッチ抽出して適用',
        glottisSource: '声門ソース',
        waveform: '波形',
        waveSawtooth: 'のこぎり波',
        waveSine: '正弦波',
        waveSquare: '矩形波',
        waveNoise: 'ノイズ',
        synth: '合成',
        file: 'ファイル',
        simulationIntensity: 'シミュレーション強度',
        spectrogram: 'スペクトログラム',
        noiseSource: 'ノイズソース(息)',
        whiteNoise: 'ホワイトノイズ',
        fileSource: 'ファイルソース',
        noiseFilePlaceholder: 'ノイズファイルを選択',
        pitch: 'ピッチ',
        gender: '性別',
        lips: '唇の開き',
        lipLen: '唇の長さ',
        throat: '喉',
        nasal: '鼻腔',
        consonantGain: '子音ボリューム (Cons gain)',
        sendLabel: 'レンダー後に送信',
        sendStudio: 'スタジオへ',
        sendVocoder: 'ボコーダーへ',
        sendStudioTitle: '現在のシミュレーションをレンダーしてスタジオタブに送信',
        sendVocoderTitle: '現在のシミュレーションをレンダーしてボコーダータブに送信',
    },
} as const;

const ADVANCED_TRACT_TRACK_NAMES = {
    ko: {
        tongueX: '혀 위치 (X)',
        tongueY: '혀 높이 (Y)',
        lips: '입술 열림',
        lipLen: '입술 길이',
        throat: '목',
        nasal: '비강(연구개)',
        pitch: '피치(Hz)',
        gender: '성별(Shift)',
        gain: '볼륨(Vol)',
        breath: '숨소리',
        consonantGain: '자음 볼륨',
        consonant: '초성(자음)',
        coda: '종성(받침)',
    },
    en: {
        tongueX: 'Tongue Position (X)',
        tongueY: 'Tongue Height (Y)',
        lips: 'Lip Open',
        lipLen: 'Lip Length',
        throat: 'Throat',
        nasal: 'Velum (Nasal)',
        pitch: 'Pitch (Hz)',
        gender: 'Gender (Shift)',
        gain: 'Volume (Vol)',
        breath: 'Breath',
        consonantGain: 'Consonant Gain',
        consonant: 'Onset (Consonant)',
        coda: 'Coda',
    },
    ja: {
        tongueX: '舌位置 (X)',
        tongueY: '舌高さ (Y)',
        lips: '唇の開き',
        lipLen: '唇の長さ',
        throat: '喉',
        nasal: '鼻腔(軟口蓋)',
        consonant: '子音(語頭)',
        coda: '終声',
        pitch: 'ピッチ(Hz)',
        gender: '性別(Shift)',
        gain: 'ボリューム(Vol)',
        breath: '息',
        consonantGain: '子音ゲイン',
    },
} as const;

type AdvancedTrackNameKey = keyof typeof ADVANCED_TRACT_TRACK_NAMES.ko;
type NoisePreset = 'white' | 'pink' | 'brown';
type BlendWave = 'sawtooth' | 'sine' | 'square' | 'noise';
type SynthBlend = Record<BlendWave, number>;
type ConsonantNoiseParams = { freq: number; bw: number; gain: number; attack: number; release: number };
type ConsonantTractOverlay = Partial<LiveTractState> & { strength?: number };

const DEFAULT_SYNTH_BLEND: SynthBlend = { sawtooth: 1, sine: 0, square: 0, noise: 0 };
const DEFAULT_BREATH_GAIN = 0.18;
const BREATH_INTENSITY_SCALE = 0.42;
const DEFAULT_LARYNX_PARAMS: LarynxParams = {
    jitterOn: false,
    jitterDepth: 10,
    jitterRate: 5,
    breathOn: true,
    breathGain: DEFAULT_BREATH_GAIN,
    noiseSourceType: 'generated',
    noisePreset: 'white',
    noiseSourceFileId: '',
    loopOn: true,
};

const VOWEL_CONSONANT_LIST = ['(none)', 'ㄱ', 'ㅋ', 'ㄴ', 'ㄷ', 'ㅌ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅍ', 'ㅅ', 'ㅈ', 'ㅊ', 'ㅎ'] as const;
const VOWEL_CODA_LIST = ['(none)', 'ㄱ', 'ㄷ', 'ㅂ', 'ㄴ', 'ㅁ', 'ㅇ', 'ㄹ'] as const;
const DEFAULT_CONSONANT_NOISE: ConsonantNoiseParams = { freq: 1800, bw: 800, gain: 0.35, attack: 0.006, release: 0.02 };
const CONSONANT_NOISE_PARAMS: Record<string, ConsonantNoiseParams> = {
    'ㄱ': { freq: 1800, bw: 600, gain: 0.45, attack: 0.004, release: 0.02 },
    'ㅋ': { freq: 2000, bw: 700, gain: 0.5, attack: 0.004, release: 0.025 },
    'ㄷ': { freq: 3500, bw: 1200, gain: 0.45, attack: 0.004, release: 0.02 },
    'ㅌ': { freq: 3500, bw: 1300, gain: 0.5, attack: 0.004, release: 0.025 },
    'ㅂ': { freq: 600, bw: 800, gain: 0.4, attack: 0.004, release: 0.02 },
    'ㅍ': { freq: 700, bw: 900, gain: 0.45, attack: 0.004, release: 0.025 },
    'ㅅ': { freq: 6500, bw: 2600, gain: 0.45, attack: 0.006, release: 0.03 },
    'ㅈ': { freq: 4200, bw: 1680, gain: 0.45, attack: 0.006, release: 0.03 },
    'ㅊ': { freq: 4200, bw: 1680, gain: 0.5, attack: 0.006, release: 0.035 },
    'ㅎ': { freq: 2000, bw: 2000, gain: 0.4, attack: 0.006, release: 0.03 },
    'ㄴ': { freq: 250, bw: 200, gain: 0.28, attack: 0.008, release: 0.025 },
    'ㅁ': { freq: 250, bw: 200, gain: 0.28, attack: 0.008, release: 0.025 },
    'ㅇ': { freq: 280, bw: 220, gain: 0.26, attack: 0.008, release: 0.025 },
    'ㄹ': { freq: 1100, bw: 600, gain: 0.3, attack: 0.008, release: 0.03 },
};
const CODA_NOISE_PARAMS: Record<string, ConsonantNoiseParams> = {
    'ㄱ': { freq: 1600, bw: 600, gain: 0.32, attack: 0.004, release: 0.015 },
    'ㄷ': { freq: 3000, bw: 1000, gain: 0.32, attack: 0.004, release: 0.015 },
    'ㅂ': { freq: 600, bw: 800, gain: 0.3, attack: 0.004, release: 0.015 },
    'ㄴ': { freq: 250, bw: 200, gain: 0.22, attack: 0.006, release: 0.02 },
    'ㅁ': { freq: 250, bw: 200, gain: 0.22, attack: 0.006, release: 0.02 },
    'ㅇ': { freq: 280, bw: 220, gain: 0.2, attack: 0.006, release: 0.02 },
    'ㄹ': { freq: 1000, bw: 600, gain: 0.2, attack: 0.006, release: 0.02 },
};
const CONSONANT_KEYFRAME_DUR_SEC: Record<string, number> = {
    'ㄱ': 0.09,
    'ㅋ': 0.14,
    'ㄷ': 0.09,
    'ㅌ': 0.14,
    'ㅂ': 0.08,
    'ㅍ': 0.13,
    'ㅅ': 0.14,
    'ㅈ': 0.12,
    'ㅊ': 0.14,
    'ㅎ': 0.15,
    'ㄴ': 0.11,
    'ㅁ': 0.11,
    'ㅇ': 0.11,
    'ㄹ': 0.08,
};
const CONSONANT_TRACT_PRESETS: Record<string, ConsonantTractOverlay> = {
    'ㄱ': { x: 0.22, y: 0.55, strength: 0.9 },
    'ㅋ': { x: 0.22, y: 0.58, strength: 0.95 },
    'ㄷ': { x: 0.78, y: 0.6, strength: 0.9 },
    'ㅌ': { x: 0.78, y: 0.62, strength: 0.95 },
    'ㅂ': { lips: 0.0, lipLen: 0.35, strength: 1.0 },
    'ㅍ': { lips: 0.0, lipLen: 0.4, strength: 1.0 },
    'ㅅ': { x: 0.85, y: 0.68, strength: 0.85 },
    'ㅈ': { x: 0.9, y: 0.7, strength: 0.85 },
    'ㅊ': { x: 0.9, y: 0.72, strength: 0.9 },
    'ㅎ': { lips: 0.6, y: 0.45, strength: 0.8 },
    'ㄴ': { x: 0.78, y: 0.55, nasal: 0.9, strength: 0.9 },
    'ㅁ': { lips: 0.0, lipLen: 0.3, nasal: 0.9, strength: 1.0 },
    'ㅇ': { x: 0.25, y: 0.5, nasal: 0.9, strength: 0.9 },
    'ㄹ': { x: 0.72, y: 0.52, strength: 0.8 },
};
const CODA_KEYFRAME_DUR_SEC: Record<string, number> = {
    'ㄱ': 0.06,
    'ㄷ': 0.06,
    'ㅂ': 0.06,
    'ㄴ': 0.09,
    'ㅁ': 0.09,
    'ㅇ': 0.09,
    'ㄹ': 0.08,
};

const normalizeSynthBlend = (blend: Partial<SynthBlend> | null | undefined): SynthBlend => {
    const raw: SynthBlend = {
        sawtooth: Math.max(0, blend?.sawtooth ?? 0),
        sine: Math.max(0, blend?.sine ?? 0),
        square: Math.max(0, blend?.square ?? 0),
        noise: Math.max(0, blend?.noise ?? 0),
    };
    const sum = raw.sawtooth + raw.sine + raw.square + raw.noise;
    if (sum <= 0.0001) return { ...DEFAULT_SYNTH_BLEND };
    return {
        sawtooth: raw.sawtooth / sum,
        sine: raw.sine / sum,
        square: raw.square / sum,
        noise: raw.noise / sum,
    };
};

/** Live-preview noise; a fresh seed each time unless one is given. Offline renders go through renderTract. */
const createNoiseBuffer = (ctx: AudioContext | OfflineAudioContext, length: number, preset: NoisePreset, prng: Prng = createPrng(randomSeed())): AudioBuffer => {
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    buffer.copyToChannel(generateNoise(length, preset, prng), 0);
    return buffer;
};

const getBlendForWaveform = (waveform: string, blend: SynthBlend): SynthBlend => {
    if (waveform === 'sawtooth' || waveform === 'sine' || waveform === 'square' || waveform === 'noise') {
        return normalizeSynthBlend({
            sawtooth: waveform === 'sawtooth' ? 1 : 0,
            sine: waveform === 'sine' ? 1 : 0,
            square: waveform === 'square' ? 1 : 0,
            noise: waveform === 'noise' ? 1 : 0,
        });
    }
    return normalizeSynthBlend(blend);
};

const createDefaultAdvTracks = (
    language: keyof typeof ADVANCED_TRACT_TRACK_NAMES,
    consonantLabels: readonly string[] = VOWEL_CONSONANT_LIST
): AdvTrack[] => {
    const labels = ADVANCED_TRACT_TRACK_NAMES[language];
    return [
        { id: 'tongueX', name: labels.tongueX, group: 'adj', color: '#60a5fa', points: [{ t: 0, v: 0.5 }, { t: 1, v: 0.5 }], min: 0, max: 1, interpolation: 'curve' },
        { id: 'tongueY', name: labels.tongueY, group: 'adj', color: '#4ade80', points: [{ t: 0, v: 0.4 }, { t: 1, v: 0.4 }], min: 0, max: 1, interpolation: 'curve' },
        { id: 'lips', name: labels.lips, group: 'adj', color: '#f472b6', points: [{ t: 0, v: 0.7 }, { t: 1, v: 0.7 }], min: 0, max: 1, interpolation: 'curve' },
        { id: 'lipLen', name: labels.lipLen, group: 'adj', color: '#db2777', points: [{ t: 0, v: 0.5 }, { t: 1, v: 0.5 }], min: 0, max: 1, interpolation: 'curve' },
        { id: 'throat', name: labels.throat, group: 'adj', color: '#a78bfa', points: [{ t: 0, v: 0.5 }, { t: 1, v: 0.5 }], min: 0, max: 1, interpolation: 'curve' },
        { id: 'nasal', name: labels.nasal, group: 'adj', color: '#fb923c', points: [{ t: 0, v: 0.2 }, { t: 1, v: 0.2 }], min: 0, max: 1, interpolation: 'curve' },
        { id: 'pitch', name: labels.pitch, group: 'edit', color: '#fbbf24', points: [{ t: 0, v: 220 }, { t: 1, v: 220 }], min: 50, max: 600, interpolation: 'curve' },
        { id: 'gender', name: labels.gender, group: 'edit', color: '#ec4899', points: [{ t: 0, v: 1 }, { t: 1, v: 1 }], min: 0.5, max: 2.0, interpolation: 'curve' },
        { id: 'gain', name: labels.gain, group: 'edit', color: '#ef4444', points: [{ t: 0, v: 0 }, { t: 0.1, v: 1 }, { t: 0.9, v: 1 }, { t: 1, v: 0 }], min: 0, max: 1.5, interpolation: 'linear' },
        { id: 'breath', name: labels.breath, group: 'edit', color: '#22d3ee', points: [{ t: 0, v: 0 }, { t: 1, v: 0 }], min: 0, max: 0.3, interpolation: 'linear' },
        { id: 'consonantGain', name: labels.consonantGain, group: 'edit', color: '#38bdf8', points: [{ t: 0, v: 1 }, { t: 1, v: 1 }], min: 0, max: 2.0, interpolation: 'linear' },
        { id: 'consonant', name: labels.consonant, group: 'edit', color: '#38bdf8', points: [{ t: 0, v: 0 }], min: 0, max: consonantLabels.length - 1, interpolation: 'linear' },
        { id: 'coda', name: labels.coda, group: 'edit', color: '#0ea5e9', points: [{ t: 0, v: 0 }], min: 0, max: VOWEL_CODA_LIST.length - 1, interpolation: 'linear' },
    ];
};

const DEFAULT_TRACT_EQ_BANDS: EQBand[] = [
    { id: 1, type: 'highpass', freq: 80, gain: 0, q: 0.7, on: true },
    { id: 2, type: 'lowshelf', freq: 200, gain: 0, q: 0.7, on: true },
    { id: 3, type: 'peaking', freq: 1500, gain: 0, q: 1.0, on: true },
    { id: 4, type: 'highshelf', freq: 6000, gain: 0, q: 0.7, on: true },
    { id: 5, type: 'lowpass', freq: 15000, gain: 0, q: 0.7, on: true },
];

const DEFAULT_LIVE_TRACT: LiveTractState = { x: 0.5, y: 0.4, lips: 0.7, lipLen: 0.5, throat: 0.5, nasal: 0.2 };

const stripTrackNames = (tracks: AdvTrack[]) =>
    tracks.map(({ name: _name, ...rest }) => rest);

const DEFAULT_TRACT_TRACKS_NO_NAME = stripTrackNames(createDefaultAdvTracks('en'));

const DEFAULT_TRACT_SNAPSHOT = {
    larynxParams: DEFAULT_LARYNX_PARAMS,
    tractSourceType: 'synth',
    tractSourceFileId: '',
    synthWaveform: 'blend',
    synthBlend: DEFAULT_SYNTH_BLEND,
    pulseWidth: 0.5,
    liveTract: DEFAULT_LIVE_TRACT,
    advTracks: DEFAULT_TRACT_TRACKS_NO_NAME,
    manualPitch: 220,
    manualGender: 1.0,
    eqBands: DEFAULT_TRACT_EQ_BANDS,
    simIntensity: 1.0,
    advDuration: 2.0,
    isEditMode: false,
    selectedTrackId: 'pitch',
    selectedVowelConsonant: null as string | null,
    selectedVowelCoda: null as string | null,
    consonantBoostOn: false,
    savedVowelSourceState: null as SavedVowelSourceState | null,
    isVowelPage: false,
};

const AdvancedTractTab: React.FC<AdvancedTractTabProps> = ({ audioContext, files, onAddToRack, isActive, monitorGainValue = 1.0, onSendToStudio, onSendToVocoder, preferredSidebarTab, cellEdit = null, onCellEditReturn, onCellEditCancel, projectHandleRef, onProjectStateChange }) => {
    const { language } = useLanguage();
    const feedback = useAppFeedback();
    const text = ADVANCED_TRACT_TEXT[language];
    const waveBlendLabel = language === 'ko' ? '파형 블렌드' : language === 'ja' ? '波形ブレンド' : 'Wave Blend';
    const waveNoiseOnlyLabel = language === 'ko' ? '노이즈 단독' : language === 'ja' ? 'ノイズのみ' : 'Noise Only';
    const waveMixRatioLabel = language === 'ko' ? '파형 비율' : language === 'ja' ? '波形比率' : 'Wave Ratio';
    const generatedNoiseLabel = language === 'ko' ? '노이즈 프리셋' : language === 'ja' ? 'ノイズプリセット' : 'Noise Preset';
    const pinkNoiseLabel = language === 'ko' ? '핑크 노이즈' : language === 'ja' ? 'ピンクノイズ' : 'Pink Noise';
    const brownNoiseLabel = language === 'ko' ? '브라운 노이즈' : language === 'ja' ? 'ブラウンノイズ' : 'Brown Noise';
    // --- State ---
    const [larynxParams, setLarynxParams] = useState<LarynxParams>({ ...DEFAULT_LARYNX_PARAMS });
    const [tractSourceType, setTractSourceType] = useState('synth');
    const [tractSourceFileId, setTractSourceFileId] = useState("");
    const [synthWaveform, setSynthWaveform] = useState<'blend' | 'noise' | 'sawtooth' | 'sine' | 'square'>('blend');
    const [synthBlend, setSynthBlend] = useState<SynthBlend>({ ...DEFAULT_SYNTH_BLEND });
    const [pulseWidth, setPulseWidth] = useState(0.5);
    const [advDuration, setAdvDuration] = useState(2.0);
    const [fadeOutDuration] = useState(0.1);
    const [isAdvPlaying, setIsAdvPlaying] = useState(false);
    const [isPaused, setIsPaused] = useState(false);
    const [playHeadPos, setPlayheadPos] = useState(0);
    const [liveTract, setLiveTract] = useState<LiveTractState>({ x: 0.5, y: 0.4, lips: 0.7, lipLen: 0.5, throat: 0.5, nasal: 0.2 });
    const [manualPitch, setManualPitch] = useState(220);
    const [selectedVowelConsonant, setSelectedVowelConsonant] = useState<string | null>(null);
    const [selectedVowelCoda, setSelectedVowelCoda] = useState<string | null>(null);
    const [manualGender, setManualGender] = useState(1.0);
    const [isVowelPreviewPlaying, setIsVowelPreviewPlaying] = useState(false);
    const [simIndex, setSimIndex] = useState(1);
    const [simIntensity, setSimIntensity] = useState(1.0);
    const [consonantBoostOn, setConsonantBoostOn] = useState(false);

    const [isEditMode, setIsEditMode] = useState(false);
    const [selectedTrackId, setSelectedTrackId] = useState('pitch');

    const [sidebarWidth, setSidebarWidth] = useState(420);
    // Phones: the drawing and the settings stack instead of sharing a row (the 420 px sidebar left
    // the drawing no room); the tab scrolls.
    const [isNarrow, setIsNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches);
    useEffect(() => {
        const mq = window.matchMedia('(max-width: 767px)');
        const on = () => setIsNarrow(mq.matches);
        mq.addEventListener('change', on);
        return () => mq.removeEventListener('change', on);
    }, []);
    const [isResizing, setIsResizing] = useState(false);
    const [previewBuffer, setPreviewBuffer] = useState<AudioBuffer | null>(null);
    const [sidebarTab, setSidebarTab] = useState<'settings' | 'eq'>('settings');
    const [isTimelineOpen, setIsTimelineOpen] = useState(true);
    const [autoExtendAdvDuration, setAutoExtendAdvDuration] = useState(false);
    const [showAnalyzer, setShowAnalyzer] = useState(false);
    const [customConsonantProfiles, setCustomConsonantProfiles] = useState<CustomConsonantProfile[]>([]);
    const [savedVowelSourceState, setSavedVowelSourceState] = useState<SavedVowelSourceState | null>(null);

    const [showSpectrogram, setShowSpectrogram] = useState(false);
    const [pitchFileId, setPitchFileId] = useState("");
    const [pitchSensitivity, setPitchSensitivity] = useState(0.5);
    const [ghostTracks, setGhostTracks] = useState<AdvTrack[] | null>(null);
    const [showGhost, setShowGhost] = useState(true);
    const spectrogramCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const tractStateInputRef = useRef<HTMLInputElement | null>(null);
    // The former 'Tract Sim' and 'Tract C/V' tabs are now two views of this one tab.
    const [isVowelPage, setIsVowelPage] = useState(preferredSidebarTab === 'vowel');

    const [eqBands, setEqBands] = useState<EQBand[]>(() => DEFAULT_TRACT_EQ_BANDS.map(b => ({ ...b })));
    const normalizedSynthBlend = normalizeSynthBlend(synthBlend);
    const vowelConsonantLabels = useMemo(() => {
        const labels = [...VOWEL_CONSONANT_LIST] as string[];
        const seen = new Set(labels);
        customConsonantProfiles.forEach((item) => {
            const name = (item?.name || '').trim();
            if (!name || seen.has(name)) return;
            seen.add(name);
            labels.push(name);
        });
        return labels;
    }, [customConsonantProfiles]);
    const customConsonantNoiseBuffers = useMemo(() => {
        const map: Record<string, AudioBuffer> = {};
        customConsonantProfiles.forEach(item => {
            const name = (item?.name || '').trim();
            if (!name || !item.customNoiseBuffer) return;
            map[name] = item.customNoiseBuffer;
        });
        return map;
    }, [customConsonantProfiles]);

    const [advTracks, setAdvTracks] = useState<AdvTrack[]>(() => createDefaultAdvTracks(language));

    // Easy-mode cell editing: the cell's vowel tracks replace the timeline (the user's own timeline
    // is put aside and restored), and playback renders through the easy-mode engine.
    const [cellLevel, setCellLevel] = useState(0);
    const [cellDetailsOpen, setCellDetailsOpen] = useState(false);
    const [cellTiming, setCellTiming] = useState<{ durationSec: number; vowelStartSec: number } | null>(null);
    const stashedTimelineRef = useRef<{ tracks: AdvTrack[]; duration: number; undo: any[]; redo: any[] } | null>(null);
    const cellTracks = useMemo(() => cellEdit ? advTracks.filter(t => CELL_TRACT_TRACKS.has(t.id)) : advTracks, [cellEdit, advTracks]);
    const setCellTracks: React.Dispatch<React.SetStateAction<AdvTrack[]>> = useCallback(next => {
        setAdvTracks(prev => {
            if (!cellEdit) return typeof next === 'function' ? next(prev) : next;
            const shown = prev.filter(t => CELL_TRACT_TRACKS.has(t.id));
            const edited = typeof next === 'function' ? next(shown) : next;
            const byId = new Map(edited.map(t => [t.id, t]));
            return prev.map(t => byId.get(t.id) ?? t);
        });
    }, [cellEdit]);

    // Open (a new token) or close a cell: load its tracks on the cell's own length, or restore.
    const cellToken = cellEdit?.token ?? null;
    useEffect(() => {
        if (!cellEdit) {
            const stash = stashedTimelineRef.current;
            if (stash) {
                setAdvTracks(stash.tracks);
                setAdvDuration(stash.duration);
                setUndoStack(stash.undo);
                setRedoStack(stash.redo);
                stashedTimelineRef.current = null;
            }
            setCellTiming(null);
            lastRenderedRef.current = null;
            stopCellLive();
            return;
        }
        if (!stashedTimelineRef.current) stashedTimelineRef.current = { tracks: advTracks, duration: advDuration, undo: undoStack, redo: redoStack };
        // Each opened cell starts with an empty history (undo stays inside this cell).
        setUndoStack([]);
        setRedoStack([]);
        setIsVowelPage(false);
        const r = cellEdit.render(cellEdit.tract, cellEdit.level);
        const durationSec = r.samples.length / r.sampleRate;
        setCellLevel(cellEdit.level);
        setCellTiming({ durationSec, vowelStartSec: r.vowelStartSec });
        setAdvDuration(durationSec);
        setAdvTracks(fromCellTract(cellEdit.tract, createDefaultAdvTracks(language), durationSec, r.vowelStartSec));
        // The articulators start where the tracks start.
        const start = cellTractAt(cellEdit.tract, -r.vowelStartSec * 1000);
        setLiveTract({ ...start.shape });
        setManualGender(start.gender);
        setSelectedTrackId('tongueX');
        setPlayheadPos(0);
        simPauseOffsetRef.current = 0;
        lastRenderedRef.current = null;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cellToken]);

    /** Syncs an interactive tract/gender edit into `advTracks` when editing an easy-mode cell (flat tracks update whole-cell; multi-key tracks update at playhead). */
    const syncCellTractFromLive = useCallback((tract: LiveTractState, gender: number) => {
        if (cellEdit?.target !== 'cell' || isAdvPlaying) return;
        const value: Record<string, number> = {
            tongueX: tract.x,
            tongueY: tract.y,
            lips: tract.lips,
            lipLen: tract.lipLen,
            throat: tract.throat,
            nasal: tract.nasal,
            gender,
        };
        const t = playHeadPos;
        setAdvTracks(prev => {
            let changed = false;
            const next = prev.map(tr => {
                if (!(tr.id in value)) return tr;
                const v = value[tr.id];
                const isFlat = tr.points.length <= 2 && tr.points.every(p => Math.abs(p.v - tr.points[0].v) < 1e-4);
                if (isFlat) {
                    if (tr.points.length === 2 && Math.abs(tr.points[0].v - v) < 1e-5 && Math.abs(tr.points[1].v - v) < 1e-5) return tr;
                    changed = true;
                    return { ...tr, points: [{ t: 0, v }, { t: 1, v }] };
                }
                changed = true;
                return {
                    ...tr,
                    points: [...tr.points.filter(p => Math.abs(p.t - t) > 0.005), { t, v }].sort((a, b) => a.t - b.t),
                };
            });
            return changed ? next : prev;
        });
    }, [cellEdit, isAdvPlaying, playHeadPos]);

    // A bank vowel is one shape (a shape that moved over time would differ at every VC / VV join):
    // it is set with the articulators and presets, and the tracks follow it as flat lines.
    useEffect(() => {
        if (cellEdit?.target !== 'vowel' || isAdvPlaying) return;
        const value: Record<string, number> = { tongueX: liveTract.x, tongueY: liveTract.y, lips: liveTract.lips, lipLen: liveTract.lipLen, throat: liveTract.throat, nasal: liveTract.nasal, gender: manualGender };
        setAdvTracks(prev => {
            let changed = false;
            const next = prev.map(t => {
                if (!(t.id in value)) return t;
                const v = value[t.id];
                if (t.points.length === 2 && t.points[0].v === v && t.points[1].v === v) return t;
                changed = true;
                return { ...t, points: [{ t: 0, v }, { t: 1, v }] };
            });
            return changed ? next : prev;
        });
    }, [cellEdit, isAdvPlaying, liveTract, manualGender]);

    /** A new vowel strength can change the consonant's length, so the vowel moves: keep the keys on it. */
    const changeCellLevel = (level: number) => {
        if (!cellEdit || !cellTiming) return;
        const tract = toCellTract(advTracks, advDuration, cellTiming.vowelStartSec);
        const r = cellEdit.render(tract, level);
        const durationSec = r.samples.length / r.sampleRate;
        setCellLevel(level);
        setCellTiming({ durationSec, vowelStartSec: r.vowelStartSec });
        setAdvDuration(durationSec);
        setAdvTracks(prev => fromCellTract(tract, prev, durationSec, r.vowelStartSec));
    };

    const cellLockedHint = language === 'ko' ? '간편 모드 칸 편집 중에는 바꿀 수 없음' : language === 'ja' ? '簡単モードのマス編集中は変更できません' : 'locked while editing an easy-mode cell';

    const returnCell = () => {
        if (!cellEdit || !cellTiming) return;
        onCellEditReturn?.(toCellTract(advTracks, advDuration, cellTiming.vowelStartSec), cellLevel);
    };

    const getValueAtTime = useCallback((trackId: string, t: number, tracks: AdvTrack[] = advTracks) => {
        const track = tracks.find(tr => tr.id === trackId);
        return track ? sampleKeyframeTrack(track, t) : 0;
    }, [advTracks]);

    useEffect(() => {
        setAdvTracks(prev => {
            const consonantMax = Math.max(0, vowelConsonantLabels.length - 1);
            let changed = false;
            const next = prev.map(track => {
                if (track.id !== 'consonant') return track;
                let pointsChanged = false;
                const points = track.points.map(point => {
                    const clamped = Math.max(0, Math.min(consonantMax, point.v));
                    if (clamped !== point.v) pointsChanged = true;
                    return pointsChanged ? { ...point, v: clamped } : point;
                });
                if (track.max === consonantMax && !pointsChanged) return track;
                changed = true;
                return {
                    ...track,
                    max: consonantMax,
                    points: pointsChanged ? points : track.points,
                };
            });
            return changed ? next : prev;
        });
    }, [vowelConsonantLabels]);

    const [undoStack, setUndoStack] = useState<any[]>([]);
    const [redoStack, setRedoStack] = useState<any[]>([]);

    const isAdvPlayingRef = useRef(false);
    const liveAudioRef = useRef<any>(null);
    const animRef = useRef<number | null>(null);
    const lastRenderedRef = useRef<AudioBuffer | null>(null);
    // One noise seed per session: the debounced preview, playback and saved file share the same noise.
    const [tractSeed] = useState(randomSeed);
    const simStartTimeRef = useRef(0);
    const simPauseOffsetRef = useRef(0);
    const simPlaySourceRef = useRef<AudioBufferSourceNode | null>(null);
    const previewDebounceRef = useRef<number | null>(null);

    const applyVowelPreset = (v: keyof typeof TRACT_VOWEL_PRESETS) => {
        // Shared with the easy-mode engine, whose vowels start from these shapes.
        const presets = TRACT_VOWEL_PRESETS;
        const p = presets[v];
        const nextTract = { ...liveTract, ...p };
        setLiveTract(nextTract);
        syncCellTractFromLive(nextTract, manualGender);
        // During a cell / bank-vowel edit, a preset plays briefly through the easy-mode engine.
        if (cellEdit) {
            cellLiveRef.current.active = true;
            window.setTimeout(() => stopCellLive(), 700);
        }
        updateLiveAudio(p.x, p.y, p.lips, p.throat, p.lipLen, p.nasal, manualPitch, manualGender);
        commitChange(`${v} 모음 프리셋 적용`);
    };

    const handleAnalyzerApply = (data: { tongueX?: any[], tongueY?: any[], lips?: any[], lipLen?: any[], throat?: any[], nasal?: any[] }) => {
        const commonProps = { interpolation: 'curve' as const };
        const newTracks = advTracks.map(t => {
            if (t.id === 'tongueX' && data.tongueX) return { ...t, points: data.tongueX, ...commonProps };
            if (t.id === 'tongueY' && data.tongueY) return { ...t, points: data.tongueY, ...commonProps };
            if (t.id === 'lips' && data.lips) return { ...t, points: data.lips, ...commonProps };
            if (t.id === 'lipLen' && data.lipLen) return { ...t, points: data.lipLen, ...commonProps };
            if (t.id === 'throat' && data.throat) return { ...t, points: data.throat, ...commonProps };
            if (t.id === 'nasal' && data.nasal) return { ...t, points: data.nasal, ...commonProps };
            return t;
        });
        setAdvTracks(newTracks);
        setGhostTracks(newTracks);
        setShowGhost(true);
        commitChange('포먼트 분석 적용');
    };

    const handlePitchExtraction = () => {
        if (!pitchFileId) return;
        const f = files.find(f => f.id === pitchFileId);
        if (!f) return;
        const pts = AudioUtils.detectPitch(f.buffer, pitchSensitivity);
        const dur = advDuration;
        const normalizedPts = pts.map(p => ({ t: Math.min(1, p.t / dur), v: p.v })).filter(p => p.t <= 1);
        setAdvTracks(prev => prev.map(t => {
            if (t.id === 'pitch') return { ...t, points: normalizedPts, interpolation: 'curve' };
            return t;
        }));
        commitChange('피치 추출 적용');
    };

    useEffect(() => {
        if (!showSpectrogram || !tractSourceFileId) {
            spectrogramCanvasRef.current = null;
            return;
        }
        const f = files.find(f => f.id === tractSourceFileId);
        if (f && f.buffer) {
            const width = 1000;
            const height = 180;
            const data = AudioUtils.computeSpectrogram(f.buffer, width, height);
            if (data) {
                const cvs = document.createElement('canvas');
                cvs.width = width;
                cvs.height = height;
                const ctx = cvs.getContext('2d');
                if (ctx) {
                    const imgData = new ImageData(data, width, height);
                    ctx.putImageData(imgData, 0, 0);
                    spectrogramCanvasRef.current = cvs;
                }
            }
        }
    }, [showSpectrogram, tractSourceFileId, files]);

    useEffect(() => { isAdvPlayingRef.current = isAdvPlaying; }, [isAdvPlaying]);

    useEffect(() => {
        if (liveAudioRef.current && audioContext) {
            const now = audioContext.currentTime;
            const { f1, f2, f3 } = liveAudioRef.current;
            if (f1) f1.gain.setTargetAtTime(12 * simIntensity, now, 0.02);
            if (f2) f2.gain.setTargetAtTime(12 * simIntensity, now, 0.02);
            if (f3) f3.gain.setTargetAtTime(10 * simIntensity, now, 0.02);
        }
    }, [simIntensity, audioContext]);

    const localizeTracks = useCallback((tracks: AdvTrack[]) => {
        const labels = ADVANCED_TRACT_TRACK_NAMES[language];
        return tracks.map(track => ({
            ...track,
            name: labels[track.id as AdvancedTrackNameKey] ?? track.name,
        }));
    }, [language]);

    useEffect(() => {
        setAdvTracks(prev => localizeTracks(prev));
        setGhostTracks(prev => prev ? localizeTracks(prev) : null);
    }, [language, localizeTracks]);

    const getCurrentState = useCallback(() => ({
        larynxParams, tractSourceType, tractSourceFileId, synthWaveform, synthBlend, pulseWidth, liveTract, advTracks, manualPitch, manualGender, eqBands, simIntensity, advDuration,
        isEditMode, selectedTrackId, playHeadPos,
        selectedVowelConsonant, selectedVowelCoda,
        consonantBoostOn,
        savedVowelSourceState,
    }), [larynxParams, tractSourceType, tractSourceFileId, synthWaveform, synthBlend, pulseWidth, liveTract, advTracks, manualPitch, manualGender, eqBands, simIntensity, advDuration, isEditMode, selectedTrackId, playHeadPos, selectedVowelConsonant, selectedVowelCoda, consonantBoostOn, savedVowelSourceState]);

    const commitChange = useCallback((label: string = 'Update') => {
        const state = getCurrentState();
        setUndoStack(prev => [...prev.slice(-19), state]);
        setRedoStack([]);
    }, [getCurrentState]);

    const restoreState = useCallback((state: any) => {
        const restoredWaveform = (typeof state.synthWaveform === 'string' && ['blend', 'noise', 'sawtooth', 'sine', 'square'].includes(state.synthWaveform))
            ? state.synthWaveform
            : 'blend';
        const nextLarynx = { ...DEFAULT_LARYNX_PARAMS, ...(state.larynxParams ?? {}) };
        const nextBlend = normalizeSynthBlend(
            state.synthBlend
                ? state.synthBlend
                : (restoredWaveform === 'sawtooth' || restoredWaveform === 'sine' || restoredWaveform === 'square' || restoredWaveform === 'noise'
                    ? getBlendForWaveform(restoredWaveform, DEFAULT_SYNTH_BLEND)
                    : DEFAULT_SYNTH_BLEND)
        );

        setLarynxParams(nextLarynx);
        setTractSourceType(state.tractSourceType);
        setTractSourceFileId(state.tractSourceFileId);
        setSynthWaveform(restoredWaveform as 'blend' | 'noise' | 'sawtooth' | 'sine' | 'square');
        setSynthBlend(nextBlend);
        setPulseWidth(state.pulseWidth);
        setLiveTract(state.liveTract);
        setAdvTracks(localizeTracks(state.advTracks));
        setManualPitch(state.manualPitch || 220); setManualGender(state.manualGender || 1.0); if (state.eqBands) setEqBands(state.eqBands);
        if (typeof state.selectedVowelConsonant === 'string' || state.selectedVowelConsonant === null) {
            setSelectedVowelConsonant(state.selectedVowelConsonant ?? null);
        }
        if (typeof state.selectedVowelCoda === 'string' || state.selectedVowelCoda === null) {
            setSelectedVowelCoda(state.selectedVowelCoda ?? null);
        }
        setSimIntensity(state.simIntensity !== undefined ? state.simIntensity : 1.0);
        setConsonantBoostOn(state.consonantBoostOn !== undefined ? state.consonantBoostOn : false);
        if (state.savedVowelSourceState && typeof state.savedVowelSourceState === 'object') {
            setSavedVowelSourceState(state.savedVowelSourceState as SavedVowelSourceState);
        } else {
            setSavedVowelSourceState(null);
        }
        setAdvDuration(state.advDuration !== undefined ? state.advDuration : 2.0);
        if (typeof state.isEditMode === 'boolean') setIsEditMode(state.isEditMode);
        if (typeof state.selectedTrackId === 'string') setSelectedTrackId(state.selectedTrackId);
        const restoredPlayhead = typeof state.playHeadPos === 'number' ? state.playHeadPos : playHeadPos;
        setPlayheadPos(restoredPlayhead);
        simPauseOffsetRef.current = restoredPlayhead * (state.advDuration !== undefined ? state.advDuration : advDuration);
    }, [localizeTracks, playHeadPos, advDuration]);

    const [importSeq, setImportSeq] = useState(0);
    const didMountRef = useRef(false);
    const lastImportSeqRef = useRef(0);
    const lastNotifiedSigRef = useRef('');

    const ownProjectTracks = stashedTimelineRef.current ? stashedTimelineRef.current.tracks : advTracks;
    const ownProjectDuration = stashedTimelineRef.current ? stashedTimelineRef.current.duration : advDuration;

    const projectSnapshot = useMemo(() => ({
        larynxParams,
        tractSourceType,
        tractSourceFileId,
        synthWaveform,
        synthBlend,
        pulseWidth,
        liveTract,
        advTracks: stripTrackNames(ownProjectTracks),
        manualPitch,
        manualGender,
        eqBands,
        simIntensity,
        advDuration: ownProjectDuration,
        isEditMode,
        selectedTrackId,
        selectedVowelConsonant,
        selectedVowelCoda,
        consonantBoostOn,
        savedVowelSourceState,
        isVowelPage,
    }), [
        larynxParams, tractSourceType, tractSourceFileId, synthWaveform, synthBlend,
        pulseWidth, liveTract, ownProjectTracks, manualPitch, manualGender, eqBands,
        simIntensity, ownProjectDuration, isEditMode, selectedTrackId,
        selectedVowelConsonant, selectedVowelCoda, consonantBoostOn, savedVowelSourceState, isVowelPage,
    ]);

    useEffect(() => {
        const sig = JSON.stringify(projectSnapshot);
        if (!didMountRef.current) {
            didMountRef.current = true;
            lastNotifiedSigRef.current = sig;
            return;
        }
        if (importSeq !== lastImportSeqRef.current) {
            lastImportSeqRef.current = importSeq;
            lastNotifiedSigRef.current = sig;
            return;
        }
        if (!cellEdit && sig !== lastNotifiedSigRef.current) {
            lastNotifiedSigRef.current = sig;
            onProjectStateChange?.();
        }
    }, [projectSnapshot, importSeq, cellEdit, onProjectStateChange]);

    const applyProjectSnapshot = useCallback((raw: Record<string, unknown> | null | undefined) => {
        stashedTimelineRef.current = null;
        const s = isPlainObject(raw) ? raw : {};
        const num = (v: unknown, fb: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fb);
        const defaultTracks = createDefaultAdvTracks(language);
        const incomingTracks = Array.isArray(s.advTracks)
            ? s.advTracks.filter((t): t is AdvTrack => isPlainObject(t) && typeof t.id === 'string' && Array.isArray(t.points))
            : null;
        const incomingEq = Array.isArray(s.eqBands)
            ? s.eqBands.filter((b): b is EQBand => isPlainObject(b) && typeof b.id === 'number' && typeof b.type === 'string' && typeof b.freq === 'number' && typeof b.gain === 'number' && typeof b.q === 'number' && typeof b.on === 'boolean').map(b => ({ ...b }))
            : null;
        const incomingLive = isPlainObject(s.liveTract)
            ? {
                x: num(s.liveTract.x, DEFAULT_LIVE_TRACT.x),
                y: num(s.liveTract.y, DEFAULT_LIVE_TRACT.y),
                lips: num(s.liveTract.lips, DEFAULT_LIVE_TRACT.lips),
                lipLen: num(s.liveTract.lipLen, DEFAULT_LIVE_TRACT.lipLen),
                throat: num(s.liveTract.throat, DEFAULT_LIVE_TRACT.throat),
                nasal: num(s.liveTract.nasal, DEFAULT_LIVE_TRACT.nasal),
            }
            : { ...DEFAULT_LIVE_TRACT };
        restoreState({
            larynxParams: isPlainObject(s.larynxParams) ? { ...DEFAULT_LARYNX_PARAMS, ...s.larynxParams } : { ...DEFAULT_LARYNX_PARAMS },
            tractSourceType: typeof s.tractSourceType === 'string' ? s.tractSourceType : 'synth',
            tractSourceFileId: typeof s.tractSourceFileId === 'string' ? s.tractSourceFileId : '',
            synthWaveform: typeof s.synthWaveform === 'string' ? s.synthWaveform : 'blend',
            synthBlend: isPlainObject(s.synthBlend) ? s.synthBlend : { ...DEFAULT_SYNTH_BLEND },
            pulseWidth: num(s.pulseWidth, 0.5),
            liveTract: incomingLive,
            advTracks: incomingTracks && incomingTracks.length > 0 ? incomingTracks : defaultTracks,
            manualPitch: num(s.manualPitch, 220),
            manualGender: num(s.manualGender, 1.0),
            eqBands: incomingEq && incomingEq.length > 0 ? incomingEq : DEFAULT_TRACT_EQ_BANDS.map(b => ({ ...b })),
            simIntensity: num(s.simIntensity, 1.0),
            advDuration: num(s.advDuration, 2.0),
            isEditMode: typeof s.isEditMode === 'boolean' ? s.isEditMode : false,
            selectedTrackId: typeof s.selectedTrackId === 'string' ? s.selectedTrackId : 'pitch',
            playHeadPos: 0,
            selectedVowelConsonant: typeof s.selectedVowelConsonant === 'string' ? s.selectedVowelConsonant : null,
            selectedVowelCoda: typeof s.selectedVowelCoda === 'string' ? s.selectedVowelCoda : null,
            consonantBoostOn: typeof s.consonantBoostOn === 'boolean' ? s.consonantBoostOn : false,
            savedVowelSourceState: isPlainObject(s.savedVowelSourceState) ? s.savedVowelSourceState : null,
        });
        setIsVowelPage(typeof s.isVowelPage === 'boolean' ? s.isVowelPage : false);
        setUndoStack([]);
        setRedoStack([]);
        setImportSeq(seq => seq + 1);
    }, [language, restoreState]);

    useEffect(() => {
        if (!projectHandleRef) return;
        projectHandleRef.current = {
            exportState: () => {
                if (jsonEqual(projectSnapshot, DEFAULT_TRACT_SNAPSHOT)) return null;
                return {
                    ...projectSnapshot,
                    advTracks: ownProjectTracks,
                };
            },
            importState: applyProjectSnapshot,
        };
        return () => {
            if (projectHandleRef) projectHandleRef.current = null;
        };
    }, [projectHandleRef, projectSnapshot, ownProjectTracks, applyProjectSnapshot]);

    const simStateSaveLabel = language === 'ko' ? '성도 상태 저장' : language === 'ja' ? '声道状態を保存' : 'Save Sim State';
    const simStateLoadLabel = language === 'ko' ? '성도 상태 불러오기' : language === 'ja' ? '声道状態を読み込み' : 'Load Sim State';
    const simStateSectionTitle = language === 'ko' ? '성도 상태 프리셋' : language === 'ja' ? '声道状態プリセット' : 'Sim State Preset';
    const simStateImportError = language === 'ko' ? '성도 상태 파일을 불러오지 못했습니다.' : language === 'ja' ? '声道状態ファイルの読み込みに失敗しました。' : 'Failed to load sim state file.';
    const simStateInvalidFile = language === 'ko' ? '유효한 성도 상태 파일이 아닙니다.' : language === 'ja' ? '有効な声道状態ファイルではありません。' : 'Invalid sim state file.';

    const handleExportSimState = useCallback(() => {
        const payload = {
            kind: 'otonashi-tract-state',
            version: '1.0',
            exportedAt: new Date().toISOString(),
            simState: getCurrentState(),
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `otonashi_tract_state_${Date.now()}.json`;
        link.click();
        URL.revokeObjectURL(url);
    }, [getCurrentState]);

    const handleImportSimState = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        try {
            const raw = JSON.parse(await file.text());
            const incoming = raw?.simState ?? raw?.tractState ?? raw;

            if (!incoming || typeof incoming !== 'object') {
                feedback.toast(simStateInvalidFile, 'error');
                return;
            }

            const current = getCurrentState();
            const merged = {
                ...current,
                ...incoming,
                larynxParams: incoming.larynxParams ? { ...current.larynxParams, ...incoming.larynxParams } : current.larynxParams,
                liveTract: incoming.liveTract ? { ...current.liveTract, ...incoming.liveTract } : current.liveTract,
                advTracks: Array.isArray(incoming.advTracks) ? incoming.advTracks : current.advTracks,
                eqBands: Array.isArray(incoming.eqBands) ? incoming.eqBands : current.eqBands,
                isEditMode: typeof incoming.isEditMode === 'boolean' ? incoming.isEditMode : current.isEditMode,
                selectedTrackId: typeof incoming.selectedTrackId === 'string' ? incoming.selectedTrackId : current.selectedTrackId,
                playHeadPos: typeof incoming.playHeadPos === 'number' ? incoming.playHeadPos : current.playHeadPos,
            };

            commitChange('Import sim state');
            restoreState(merged);
        } catch {
            feedback.toast(simStateImportError, 'error');
        } finally {
            e.target.value = '';
        }
    }, [getCurrentState, commitChange, restoreState, simStateImportError, simStateInvalidFile, feedback]);

    const handleUndo = useCallback(() => {
        if (undoStack.length === 0) return;
        const currentState = getCurrentState();
        const prevState = undoStack[undoStack.length - 1];
        setRedoStack(prev => [...prev, currentState]);
        setUndoStack(prev => prev.slice(0, -1));
        restoreState(prevState);
    }, [undoStack, getCurrentState, restoreState]);

    const handleRedo = useCallback(() => {
        if (redoStack.length === 0) return;
        const currentState = getCurrentState();
        const nextState = redoStack[redoStack.length - 1];
        setUndoStack(prev => [...prev, currentState]);
        setRedoStack(prev => prev.slice(0, -1));
        restoreState(nextState);
    }, [redoStack, getCurrentState, restoreState]);

    const isSimpleConstantTrack = useCallback((track: AdvTrack) => {
        const pts = [...track.points].sort((a, b) => a.t - b.t);
        if (pts.length === 0) return true;
        if (pts.length === 1) return true;
        if (pts.length !== 2) return false;
        const [p0, p1] = pts;
        const eps = 0.0005;
        if (Math.abs(p0.t) > eps || Math.abs(p1.t - 1) > eps) return false;
        return Math.abs(p0.v - p1.v) <= 0.001;
    }, []);

    const syncPitchTrackIfDefault = useCallback((nextPitch: number) => {
        setAdvTracks(prev => {
            const track = prev.find(tr => tr.id === 'pitch');
            if (!track) return prev;
            if (!isSimpleConstantTrack(track)) return prev;
            const nextPoints = [{ t: 0, v: nextPitch }, { t: 1, v: nextPitch }];
            return prev.map(tr => (tr.id === 'pitch' ? { ...tr, points: nextPoints } : tr));
        });
    }, [isSimpleConstantTrack]);

    const handleManualPitchChange = useCallback((value: React.SetStateAction<number>) => {
        setManualPitch(prev => {
            const next = typeof value === 'function' ? value(prev) : value;
            syncPitchTrackIfDefault(next);
            return next;
        });
    }, [syncPitchTrackIfDefault]);

    const blendTract = useCallback((base: LiveTractState, overlay: ConsonantTractOverlay, weight: number): LiveTractState => {
        if (!overlay || weight <= 0) return base;
        const w = Math.max(0, Math.min(1, weight));
        const lerp = (a: number, b: number) => a + (b - a) * w;
        return {
            x: overlay.x !== undefined ? lerp(base.x, overlay.x) : base.x,
            y: overlay.y !== undefined ? lerp(base.y, overlay.y) : base.y,
            lips: overlay.lips !== undefined ? lerp(base.lips, overlay.lips) : base.lips,
            lipLen: overlay.lipLen !== undefined ? lerp(base.lipLen, overlay.lipLen) : base.lipLen,
            throat: overlay.throat !== undefined ? lerp(base.throat, overlay.throat) : base.throat,
            nasal: overlay.nasal !== undefined ? lerp(base.nasal, overlay.nasal) : base.nasal,
        };
    }, []);

    const resolveConsonantOverlay = useCallback((t: number) => {
        const consonantValue = getValueAtTime('consonant', t);
        const codaValue = getValueAtTime('coda', t);
        const consonantIdx = Math.round(consonantValue);
        const codaIdx = Math.round(codaValue);
        const consonantName = vowelConsonantLabels[Math.max(0, Math.min(consonantIdx, vowelConsonantLabels.length - 1))];
        const codaName = VOWEL_CODA_LIST[Math.max(0, Math.min(codaIdx, VOWEL_CODA_LIST.length - 1))];

        let overlay: ConsonantTractOverlay | null = null;
        let weight = 0;
        if (consonantName !== '(none)' && consonantIdx > 0) {
            overlay = CONSONANT_TRACT_PRESETS[consonantName] || null;
            weight = consonantIdx > 0 ? Math.max(0, Math.min(1, consonantValue / consonantIdx)) : 0;
        } else if (codaName !== '(none)' && codaIdx > 0) {
            overlay = CONSONANT_TRACT_PRESETS[codaName] || null;
            weight = codaIdx > 0 ? Math.max(0, Math.min(1, codaValue / codaIdx)) : 0;
            if (overlay?.strength !== undefined) {
                overlay = { ...overlay, strength: overlay.strength * 0.75 };
            }
        }

        const strength = overlay ? Math.max(0, Math.min(1, weight * (overlay.strength ?? 0.7))) : 0;
        return { consonantName, codaName, overlay, strength };
    }, [getValueAtTime, vowelConsonantLabels]);

    const syncVisualsToTime = useCallback((t: number) => {
        const baseTract: LiveTractState = {
            x: getValueAtTime('tongueX', t),
            y: getValueAtTime('tongueY', t),
            lips: getValueAtTime('lips', t),
            lipLen: getValueAtTime('lipLen', t),
            throat: getValueAtTime('throat', t),
            nasal: getValueAtTime('nasal', t),
        };
        setManualPitch(getValueAtTime('pitch', t));
        setManualGender(getValueAtTime('gender', t));
        const { consonantName, codaName, overlay, strength } = resolveConsonantOverlay(t);
        setSelectedVowelConsonant(consonantName === '(none)' ? null : consonantName);
        setSelectedVowelCoda(codaName === '(none)' ? null : codaName);

        if (overlay && strength > 0.001) {
            setLiveTract(blendTract(baseTract, overlay, strength));
        } else {
            setLiveTract(baseTract);
        }
    }, [blendTract, getValueAtTime, resolveConsonantOverlay]);

    // Live sound during a cell / bank-vowel edit: a short looping steady vowel rendered by the
    // easy-mode engine for the dragged shape, re-rendered ~every 30 ms and crossfaded in.
    const cellEditRef = useRef(cellEdit);
    cellEditRef.current = cellEdit;
    const cellLevelRef = useRef(cellLevel);
    cellLevelRef.current = cellLevel;
    const cellLiveRef = useRef<{ active: boolean; timer: number | null; shape: LiveTractState | null; gender: number; source: AudioBufferSourceNode | null; gain: GainNode | null }>({ active: false, timer: null, shape: null, gender: 1, source: null, gain: null });
    const swapCellLive = useCallback(() => {
        const live = cellLiveRef.current;
        live.timer = null;
        const edit = cellEditRef.current;
        if (!live.active || !live.shape || !edit || !audioContext) return;
        const r = edit.live(live.shape, live.gender, cellLevelRef.current);
        const buffer = audioContext.createBuffer(1, Math.max(1, r.samples.length), r.sampleRate);
        buffer.copyToChannel(r.samples, 0);
        const now = audioContext.currentTime;
        const src = audioContext.createBufferSource();
        src.buffer = buffer;
        src.loop = true;
        const g = audioContext.createGain();
        g.gain.setValueAtTime(0, now);
        g.gain.linearRampToValueAtTime(monitorGainValue, now + 0.025);
        src.connect(g).connect(audioContext.destination);
        src.start(now);
        if (live.source && live.gain) {
            const old = live.source;
            live.gain.gain.setValueAtTime(live.gain.gain.value, now);
            live.gain.gain.linearRampToValueAtTime(0, now + 0.025);
            try { old.stop(now + 0.04); } catch { }
        }
        live.source = src;
        live.gain = g;
    }, [audioContext, monitorGainValue]);
    const queueCellLive = useCallback((shape: LiveTractState, gender: number) => {
        const live = cellLiveRef.current;
        live.shape = shape;
        live.gender = gender;
        if (live.timer === null) live.timer = window.setTimeout(swapCellLive, 30);
    }, [swapCellLive]);
    const stopCellLive = useCallback(() => {
        const live = cellLiveRef.current;
        live.active = false;
        if (live.timer !== null) { window.clearTimeout(live.timer); live.timer = null; }
        if (live.source && live.gain && audioContext) {
            const now = audioContext.currentTime;
            live.gain.gain.setValueAtTime(live.gain.gain.value, now);
            live.gain.gain.linearRampToValueAtTime(0, now + 0.04);
            try { live.source.stop(now + 0.05); } catch { }
        }
        live.source = null;
        live.gain = null;
    }, [audioContext]);

    const updateLiveAudio = useCallback((x: number, y: number, l: number, t: number, len: number, n: number, pitch: number, gender: number) => {
        if (cellEditRef.current) {
            queueCellLive({ x, y, lips: l, lipLen: len, throat: t, nasal: n }, gender);
            return;
        }
        if (!liveAudioRef.current || !audioContext) return;
        const now = audioContext.currentTime; const { f1, f2, f3, nasF, sNode, sourceOscillators, nG } = liveAudioRef.current;
        const lF = 1.0 - (len * 0.3); const liF = 0.5 + (l * 0.5);
        let fr1 = (200 + (1 - y) * 600 - (t * 50)) * lF * liF;
        let fr2 = (800 + x * 1400) * lF * liF;
        let fr3 = (2000 + l * 1500) * lF;
        fr1 *= gender; fr2 *= gender; fr3 *= gender;
        if (f1) f1.frequency.setTargetAtTime(Math.max(50, fr1), now, 0.01);
        if (f2) f2.frequency.setTargetAtTime(fr2, now, 0.01);
        if (f3) f3.frequency.setTargetAtTime(fr3, now, 0.01);
        if (nasF) nasF.frequency.setTargetAtTime(Math.max(400, (10000 - (n * 9000)) * gender), now, 0.01);
        if (Array.isArray(sourceOscillators) && sourceOscillators.length > 0) {
            sourceOscillators.forEach((osc: OscillatorNode) => osc.frequency.setTargetAtTime(pitch, now, 0.01));
        } else if (sNode instanceof OscillatorNode) {
            sNode.frequency.setTargetAtTime(pitch, now, 0.01);
        }
        if (nG) nG.gain.setTargetAtTime(getValueAtTime('breath', playHeadPos) * (larynxParams.breathOn ? larynxParams.breathGain : 0) * BREATH_INTENSITY_SCALE, now, 0.01);
    }, [audioContext, getValueAtTime, playHeadPos, larynxParams.breathGain, larynxParams.breathOn, queueCellLive]);

    const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

    const formantToTract = useCallback((f1: number, f2: number, lips: number, lipLen: number, throat: number) => {
        const lF = 1.0 - (lipLen * 0.3);
        const liF = 0.5 + (lips * 0.5);
        const scale = Math.max(0.001, lF * liF);
        const x = (f2 / scale - 800) / 1400;
        const y = 1 - ((f1 / scale + throat * 50 - 200) / 600);
        return { x: clamp01(x), y: clamp01(y) };
    }, []);

    const handleVowelFormantChange = useCallback((f1: number, f2: number) => {
        setLiveTract(prev => {
            const { x, y } = formantToTract(f1, f2, prev.lips, prev.lipLen, prev.throat);
            const next = { ...prev, x, y };
            updateLiveAudio(next.x, next.y, next.lips, next.throat, next.lipLen, next.nasal, manualPitch, manualGender);
            return next;
        });
    }, [formantToTract, manualGender, manualPitch, updateLiveAudio]);

    const recordTtsKeyframes = useCallback((frames: VowelSynthFrame[], totalDurationSec: number) => {
        if (!frames.length || totalDurationSec <= 0) return;
        let targetDuration = advDuration;
        const startOffsetSec = playHeadPos * advDuration;
        const requiredDuration = startOffsetSec + totalDurationSec;
        if (autoExtendAdvDuration && requiredDuration > advDuration) {
            targetDuration = requiredDuration;
            setAdvDuration(requiredDuration);
        }
        const windowSec = targetDuration * (1 - playHeadPos);
        if (windowSec <= 0.001) return;
        const scale = windowSec < totalDurationSec ? windowSec / totalDurationSec : 1;
        let elapsed = 0;

        const newX: { t: number; v: number }[] = [];
        const newY: { t: number; v: number }[] = [];
        const newConsonant: { t: number; v: number }[] = [];
        const newCoda: { t: number; v: number }[] = [];

        frames.forEach(frame => {
            const t = playHeadPos + (elapsed * scale) / targetDuration;
            const lips = getValueAtTime('lips', t);
            const lipLen = getValueAtTime('lipLen', t);
            const throat = getValueAtTime('throat', t);
            const mapped = formantToTract(frame.f1, frame.f2, lips, lipLen, throat);
            newX.push({ t: clamp01(t), v: mapped.x });
            newY.push({ t: clamp01(t), v: mapped.y });
            const consonantIdx = Math.max(0, vowelConsonantLabels.indexOf(frame.consonant ?? '(none)'));
            const codaIdx = Math.max(0, (VOWEL_CODA_LIST as readonly string[]).indexOf(frame.coda ?? '(none)'));
            newConsonant.push({ t: clamp01(t), v: consonantIdx });
            newCoda.push({ t: clamp01(t), v: codaIdx });
            elapsed += frame.durMs / 1000;
        });

        const totalScaled = totalDurationSec * scale;
        const endT = playHeadPos + totalScaled / targetDuration;
        const lastFrame = frames[frames.length - 1];
        if (lastFrame) {
            const lips = getValueAtTime('lips', endT);
            const lipLen = getValueAtTime('lipLen', endT);
            const throat = getValueAtTime('throat', endT);
            const mapped = formantToTract(lastFrame.f1, lastFrame.f2, lips, lipLen, throat);
            newX.push({ t: clamp01(endT), v: mapped.x });
            newY.push({ t: clamp01(endT), v: mapped.y });
            const consonantIdx = Math.max(0, vowelConsonantLabels.indexOf(lastFrame.consonant ?? '(none)'));
            const codaIdx = Math.max(0, (VOWEL_CODA_LIST as readonly string[]).indexOf(lastFrame.coda ?? '(none)'));
            newConsonant.push({ t: clamp01(endT), v: consonantIdx });
            newCoda.push({ t: clamp01(endT), v: codaIdx });
        }

        const mergePoints = (base: { t: number; v: number }[], incoming: { t: number; v: number }[]) => {
            const filtered = base.filter(p => !incoming.some(n => Math.abs(n.t - p.t) < 0.002));
            return [...filtered, ...incoming].sort((a, b) => a.t - b.t);
        };

        setAdvTracks(prev => prev.map(tr => {
            if (tr.id === 'tongueX') return { ...tr, points: mergePoints(tr.points, newX) };
            if (tr.id === 'tongueY') return { ...tr, points: mergePoints(tr.points, newY) };
            if (tr.id === 'consonant') return { ...tr, points: mergePoints(tr.points, newConsonant) };
            if (tr.id === 'coda') return { ...tr, points: mergePoints(tr.points, newCoda) };
            return tr;
        }));

        commitChange('TTS keyframes');
    }, [advDuration, autoExtendAdvDuration, commitChange, formantToTract, getValueAtTime, playHeadPos, vowelConsonantLabels]);

    const startLivePreview = useCallback(() => {
        // While editing an easy-mode cell the live sound comes from the easy-mode engine.
        if (cellEdit) {
            cellLiveRef.current.active = true;
            if (cellLiveRef.current.shape && cellLiveRef.current.timer === null) cellLiveRef.current.timer = window.setTimeout(swapCellLive, 0);
            return;
        }
        if (!audioContext || liveAudioRef.current) return;
        let sNode: any;
        let nNode: any;
        let sourceNode: AudioNode | null = null;
        const sourceNodes: AudioScheduledSourceNode[] = [];
        const sourceOscillators: OscillatorNode[] = [];

        if (tractSourceType === 'file' && tractSourceFileId) {
            const f = files.find(f => f.id === tractSourceFileId);
            if (f?.buffer) {
                sNode = audioContext.createBufferSource(); sNode.buffer = f.buffer; sNode.loop = larynxParams.loopOn;
                sourceNode = sNode;
                sourceNodes.push(sNode);
            }
        }
        if (!sourceNode) {
            const blend = getBlendForWaveform(synthWaveform, synthBlend);
            const blendBus = audioContext.createGain();
            blendBus.gain.value = 1;
            const bufferSize = audioContext.sampleRate * 2;
            (Object.keys(blend) as BlendWave[]).forEach(w => {
                const weight = blend[w];
                if (weight <= 0.0001) return;
                const wg = audioContext.createGain();
                wg.gain.value = weight;
                if (w === 'noise') {
                    const noiseBuffer = createNoiseBuffer(audioContext, bufferSize, larynxParams.noisePreset);
                    const noiseSrc = audioContext.createBufferSource();
                    noiseSrc.buffer = noiseBuffer;
                    noiseSrc.loop = true;
                    noiseSrc.connect(wg);
                    sourceNodes.push(noiseSrc);
                } else {
                    const osc = audioContext.createOscillator();
                    osc.type = w;
                    osc.frequency.value = manualPitch;
                    osc.connect(wg);
                    sourceNodes.push(osc);
                    sourceOscillators.push(osc);
                }
                wg.connect(blendBus);
            });
            sourceNode = blendBus;
            sNode = sourceOscillators[0] ?? sourceNodes[0] ?? null;
        }

        if (larynxParams.noiseSourceType === 'file' && larynxParams.noiseSourceFileId) {
            const f = files.find(f => f.id === larynxParams.noiseSourceFileId);
            if (f?.buffer) { nNode = audioContext.createBufferSource(); nNode.buffer = f.buffer; nNode.loop = larynxParams.loopOn; }
        }
        if (!nNode) {
            const bufferSize = audioContext.sampleRate * 2;
            const noiseBuffer = createNoiseBuffer(audioContext, bufferSize, larynxParams.noisePreset);
            nNode = audioContext.createBufferSource(); nNode.buffer = noiseBuffer; nNode.loop = true;
        }

        const g = audioContext.createGain();
        g.gain.value = 0.1; // Reduced from 0.5 to 0.1 for comfortable listening
        const nG = audioContext.createGain(); nG.gain.value = getValueAtTime('breath', playHeadPos) * (larynxParams.breathOn ? larynxParams.breathGain : 0) * BREATH_INTENSITY_SCALE;

        const f1 = audioContext.createBiquadFilter(); f1.type = 'peaking'; f1.Q.value = 4; f1.gain.value = 12 * simIntensity;
        const f2 = audioContext.createBiquadFilter(); f2.type = 'peaking'; f2.Q.value = 4; f2.gain.value = 12 * simIntensity;
        const f3 = audioContext.createBiquadFilter(); f3.type = 'peaking'; f3.Q.value = 4; f3.gain.value = 10 * simIntensity;
        const nasF = audioContext.createBiquadFilter(); nasF.type = 'lowpass';

        let lastNode: AudioNode = nasF;
        eqBands.forEach(b => {
            if (b.on) {
                const eq = audioContext.createBiquadFilter(); eq.type = b.type; eq.frequency.value = b.freq; eq.gain.value = b.gain; eq.Q.value = b.q;
                lastNode.connect(eq); lastNode = eq;
            }
        });

        sourceNode?.connect(f1);
        nNode.connect(nG); nG.connect(f1);

        // ・罹･・ｨ: 﨑・┣ ・・EQ ・ｰ・・弡・-> ・・ｲｴ Gain (g) -> ・溢・Limiter -> Monitor Gain -> ・､嵓ｼ・､
        const limiter = audioContext.createDynamicsCompressor();
        limiter.threshold.value = -3.0; // ・倣復 嵓ｼ增ｬ ・ｩ・・ｩ
        limiter.ratio.value = 20.0;
        limiter.attack.value = 0.005;
        limiter.release.value = 0.05;

        const monitorNode = audioContext.createGain();
        monitorNode.gain.value = monitorGainValue;

        f1.connect(f2); f2.connect(f3); f3.connect(nasF);
        lastNode.connect(g);
        g.connect(limiter);
        limiter.connect(monitorNode);
        monitorNode.connect(audioContext.destination);

        sourceNodes.forEach(node => node.start());
        nNode.start();
        liveAudioRef.current = { sNode, sourceOscillators, sourceNodes, nNode, nG, f1, f2, f3, nasF };
    }, [audioContext, tractSourceType, tractSourceFileId, files, larynxParams, synthWaveform, synthBlend, manualPitch, eqBands, getValueAtTime, playHeadPos, simIntensity, monitorGainValue, cellEdit, swapCellLive]);

    const stopLivePreview = useCallback(() => {
        stopCellLive();
        if (liveAudioRef.current) {
            try {
                if (Array.isArray(liveAudioRef.current.sourceNodes)) {
                    liveAudioRef.current.sourceNodes.forEach((node: AudioScheduledSourceNode) => {
                        try { node.stop(); } catch { }
                    });
                } else if (liveAudioRef.current.sNode) {
                    liveAudioRef.current.sNode.stop();
                }
                if (liveAudioRef.current.nNode) liveAudioRef.current.nNode.stop();
            } catch (e) { }
            liveAudioRef.current = null;
        }
    }, [stopCellLive]);

    const [controlMode, setControlMode] = useState<'tongue' | 'lips' | 'nasal' | null>(null);

    // Pointer events: the same drag for a mouse and a finger (touch-action is off on the drawing).
    const handleSimulationMouseDown = useCallback((e: React.PointerEvent, mode: 'tongue' | 'lips' | 'nasal') => {
        e.preventDefault();
        setControlMode(mode);
        const rect = e.currentTarget.closest('svg')?.getBoundingClientRect();
        if (!rect) return;
        const update = (ce: any) => {
            const relX = Math.max(0, Math.min(1, (ce.clientX - rect.left) / rect.width));
            const relY = Math.max(0, Math.min(1, 1 - (ce.clientY - rect.top) / rect.height));
            setLiveTract(prev => {
                let n = { ...prev };
                if (mode === 'tongue') { n.x = relX; n.y = relY; }
                else if (mode === 'lips') { n.lipLen = 1 - relX; n.lips = relY; }
                else if (mode === 'nasal') { n.nasal = relY; }
                updateLiveAudio(n.x, n.y, n.lips, n.throat, n.lipLen, n.nasal, manualPitch, manualGender);
                syncCellTractFromLive(n, manualGender);
                return n;
            });
        };
        update(e); startLivePreview();
        const mv = (me: PointerEvent) => update(me);
        const up = () => {
            window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
            stopLivePreview(); setControlMode(null); commitChange(`${mode} 조작`);
        };
        window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
    }, [startLivePreview, stopLivePreview, updateLiveAudio, syncCellTractFromLive, manualPitch, manualGender, commitChange]);

    /** Samples the timeline into the serializable render params (curves, segments) plus the audio it needs. */
    const buildTractRenderInput = useCallback((): { params: TractRenderParams; sources: TractRenderSources } | null => {
        if (!audioContext) return null;
        const getV = (id: string, t: number) => getValueAtTime(id, t);
        const sources: TractRenderSources = { consonantBuffers: customConsonantNoiseBuffers };

        let source: TractSourceSpec;
        if (tractSourceType === 'file' && tractSourceFileId) {
            const f = files.find(f => f.id === tractSourceFileId);
            if (f?.buffer) {
                source = { kind: 'file', loop: larynxParams.loopOn };
                sources.sourceBuffer = f.buffer;
            } else {
                source = { kind: 'sawtooth' };
            }
        } else {
            source = { kind: 'blend', blend: getBlendForWaveform(synthWaveform, synthBlend) };
        }

        const pitchTrack = advTracks.find(t => t.id === 'pitch');
        const pitchCurve = pitchTrack && pitchTrack.points.length > 0
            ? Array.from({ length: 101 }, (_, i) => getValueAtTime('pitch', i / 100))
            : null;

        let noiseFile: TractRenderParams['noiseFile'] = null;
        if (larynxParams.noiseSourceType === 'file' && larynxParams.noiseSourceFileId) {
            const f = files.find(f => f.id === larynxParams.noiseSourceFileId);
            if (f?.buffer) {
                noiseFile = { loop: larynxParams.loopOn };
                sources.noiseBuffer = f.buffer;
            }
        }

        const breathScale = (larynxParams.breathOn ? larynxParams.breathGain : 0) * BREATH_INTENSITY_SCALE;
        const frames: TractFrame[] = Array.from({ length: 61 }, (_, i) => {
            const t = i / 60;
            const baseTract: LiveTractState = {
                x: getV('tongueX', t),
                y: getV('tongueY', t),
                lips: getV('lips', t),
                lipLen: getV('lipLen', t),
                throat: getV('throat', t),
                nasal: getV('nasal', t),
            };
            const tract = consonantBoostOn ? (() => {
                const { overlay, strength } = resolveConsonantOverlay(t);
                return overlay && strength > 0.001 ? blendTract(baseTract, overlay, strength) : baseTract;
            })() : baseTract;
            return { tract, gender: getV('gender', t), breath: getV('breath', t) * breathScale, gain: getValueAtTime('gain', t) };
        });

        const consonantSegments: TractConsonantSegment[] = [];
        const specConsonants: TractSpecConsonant[] = [];
        const addSegments = (trackId: 'consonant' | 'coda', labels: readonly string[], paramsMap: Record<string, ConsonantNoiseParams>) => {
            const track = advTracks.find(t => t.id === trackId);
            if (!track || track.points.length < 2) return;
            const points = [...track.points].sort((a, b) => a.t - b.t);
            for (let i = 0; i < points.length - 1; i++) {
                const startT = Math.max(0, Math.min(1, points[i].t));
                const endT = Math.max(0, Math.min(1, points[i + 1].t));
                if (endT <= startT) continue;
                const name = labels[Math.max(0, Math.min(Math.round(points[i].v), labels.length - 1))];
                if (!name || name === '(none)') continue;
                const start = startT * advDuration;
                const end = endT * advDuration;
                const mid = advDuration > 0 ? Math.max(0, Math.min(1, ((start + end) * 0.5) / advDuration)) : 0;
                // Built-in Korean consonants use the segment renderer (M1); custom ones keep their noise file.
                const spec = trackId === 'consonant' ? KOREAN_ONSETS[name] : KOREAN_CODAS[name];
                if (spec && !(trackId === 'consonant' && customConsonantNoiseBuffers[name])) {
                    specConsonants.push({ start, end, role: trackId === 'consonant' ? 'onset' : 'coda', spec, gain: getValueAtTime('consonantGain', mid) });
                    continue;
                }
                const params = paramsMap[name] || DEFAULT_CONSONANT_NOISE;
                consonantSegments.push({
                    start, end, freq: params.freq, bw: params.bw, attack: params.attack, release: params.release,
                    gain: params.gain * getValueAtTime('consonantGain', mid),
                    sourceName: trackId === 'consonant' ? name : undefined,
                });
            }
        };
        addSegments('consonant', vowelConsonantLabels, CONSONANT_NOISE_PARAMS);
        addSegments('coda', VOWEL_CODA_LIST, CODA_NOISE_PARAMS);

        return {
            params: {
                sampleRate: audioContext.sampleRate,
                durationSec: advDuration,
                source,
                noiseColor: larynxParams.noisePreset,
                noiseFile,
                frames,
                pitchCurve,
                intensity: simIntensity,
                fadeOutSec: fadeOutDuration,
                consonantSegments,
                specConsonants,
                eqBands: toEqBandParams(eqBands),
                seed: tractSeed,
            },
            sources,
        };
    }, [audioContext, advDuration, advTracks, tractSourceType, tractSourceFileId, files, larynxParams, fadeOutDuration, synthWaveform, synthBlend, eqBands, getValueAtTime, simIntensity, consonantBoostOn, resolveConsonantOverlay, blendTract, customConsonantNoiseBuffers, vowelConsonantLabels, tractSeed]);

    const renderAdvancedAudio = useCallback(async () => {
        if (cellEdit && cellTiming) {
            const r = cellEdit.render(toCellTract(advTracks, advDuration, cellTiming.vowelStartSec), cellLevel);
            const buffer = audioContext.createBuffer(1, Math.max(1, r.samples.length), r.sampleRate);
            buffer.copyToChannel(r.samples, 0);
            lastRenderedRef.current = buffer;
            return buffer;
        }
        const input = buildTractRenderInput();
        if (!input) return null;
        const renderedBuffer = await renderTract(input.params, input.sources);
        lastRenderedRef.current = renderedBuffer;
        return renderedBuffer;
    }, [buildTractRenderInput, cellEdit, cellTiming, advTracks, advDuration, cellLevel, audioContext]);

    useEffect(() => {
        if (previewDebounceRef.current) window.clearTimeout(previewDebounceRef.current);
        previewDebounceRef.current = window.setTimeout(async () => {
            const buf = await renderAdvancedAudio();
            if (buf) {
                setPreviewBuffer(buf);
            }
        }, 500);
        return () => { if (previewDebounceRef.current) window.clearTimeout(previewDebounceRef.current); };
    }, [renderAdvancedAudio]);

    const handleSimulationPlay = useCallback(async () => {
        if (!audioContext) return;
        if (isAdvPlaying) {
            if (simPlaySourceRef.current) {
                try { simPlaySourceRef.current.stop(); } catch (e) { }
                simPlaySourceRef.current = null;
            }
            simPauseOffsetRef.current = audioContext.currentTime - simStartTimeRef.current;
            if (animRef.current) cancelAnimationFrame(animRef.current);
            setIsAdvPlaying(false);
            setIsPaused(true);
            isAdvPlayingRef.current = false;
        } else {
            try {
                if (audioContext.state === 'suspended') await audioContext.resume();
                const res = lastRenderedRef.current || await renderAdvancedAudio();
                if (!res) return;
                const s = audioContext.createBufferSource();
                s.buffer = res;
                s.connect(audioContext.destination);
                const offset = isPaused ? simPauseOffsetRef.current : 0;
                const effectiveOffset = offset >= res.duration ? 0 : offset;
                s.onended = () => {
                    if (!isAdvPlayingRef.current) return;
                    if (animRef.current) cancelAnimationFrame(animRef.current);
                    setIsAdvPlaying(false);
                    setPlayheadPos(0);
                    simPauseOffsetRef.current = 0;
                    syncVisualsToTime(0);
                    simPlaySourceRef.current = null;
                    isAdvPlayingRef.current = false;
                };
                s.start(0, effectiveOffset);
                simStartTimeRef.current = audioContext.currentTime - effectiveOffset;
                simPlaySourceRef.current = s;
                setIsAdvPlaying(true);
                isAdvPlayingRef.current = true;
                setIsPaused(false);
                const animate = () => {
                    if (!isAdvPlayingRef.current) return;
                    const cur = audioContext.currentTime - simStartTimeRef.current;
                    const progress = Math.min(1, Math.max(0, cur / advDuration));
                    setPlayheadPos(progress);
                    syncVisualsToTime(progress);
                    animRef.current = requestAnimationFrame(animate);
                };
                animRef.current = requestAnimationFrame(animate);
            } catch (err) {
                console.error('[AdvancedTractTab] simulation play failed', err);
                if (simPlaySourceRef.current) {
                    try { simPlaySourceRef.current.stop(); } catch { }
                    simPlaySourceRef.current = null;
                }
                if (animRef.current) cancelAnimationFrame(animRef.current);
                setIsAdvPlaying(false);
                setIsPaused(false);
                isAdvPlayingRef.current = false;
            }
        }
    }, [isAdvPlaying, isPaused, renderAdvancedAudio, audioContext, advDuration, syncVisualsToTime]);

    const handleDownloadResult = async () => {
        const res = lastRenderedRef.current || await renderAdvancedAudio();
        if (res) AudioUtils.downloadWav(res, `sim_output_${simIndex}.wav`);
    };

    const handleSaveToRack = async () => {
        const res = lastRenderedRef.current || await renderAdvancedAudio();
        if (res) {
            onAddToRack(res, "Sim_" + simIndex);
            setSimIndex(s => s + 1);
        }
    };

    const handleSendToStudio = async () => {
        const res = lastRenderedRef.current || await renderAdvancedAudio();
        if (res && onSendToStudio) {
            onSendToStudio(res, "Sim_Studio_" + simIndex);
            setSimIndex(s => s + 1);
        }
    };

    const handleSendToVocoder = async () => {
        const res = lastRenderedRef.current || await renderAdvancedAudio();
        if (res && onSendToVocoder) {
            onSendToVocoder(res, "Sim_Vocoder_" + simIndex);
            setSimIndex(s => s + 1);
        }
    };

    const recordSnapshot = () => {
        const t = playHeadPos;
        setAdvTracks(prev => prev.map(tr => {
            if (tr.group !== 'adj' && tr.id !== 'pitch' && tr.id !== 'gender' && tr.id !== 'consonant' && tr.id !== 'coda' && tr.id !== 'consonantGain') return tr;
            let val = 0;
            if (tr.id === 'tongueX') val = liveTract.x; else if (tr.id === 'tongueY') val = liveTract.y; else if (tr.id === 'lips') val = liveTract.lips; else if (tr.id === 'lipLen') val = liveTract.lipLen; else if (tr.id === 'throat') val = liveTract.throat; else if (tr.id === 'nasal') val = liveTract.nasal; else if (tr.id === 'pitch') val = manualPitch; else if (tr.id === 'gender') val = manualGender; else if (tr.id === 'consonant') val = Math.max(0, vowelConsonantLabels.indexOf(selectedVowelConsonant ?? '(none)')); else if (tr.id === 'coda') val = Math.max(0, VOWEL_CODA_LIST.indexOf(selectedVowelCoda ?? '(none)'));
            if (tr.id === 'consonantGain') val = getValueAtTime('consonantGain', t);
            return { ...tr, points: [...tr.points.filter(p => Math.abs(p.t - t) > 0.005), { t, v: val }].sort((a, b) => a.t - b.t) };
        }));
        commitChange('Record snapshot');
    }

    const recordConsonantKeyframe = useCallback(() => {
        const t = playHeadPos;
        const noneConsonantIdx = 0;
        const noneCodaIdx = 0;
        const consonantName = selectedVowelConsonant ?? null;
        const codaName = selectedVowelCoda ?? null;
        const consonantIdx = Math.max(0, vowelConsonantLabels.indexOf(consonantName ?? '(none)'));
        const codaIdx = Math.max(0, VOWEL_CODA_LIST.indexOf(codaName ?? '(none)'));
        const consonantDur = consonantName ? (CONSONANT_KEYFRAME_DUR_SEC[consonantName] ?? 0.1) : 0;
        const codaDur = codaName ? (CODA_KEYFRAME_DUR_SEC[codaName] ?? 0.08) : 0;
        const consonantEndT = clamp01(t + (consonantDur / Math.max(0.01, advDuration)));
        const codaEndT = clamp01(t + (codaDur / Math.max(0.01, advDuration)));

        setAdvTracks(prev => prev.map(tr => {
            if (tr.id !== 'consonant' && tr.id !== 'coda' && tr.id !== 'consonantGain') return tr;
            const base = tr.points.filter(p => Math.abs(p.t - t) > 0.005);
            let points = base;
            if (tr.id === 'consonant') {
                if (consonantIdx > 0) {
                    points = points.filter(p => Math.abs(p.t - consonantEndT) > 0.005);
                    points = [...points, { t, v: consonantIdx }, { t: consonantEndT, v: noneConsonantIdx }];
                } else {
                    points = [...points, { t, v: noneConsonantIdx }];
                }
            } else if (tr.id === 'coda') {
                if (codaIdx > 0) {
                    points = points.filter(p => Math.abs(p.t - codaEndT) > 0.005);
                    points = [...points, { t, v: codaIdx }, { t: codaEndT, v: noneCodaIdx }];
                } else {
                    points = [...points, { t, v: noneCodaIdx }];
                }
            } else if (tr.id === 'consonantGain') {
                const gainVal = getValueAtTime('consonantGain', t);
                points = [...points, { t, v: gainVal }];
            }
            return { ...tr, points: points.sort((a, b) => a.t - b.t) };
        }));
        commitChange('Record consonant');
    }, [playHeadPos, selectedVowelConsonant, selectedVowelCoda, advDuration, commitChange, getValueAtTime, vowelConsonantLabels]);

    const handleResetAllKeyframes = useCallback(() => {
        commitChange("Reset all keyframes");
        const defaultTracks = createDefaultAdvTracks(language, vowelConsonantLabels);
        setAdvTracks(defaultTracks);
        setSelectedTrackId('pitch');
        setPlayheadPos(0);
        simPauseOffsetRef.current = 0;
        setLiveTract({
            x: getValueAtTime('tongueX', 0, defaultTracks),
            y: getValueAtTime('tongueY', 0, defaultTracks),
            lips: getValueAtTime('lips', 0, defaultTracks),
            lipLen: getValueAtTime('lipLen', 0, defaultTracks),
            throat: getValueAtTime('throat', 0, defaultTracks),
            nasal: getValueAtTime('nasal', 0, defaultTracks),
        });
        setManualPitch(getValueAtTime('pitch', 0, defaultTracks));
        setManualGender(getValueAtTime('gender', 0, defaultTracks));
        setSelectedVowelConsonant(null);
        setSelectedVowelCoda(null);
    }, [commitChange, language, getValueAtTime]);

    const getCurrentValue = (trackId: string) => getValueAtTime(trackId, playHeadPos);
    const selectedTrackName = advTracks.find(track => track.id === selectedTrackId)?.name || selectedTrackId;
    const modeTitle = language === 'ko' ? '편집 상태' : language === 'ja' ? '編集状態' : 'Editor State';
    const modeHint = language === 'ko' ? 'Tab 모드 전환 / Space 재생' : language === 'ja' ? 'Tab 切替 / Space 再生' : 'Tab toggle / Space play';
    const modeEditLabel = language === 'ko' ? '모드' : language === 'ja' ? 'モード' : 'Mode';
    const modeTrackLabel = language === 'ko' ? '트랙' : language === 'ja' ? 'トラック' : 'Track';
    const modeGuideLabel = language === 'ko' ? '가이드' : language === 'ja' ? 'ガイド' : 'Guide';

    useEffect(() => {
        if (!isActive) return;
        const handleKey = (e: KeyboardEvent) => {
            const target = e.target as HTMLElement | null;
            const isTyping = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
            if (isTyping) return;

            if (e.code === 'Space') {
                e.preventDefault();
                handleSimulationPlay();
                return;
            }

            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                handleUndo();
                return;
            }

            if (e.key === 'Tab') {
                e.preventDefault();
                setIsEditMode(prev => !prev);
            }
        };

        window.addEventListener('keydown', handleKey);
        return () => window.removeEventListener('keydown', handleKey);
    }, [isActive, handleSimulationPlay, handleUndo]);

    return (
        <div className="flex-1 flex flex-col p-2 gap-2 animate-in fade-in overflow-y-auto overflow-x-hidden h-full">
            {showAnalyzer && <FormantAnalyzer files={files} audioContext={audioContext} onClose={() => setShowAnalyzer(false)} onApply={handleAnalyzerApply} />}
            {cellEdit && (
                <div data-testid="tract-cell-bar" className="mx-1 shrink-0 space-y-1.5 rounded-xl border border-orange-200 bg-orange-50 px-3 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="min-w-0 text-xs font-black text-orange-800">
                            {cellEdit.target === 'vowel'
                                ? (language === 'ko' ? `음원 전체 「${cellEdit.label ?? cellEdit.alias}」 모음 모양 편집 중` : language === 'ja' ? `音源全体の「${cellEdit.label ?? cellEdit.alias}」母音の形を編集中` : `Editing the bank-wide 「${cellEdit.label ?? cellEdit.alias}」 vowel shape`)
                                : (language === 'ko' ? `「${cellEdit.label ?? cellEdit.alias}」 칸 모음 편집 중` : language === 'ja' ? `「${cellEdit.label ?? cellEdit.alias}」マスの母音を編集中` : `Editing cell 「${cellEdit.label ?? cellEdit.alias}」's vowel`)}
                            <button data-testid="tract-cell-details-toggle" onClick={() => setCellDetailsOpen(v => !v)} className="ml-2 text-[10px] font-black text-orange-600 underline">
                                {cellDetailsOpen ? (language === 'ko' ? '접기' : language === 'ja' ? '閉じる' : 'less') : (language === 'ko' ? '자세히' : language === 'ja' ? '詳しく' : 'more')}
                            </button>
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                            {cellEdit.target === 'cell' && <label className="flex items-center gap-2 text-[11px] font-black text-orange-800">
                                {language === 'ko' ? '모음 강도' : language === 'ja' ? '母音の強さ' : 'Vowel strength'}
                                <input data-testid="tract-cell-level" type="range" min={0} max={5} step={1} value={cellLevel} onChange={e => changeCellLevel(Number(e.target.value))} className="h-1.5 w-20 accent-orange-500" />
                                <span className="w-8 font-mono">{cellLevel} / 5</span>
                            </label>}
                            <button onClick={() => onCellEditCancel?.()} className="rounded-lg border border-orange-200 bg-white px-2.5 py-1 text-xs font-black text-orange-700">
                                {language === 'ko' ? '취소' : language === 'ja' ? 'キャンセル' : 'Cancel'}
                            </button>
                            <button data-testid="tract-cell-return" onClick={returnCell} className="rounded-lg bg-orange-600 px-2.5 py-1 text-xs font-black text-white">
                                {language === 'ko' ? '저장하고 간편 모드로 돌아가기' : language === 'ja' ? '保存して簡単モードに戻る' : 'Save & return to easy mode'}
                            </button>
                        </div>
                    </div>
                    {cellDetailsOpen && (
                        <div data-testid="tract-cell-details" className="space-y-0.5">
                            {cellEdit.target === 'vowel' && (
                                <p className="text-[10px] font-black leading-snug text-orange-700">
                                    {language === 'ko' ? '이 모음을 부르는 모든 칸과 줄(CVVC·연속음 포함)에 쓰입니다(칸에서 따로 편집한 모음은 제외). 이음새가 맞도록 한 가지 모양으로 저장되니, 모음 프리셋 버튼이나 혀·입술을 끌어 정하세요. 끄는 동안 소리가 납니다.' : language === 'ja' ? 'この母音を歌うすべてのマスと行 (CVVC・連続音を含む) に使われます (マスで個別に編集した母音を除く)。つなぎ目が合うよう一つの形で保存されるので、母音プリセットか舌・唇のドラッグで決めてください。ドラッグ中は音が鳴ります。' : 'Used by every cell and line that sings this vowel (CVVC and VCV included; cells with their own vowel edit excepted). It is kept as one shape so the joins match: set it with the vowel presets or by dragging the tongue and lips; dragging plays it.'}
                                </p>
                            )}
                            <p className="text-[10px] font-bold leading-snug text-orange-700">
                                {language === 'ko'
                                    ? '혀·입술·목·비강·성별 트랙이 그대로 저장됩니다. 재생과 혀·입술을 끌 때 나는 소리는 간편 모드 엔진으로 들리며(음원에 들어갈 소리), 소스·EQ·숨소리·피치·자음 트랙은 쓰이지 않습니다. 모음 강도가 0이면 자음 바로 뒤 말고는 모음 모양이 거의 들리지 않습니다.'
                                    : language === 'ja'
                                        ? '舌・唇・喉・鼻腔・性別のトラックがそのまま保存されます。再生と舌・唇のドラッグ中の音は簡単モードのエンジンで鳴り(音源に入る音)、ソース・EQ・息・ピッチ・子音トラックは使われません。母音の強さが 0 だと子音の直後以外は母音の形がほぼ聞こえません。'
                                        : 'The tongue, lips, throat, nasal and gender tracks are saved as they are. Playback and the sound while dragging use the easy-mode engine (the sound the bank gets); the source, EQ, breath, pitch and consonant tracks are not used. At vowel strength 0 the vowel shape is barely heard outside the consonant transition.'}
                            </p>
                        </div>
                    )}
                </div>
            )}
            <EditorModeBar
                title={modeTitle}
                hint={modeHint}
                className="mx-1"
                items={[
                    { label: modeEditLabel, value: isEditMode ? (language === 'ko' ? '키프레임 편집' : language === 'ja' ? 'キーフレーム編集' : 'Keyframe Edit') : (language === 'ko' ? '플레이헤드 이동' : language === 'ja' ? '再生ヘッド移動' : 'Playhead Move'), tone: isEditMode ? 'amber' : 'indigo' },
                    { label: modeTrackLabel, value: selectedTrackName, tone: 'sky' },
                    { label: modeGuideLabel, value: showGhost ? (language === 'ko' ? '켬' : language === 'ja' ? 'オン' : 'On') : (language === 'ko' ? '끔' : language === 'ja' ? 'オフ' : 'Off'), tone: showGhost ? 'emerald' : 'neutral' },
                ]}
            />

            <div className="mx-1 flex justify-end">
                <div className="grid grid-cols-2 rounded-lg border border-slate-200 bg-slate-100 p-1" role="tablist">
                    {([false, true] as const).map(vowelView => (
                        <button
                            key={String(vowelView)}
                            role="tab"
                            aria-selected={isVowelPage === vowelView}
                            data-testid={vowelView ? 'tract-view-vowel' : 'tract-view-sim'}
                            onClick={() => setIsVowelPage(vowelView)}
                            disabled={!!cellEdit && vowelView}
                            title={cellEdit && vowelView ? cellLockedHint : undefined}
                            className={`rounded-md px-3 py-1.5 text-xs font-black transition-colors disabled:opacity-40 ${isVowelPage === vowelView ? 'bg-white text-sky-700 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                        >
                            {vowelView ? text.viewVowel : text.viewSim}
                        </button>
                    ))}
                </div>
            </div>

            {/* Top Section (Visualizer + Settings) */}
            {isVowelPage ? (
                <div className={`flex-1 flex shrink-0 flex-[3] gap-4 min-w-0 ${isNarrow ? 'flex-col p-1' : 'min-h-0 p-4'}`}>
                    <div className="flex-1 min-w-0 min-h-[220px] bg-white/40 dynamic-radius border border-slate-300 shadow-sm overflow-hidden aspect-[4/3] flex items-stretch">
                        <TractVisualizer
                            liveTract={liveTract}
                            manualPitch={manualPitch}
                            manualGender={manualGender}
                            isAdvPlaying={isAdvPlaying || isVowelPreviewPlaying}
                            size="compact"
                            undoStackLength={undoStack.length}
                            redoStackLength={redoStack.length}
                            onUndo={handleUndo}
                            onRedo={handleRedo}
                            onRecordSnapshot={recordSnapshot}
                            onPlayToggle={handleSimulationPlay}
                            onDownload={handleDownloadResult}
                            onSaveToRack={handleSaveToRack}
                            onMouseDown={handleSimulationMouseDown}
                        />
                    </div>
                    <div className={`flex-1 min-w-0 min-h-0 ${isNarrow ? '' : 'overflow-y-auto'}`}>
                        <KoreanVowelSynth
                            audioContext={audioContext}
                            liveTract={liveTract}
                            manualPitch={manualPitch}
                            setManualPitch={handleManualPitchChange}
                            synthWaveform={synthWaveform}
                            setSynthWaveform={setSynthWaveform}
                            synthBlend={synthBlend}
                            setSynthBlend={setSynthBlend}
                            noisePreset={larynxParams.noisePreset}
                            setNoisePreset={(preset) => setLarynxParams({ ...larynxParams, noisePreset: preset })}
                            onFormantChange={handleVowelFormantChange}
                            onRecordSnapshot={recordSnapshot}
                            onRecordTts={recordTtsKeyframes}
                            onRecordConsonant={recordConsonantKeyframe}
                            consonantBoostOn={consonantBoostOn}
                            setConsonantBoostOn={setConsonantBoostOn}
                            autoExtendDuration={autoExtendAdvDuration}
                            setAutoExtendDuration={setAutoExtendAdvDuration}
                            selectedConsonantName={selectedVowelConsonant}
                            setSelectedConsonantName={setSelectedVowelConsonant}
                        selectedJongName={selectedVowelCoda}
                        setSelectedJongName={setSelectedVowelCoda}
                            onPreviewPlayingChange={setIsVowelPreviewPlaying}
                            onCustomConsonantsChange={setCustomConsonantProfiles}
                            savedVowelSourceState={savedVowelSourceState}
                            onVowelSourceStateChange={setSavedVowelSourceState}
                    />
                    </div>
                </div>
            ) : (
                <div className={`flex-1 flex shrink-0 flex-[3] ${isNarrow ? 'flex-col gap-2' : 'gap-0 min-h-0'}`}>
                {/* Responsive Visualizer */}
                <div className={isNarrow ? 'h-[300px] shrink-0' : 'contents'}><TractVisualizer
                    liveTract={liveTract}
                    manualPitch={manualPitch}
                    manualGender={manualGender}
                    isAdvPlaying={isAdvPlaying || isVowelPreviewPlaying}
                    size="default"
                    undoStackLength={undoStack.length}
                    redoStackLength={redoStack.length}
                    onUndo={handleUndo}
                    onRedo={handleRedo}
                    onRecordSnapshot={recordSnapshot}
                    onPlayToggle={handleSimulationPlay}
                    onDownload={handleDownloadResult}
                    onSaveToRack={handleSaveToRack}
                    onMouseDown={handleSimulationMouseDown}
                /></div>

                {/* Resizer Handle */}
                <div className={`${isNarrow ? 'hidden' : ''} w-1.5 hover:bg-blue-400/50 cursor-col-resize transition-colors ${isResizing ? 'dynamic-primary' : ''}`} onMouseDown={(e) => { setIsResizing(true); e.preventDefault(); }} />

                {/* Sidebar (Settings/EQ) */}
                <div className={`bg-white/40 dynamic-radius border border-slate-300 flex flex-col overflow-hidden shrink-0 shadow-sm ${isNarrow ? 'max-h-[70vh]' : ''}`} style={{ width: isNarrow ? '100%' : `${sidebarWidth}px` }}>
                    <div className="flex border-b border-slate-300 bg-white/40">
                        <button onClick={() => setSidebarTab('settings')} className={`flex-1 py-3 text-xs font-black transition-all ${sidebarTab === 'settings' ? 'bg-white dynamic-primary-text border-b-2 dynamic-primary-border shadow-sm' : 'text-slate-500'}`}><Settings2 size={14} className="inline mr-1" /> {text.settings}</button>
                        <button onClick={() => setSidebarTab('eq')} className={`flex-1 py-3 text-xs font-black transition-all ${sidebarTab === 'eq' ? 'bg-white text-pink-600 border-b-2 border-pink-500 shadow-sm' : 'text-slate-500'}`}><AudioLines size={14} className="inline mr-1" /> {text.eq}</button>
                    </div>
                    <div className="p-4 flex-1 overflow-y-auto custom-scrollbar flex flex-col gap-6 font-bold">
                        {sidebarTab === 'settings' ? (
                            <div className="space-y-6">
                                <div className="space-y-2 bg-slate-50 p-3 rounded-xl border border-slate-200">
                                    <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest">{simStateSectionTitle}</h3>
                                    <div className="flex gap-2">
                                        <button
                                            onClick={handleExportSimState}
                                            className="flex-1 py-2 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg text-xs font-black text-slate-700 transition-all shadow-sm flex items-center justify-center gap-1.5"
                                        >
                                            <Download size={13} />
                                            {simStateSaveLabel}
                                        </button>
                                        <button
                                            onClick={() => tractStateInputRef.current?.click()}
                                            disabled={!!cellEdit}
                                            title={cellEdit ? cellLockedHint : undefined}
                                            className="flex-1 py-2 bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 rounded-lg text-xs font-black text-indigo-700 transition-all shadow-sm flex items-center justify-center gap-1.5 disabled:opacity-40"
                                        >
                                            <Upload size={13} />
                                            {simStateLoadLabel}
                                        </button>
                                    </div>
                                    <input
                                        ref={tractStateInputRef}
                                        type="file"
                                        accept=".json"
                                        className="hidden"
                                        onChange={handleImportSimState}
                                    />
                                </div>
                                <div className="space-y-2">
                                    <div className="flex items-center justify-between">
                                        <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-2">{text.vowelPresets}</h3>
                                    </div>
                                    <div className="flex gap-1 font-black">
                                        {(['A', 'E', 'I', 'O', 'U'] as const).map(v => (
                                            <button key={v} onClick={() => applyVowelPreset(v)} className="flex-1 py-2 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg text-xs font-black text-slate-700 transition-all shadow-sm">{v}</button>
                                        ))}
                                    </div>
                                    <div className="flex gap-1 font-black">
                                        {([['EO', 'ㅓ'], ['EU', 'ㅡ']] as const).map(([v, label]) => (
                                            <button key={v} data-testid={`tract-preset-${v}`} onClick={() => applyVowelPreset(v)} className="flex-1 py-1.5 bg-emerald-50 hover:bg-emerald-100 border border-emerald-100 rounded-lg text-xs font-black text-emerald-700 transition-all shadow-sm">{label} <span className="text-[9px] opacity-60 font-bold">({v})</span></button>
                                        ))}
                                    </div>
                                    <div className="flex gap-1 font-black">
                                        {(['W', 'Y'] as const).map(v => (
                                            <button key={v} onClick={() => applyVowelPreset(v)} className="flex-1 py-1.5 bg-indigo-50 hover:bg-indigo-100 border border-indigo-100 rounded-lg text-xs font-black text-indigo-600 transition-all shadow-sm flex items-center justify-center gap-1">
                                                {v} <span className="text-[9px] opacity-60 font-bold">({text.semiVowel})</span>
                                            </button>
                                        ))}
                                    </div>
                                    <button onClick={() => setShowAnalyzer(true)} className="w-full py-2.5 mt-2 bg-purple-50 hover:bg-purple-100 border border-purple-200 text-purple-700 rounded-lg text-xs font-black transition-all flex items-center justify-center gap-2 shadow-sm"><Wand2 size={14} /> {text.aiAnalyzer} (Beta)</button>
                                </div>
                                <div className="space-y-3 bg-slate-50 p-3 rounded-xl border border-slate-200">
                                    <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-2"><Activity size={12} /> {text.pitchAnalysis}</h3>
                                    <select value={pitchFileId} onChange={e => setPitchFileId(e.target.value)} className="w-full p-2 border rounded-lg text-xs font-bold outline-none text-slate-900">
                                        <option value="">{text.analyzeFilePlaceholder}</option>
                                        {files.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                                    </select>
                                    <div className="space-y-1">
                                        <div className="flex justify-between text-[10px] font-black text-slate-500"><span>{text.sensitivity}</span><span className="text-indigo-600">{Math.round(pitchSensitivity * 100)}%</span></div>
                                        <input type="range" min="0" max="1" step="0.05" value={pitchSensitivity} onChange={e => setPitchSensitivity(parseFloat(e.target.value))} className="w-full h-1.5 bg-slate-200 rounded-full appearance-none accent-indigo-500" />
                                    </div>
                                    <button onClick={handlePitchExtraction} disabled={!pitchFileId} className="w-full py-2 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg text-xs font-black text-slate-700 disabled:opacity-50 transition-all shadow-sm">{text.extractPitch}</button>
                                </div>
                                <div className="space-y-4 bg-slate-50 p-3 rounded-xl border border-slate-200">
                                    <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-2"><Mic2 size={12} /> {text.glottisSource}</h3>
                                    <div className="flex gap-2 p-1 bg-slate-200 rounded-lg shadow-inner">
                                        <button onClick={() => setTractSourceType('synth')} className={`flex-1 py-1.5 rounded text-[10px] font-black transition-all ${tractSourceType === 'synth' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>{text.synth}</button>
                                        <button onClick={() => setTractSourceType('file')} className={`flex-1 py-1.5 rounded text-[10px] font-black transition-all ${tractSourceType === 'file' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>{text.file}</button>
                                    </div>
                                    {tractSourceType === 'synth' && (
                                        <div className="space-y-2">
                                            <div className="flex items-center justify-between">
                                                <span className="text-[10px] text-slate-500 uppercase font-black">{text.waveform}</span>
                                                <select value={synthWaveform} onChange={e => setSynthWaveform(e.target.value as any)} className="text-[10px] bg-white border border-slate-200 rounded px-1 outline-none font-black text-slate-900">
                                                    <option value="blend">{waveBlendLabel}</option>
                                                    <option value="sawtooth">{text.waveSawtooth}</option>
                                                    <option value="sine">{text.waveSine}</option>
                                                    <option value="square">{text.waveSquare}</option>
                                                    <option value="noise">{waveNoiseOnlyLabel}</option>
                                                </select>
                                            </div>
                                            {synthWaveform === 'blend' && (
                                                <div className="space-y-1.5 p-2 rounded-lg border border-slate-200 bg-white">
                                                    <div className="flex items-center justify-between text-[10px] font-black text-slate-500 uppercase">
                                                        <span>{waveMixRatioLabel}</span>
                                                        <span className="text-slate-400">100%</span>
                                                    </div>
                                                    {([
                                                        ['sawtooth', text.waveSawtooth],
                                                        ['sine', text.waveSine],
                                                        ['square', text.waveSquare],
                                                        ['noise', text.waveNoise],
                                                    ] as [BlendWave, string][]).map(([waveId, label]) => (
                                                        <div key={waveId} className="space-y-0.5">
                                                            <div className="flex justify-between text-[10px] font-black text-slate-500">
                                                                <span>{label}</span>
                                                                <span className="text-indigo-600">{Math.round(normalizedSynthBlend[waveId] * 100)}%</span>
                                                            </div>
                                                            <input
                                                                type="range"
                                                                min="0"
                                                                max="1"
                                                                step="0.01"
                                                                value={synthBlend[waveId]}
                                                                onChange={e => {
                                                                    const next = Number(e.target.value);
                                                                    setSynthBlend(prev => ({ ...prev, [waveId]: next }));
                                                                }}
                                                                className="w-full h-1.5 bg-slate-200 rounded-full appearance-none accent-indigo-500"
                                                            />
                                                        </div>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                    )}
                                    {tractSourceType === 'file' && (
                                        <div className="space-y-2">
                                            <select value={tractSourceFileId} onChange={e => setTractSourceFileId(e.target.value)} className="w-full p-2 border rounded-lg text-xs font-bold outline-none text-slate-900"><option value="">{text.selectFile}</option>{files.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select>
                                            <div className="space-y-1"><div className="flex justify-between text-[10px] font-black text-slate-500"><span>{text.simulationIntensity}</span><span className="text-indigo-600">{Math.round(simIntensity * 100)}%</span></div><input type="range" min="0" max="1.5" step="0.05" value={simIntensity} onChange={e => setSimIntensity(parseFloat(e.target.value))} className="w-full h-1.5 bg-slate-200 rounded-full appearance-none accent-indigo-500" /></div>
                                        </div>
                                    )}
                                    <div className="flex items-center justify-between pt-1">
                                        <span className="text-[10px] font-black text-slate-500 uppercase flex items-center gap-1"><Waves size={12} /> {text.spectrogram}</span>
                                        <button onClick={() => setShowSpectrogram(!showSpectrogram)} className={`w-8 h-4 rounded-full transition-colors relative ${showSpectrogram ? 'bg-indigo-500' : 'bg-slate-300'}`}><div className={`absolute top-0.5 w-3 h-3 bg-white rounded-full transition-all ${showSpectrogram ? 'left-4.5' : 'left-0.5'}`} /></button>
                                    </div>
                                    <div className="h-px bg-slate-200 my-2" />
                                    <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-2"><Wind size={12} /> {text.noiseSource}</h3>
                                    <div className="flex gap-2 p-1 bg-slate-200 rounded-lg shadow-inner">
                                        <button onClick={() => setLarynxParams({ ...larynxParams, noiseSourceType: 'generated' })} className={`flex-1 py-1.5 rounded text-[10px] font-black transition-all ${larynxParams.noiseSourceType === 'generated' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>{generatedNoiseLabel}</button>
                                        <button onClick={() => setLarynxParams({ ...larynxParams, noiseSourceType: 'file' })} className={`flex-1 py-1.5 rounded text-[10px] font-black transition-all ${larynxParams.noiseSourceType === 'file' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>{text.fileSource}</button>
                                    </div>
                                    {larynxParams.noiseSourceType === 'file' && (
                                        <select value={larynxParams.noiseSourceFileId} onChange={e => setLarynxParams({ ...larynxParams, noiseSourceFileId: e.target.value })} className="w-full p-2 border rounded-lg text-xs font-bold outline-none text-slate-900"><option value="">{text.noiseFilePlaceholder}</option>{files.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select>
                                    )}
                                    {larynxParams.noiseSourceType === 'generated' && (
                                        <div className="grid grid-cols-3 gap-1">
                                            <button
                                                onClick={() => setLarynxParams({ ...larynxParams, noisePreset: 'white' })}
                                                className={`py-1 rounded text-[10px] font-black border transition-all ${larynxParams.noisePreset === 'white' ? 'bg-white text-slate-900 border-slate-300 shadow-sm' : 'bg-slate-100 text-slate-500 border-slate-200'}`}
                                            >
                                                {text.whiteNoise}
                                            </button>
                                            <button
                                                onClick={() => setLarynxParams({ ...larynxParams, noisePreset: 'pink' })}
                                                className={`py-1 rounded text-[10px] font-black border transition-all ${larynxParams.noisePreset === 'pink' ? 'bg-white text-slate-900 border-slate-300 shadow-sm' : 'bg-slate-100 text-slate-500 border-slate-200'}`}
                                            >
                                                {pinkNoiseLabel}
                                            </button>
                                            <button
                                                onClick={() => setLarynxParams({ ...larynxParams, noisePreset: 'brown' })}
                                                className={`py-1 rounded text-[10px] font-black border transition-all ${larynxParams.noisePreset === 'brown' ? 'bg-white text-slate-900 border-slate-300 shadow-sm' : 'bg-slate-100 text-slate-500 border-slate-200'}`}
                                            >
                                                {brownNoiseLabel}
                                            </button>
                                        </div>
                                    )}
                                    <div className="space-y-1">
                                        <div className="flex justify-between text-[10px] font-black text-slate-500">
                                            <span>{text.breath}</span>
                                            <span className="text-cyan-600">{Math.round(larynxParams.breathGain * 100)}%</span>
                                        </div>
                                        <input
                                            type="range"
                                            min="0"
                                            max="1.2"
                                            step="0.01"
                                            value={larynxParams.breathGain}
                                            onChange={e => setLarynxParams({ ...larynxParams, breathGain: Number(e.target.value) })}
                                            className="w-full h-1.5 bg-slate-200 rounded-full appearance-none accent-cyan-500"
                                        />
                                    </div>
                                </div>
                                <div className="space-y-4">
                                {cellEdit
                                    ? <p data-testid="tract-cell-duration" className="text-[10px] font-bold text-slate-500">{text.duration}: {advDuration.toFixed(2)} ({cellLockedHint})</p>
                                    : <ParamInput label={text.duration} value={advDuration} min={0.5} max={30} step={0.1} onChange={setAdvDuration} colorClass="text-slate-500" />}
                                    <ParamInput label={text.pitch} value={manualPitch} min={50} max={600} step={1} onChange={handleManualPitchChange} colorClass="text-amber-500" />
                                    <ParamInput label={text.gender} value={manualGender} min={0.5} max={2.0} step={0.01} onChange={(v: number) => { setManualGender(v); syncCellTractFromLive(liveTract, v); }} colorClass="text-pink-500" />
                                    <div className="h-px bg-slate-200 my-1" />
                                    {[['lips', text.lips, 'text-pink-400'], ['lipLen', text.lipLen, 'text-pink-600'], ['throat', text.throat, 'text-purple-400'], ['nasal', text.nasal, 'text-orange-400']].map(([id, l, c]) => (
                                        <ParamInput key={id} label={l} value={(liveTract as any)[id]} min={0} max={1} step={0.01} onChange={(v: number) => { const next = { ...liveTract, [id]: v }; setLiveTract(next); syncCellTractFromLive(next, manualGender); }} colorClass={c} />
                                    ))}
                                </div>
                            </div>
                        ) : sidebarTab === 'eq' ? (
                            <div className="h-[300px]"><ParametricEQ bands={eqBands} onChange={setEqBands} audioContext={audioContext} playingSource={simPlaySourceRef.current} /></div>
                        ) : null}
                    </div>
                </div>
            </div>

            )}
            {/* Bottom Section (Timeline Editor) - Responsive Flex */}
            <div className={`flex flex-col shrink-0 ${isTimelineOpen ? (cellEdit?.target === 'vowel' ? 'flex-none' : 'flex-[2] min-h-[260px]') : 'flex-none'}`}>
                <div className="flex items-center justify-between px-3 py-1.5 bg-slate-50 border-b border-slate-200 shrink-0 gap-2">
                    <div className="flex items-center gap-2">
                        {(onSendToStudio || onSendToVocoder) && (
                            <>
                                <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest mr-1">{text.sendLabel}</span>
                                {onSendToStudio && (
                                    <button
                                        onClick={handleSendToStudio}
                                        className="flex items-center gap-1.5 px-3 py-1 rounded-lg text-[10px] font-black bg-indigo-500 text-white hover:bg-indigo-600 transition-all shadow-sm"
                                        title={text.sendStudioTitle}
                                    >
                                        {text.sendStudio}
                                    </button>
                                )}
                                {onSendToVocoder && (
                                    <button
                                        onClick={handleSendToVocoder}
                                        className="flex items-center gap-1.5 px-3 py-1 rounded-lg text-[10px] font-black bg-purple-500 text-white hover:bg-purple-600 transition-all shadow-sm"
                                        title={text.sendVocoderTitle}
                                    >
                                        {text.sendVocoder}
                                    </button>
                                )}
                            </>
                        )}
                    </div>
                    <button
                        onClick={() => setIsTimelineOpen(v => !v)}
                        className="px-2 py-1 rounded-lg text-[10px] font-black bg-slate-200 text-slate-700 hover:bg-slate-300 transition-all"
                    >
                        {language === 'ko' ? (isTimelineOpen ? '키프레임 닫기' : '키프레임 열기') : language === 'ja' ? (isTimelineOpen ? 'キーフレームを隠す' : 'キーフレームを表示') : (isTimelineOpen ? 'Hide keyframes' : 'Show keyframes')}
                    </button>
                </div>
                {isTimelineOpen && cellEdit?.target === 'vowel' && (
                    <p data-testid="tract-vowel-no-keyframes" className="mx-1 rounded-xl border border-dashed border-slate-300 bg-white/60 p-3 text-[11px] font-bold leading-snug text-slate-500">
                        {language === 'ko'
                            ? '음원 전체 모음 모양은 시간에 따라 바뀌지 않는 한 가지 모양이라 키프레임이 없습니다(바뀌면 CVVC·연속음 이음새가 어긋납니다). 위의 혀·입술을 끌거나 모음 프리셋으로 정하세요. 시간에 따라 움직이는 모음은 간편 모드 칸에서 "성도 탭에서 모음 편집"으로 키프레임을 쓸 수 있습니다.'
                            : language === 'ja'
                                ? '音源全体の母音の形は時間で変わらない一つの形なので、キーフレームはありません (変わると CVVC・連続音のつなぎ目がずれます)。上の舌・唇をドラッグするか母音プリセットで決めてください。時間で動く母音は、簡単モードのマスの「声道タブで母音を編集」でキーフレームを使えます。'
                                : 'A bank-wide vowel shape is one shape that does not change over time, so it has no keyframes (a moving shape would break the CVVC / VCV joins). Set it by dragging the tongue and lips above or with the vowel presets. For a vowel that moves, edit a single cell ("Edit the vowel in the tract tab") with keyframes.'}
                    </p>
                )}
                {isTimelineOpen && cellEdit?.target !== 'vowel' && (
                <TimelineEditor
                    advTracks={cellTracks}
                    setAdvTracks={setCellTracks}
                    selectedTrackId={selectedTrackId}
                    setSelectedTrackId={setSelectedTrackId}
                    playHeadPos={playHeadPos}
                    setPlayheadPos={setPlayheadPos}
                    syncVisualsToTime={syncVisualsToTime}
                    handleSimulationPlay={handleSimulationPlay}
                    isAdvPlaying={isAdvPlaying}
                    commitChange={commitChange}
                    isEditMode={isEditMode}
                    setIsEditMode={setIsEditMode}
                    showGhost={showGhost}
                    setShowGhost={setShowGhost}
                    ghostTracks={ghostTracks}
                    showSpectrogram={showSpectrogram}
                    spectrogramCanvas={spectrogramCanvasRef.current}
                    previewBuffer={previewBuffer}
                    getCurrentValue={getCurrentValue}
                    getValueAtTime={getValueAtTime}
                    simPauseOffsetRef={simPauseOffsetRef}
                    advDuration={advDuration}
                    consonantLabels={[...vowelConsonantLabels]}
                    codaLabels={[...VOWEL_CODA_LIST]}
                    onResetAllKeyframes={handleResetAllKeyframes}
                    onUndo={handleUndo}
                    onRedo={handleRedo}
                    undoStackLength={undoStack.length}
                    redoStackLength={redoStack.length}
                />
                )}
            </div>
        </div>
    );
};

export default React.memo(AdvancedTractTab);









