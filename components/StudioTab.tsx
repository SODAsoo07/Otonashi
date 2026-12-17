
import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
    Undo2, Redo2, Scissors, FilePlus, Sparkles, Activity, Square, Play, Pause, Save, AudioLines, Power, Copy, Layers, Fingerprint
} from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { AudioFile, KeyframePoint, FormantParams, EQBand } from '../types';
import { AudioUtils, RULER_HEIGHT } from '../utils/audioUtils';
import { isPlainObject, jsonEqual, type AdvancedTabHandle } from '../utils/projectStorage';
import { useIsMobile } from '../utils/useIsMobile';
import ParametricEQ from './ParametricEQ';
import FormantPad from './FormantPad';
import RangeControl from './ui/RangeControl';
import EditorModeBar from './ui/EditorModeBar';
import PitchTunePanel from './studio/PitchTunePanel';
import FrqPanel from './studio/FrqPanel';
import { renderStudioChain, renderStudioFormantFilter } from '../packages/engine-renderer/src/web/studioChain';
import { toEqBandParams } from '../packages/engine-renderer/src/web/types';
import { randomSeed } from '../packages/engine-renderer/src/random';

interface StudioTabProps {
    audioContext: AudioContext;
    activeFile: AudioFile | undefined;
    files: AudioFile[];
    onUpdateFile: (buffer: AudioBuffer) => void;
    onAddToRack: (buffer: AudioBuffer, name: string, options?: { skipPrompt?: boolean }) => void | Promise<string | null>;
    setActiveFileId: (id: string) => void;
    isActive: boolean;
    monitorGainValue?: number;   // 0~1.0 (재생 시만 적용, 렌더링 무관)
    projectHandleRef?: React.MutableRefObject<AdvancedTabHandle | null>;
    onProjectStateChange?: () => void;
    canGlobalUndo?: boolean;
    canGlobalRedo?: boolean;
    onGlobalUndo?: () => void;
    onGlobalRedo?: () => void;
    onCommitCustomHistory?: (undo: () => void, redo: () => void) => void;
}

const WAVEFORM_CACHE_WIDTH = 1200;
const PLAYHEAD_EPSILON = 0.08;

const DEFAULT_STUDIO_EQ_BANDS: EQBand[] = [
    { id: 1, type: 'highpass', freq: 60, gain: 0, q: 0.7, on: true },
    { id: 2, type: 'lowshelf', freq: 100, gain: 0, q: 0.7, on: true },
    { id: 3, type: 'peaking', freq: 1000, gain: 0, q: 1.0, on: true },
    { id: 4, type: 'highshelf', freq: 5000, gain: 0, q: 0.7, on: true },
    { id: 5, type: 'lowpass', freq: 18000, gain: 0, q: 0.7, on: true },
];

const DEFAULT_STUDIO_SNAPSHOT = {
    editTrim: { start: 0, end: 1 },
    showAutomation: false,
    volumeKeyframes: [{ t: 0, v: 1 }, { t: 1, v: 1 }] as KeyframePoint[],
    mixPasteGain: 1.0,
    fitClipboardToSelection: true,
    sideTab: 'effects' as 'effects' | 'formant_filter' | 'formant' | 'pitch' | 'frq',
    effectsSectionEnabled: true,
    formantFilterSectionEnabled: true,
    formantSectionEnabled: true,
    masterGain: 1.0,
    bypassEffects: false,
    pitchCents: 0,
    genderShift: 1.0,
    formant: { f1: 500, f2: 1500, f3: 2500, f4: 3500, resonance: 4.0 } as FormantParams,
    normalizationEnabled: false,
    autoLevelCompEnabled: true,
    singersFormantEnabled: false,
    singersFormantFreq: 3200,
    singersFormantGain: 8,
    singersFormantQ: 3.0,
    eqBands: DEFAULT_STUDIO_EQ_BANDS,
    enableDelay: false,
    delayTime: 0.2,
    delayFeedback: 0.3,
    enableReverb: false,
    reverbMix: 0.3,
    compThresh: -24,
    compRatio: 4,
    compAttack: 0.003,
    compRelease: 0.25,
    fadeDuration: 0.5,
};

const STUDIO_TEXT = {
    ko: {
        undo: '실행 취소',
        redo: '다시 실행',
        play: '재생',
        pause: '일시정지',
        stop: '정지',
        cutTitle: '선택 영역 자르기',
        copy: '복사',
        copyTitle: '선택 영역 복사',
        mixPaste: '붙여넣기',
        mixPasteTitle: '클립보드 오디오를 현재 위치에 믹스로 붙여넣기',
        imprint: '텍스처 입히기',
        imprintTitle: '선택 영역에 클립보드 텍스처를 입히기',
        fadeIn: '페이드 인',
        fadeOut: '페이드 아웃',
        fadeSeconds: '초',
        fadeInTitle: (seconds: number) => `처음 ${seconds}초 페이드 인`,
        fadeOutTitle: (seconds: number) => `마지막 ${seconds}초 페이드 아웃`,
        fadeDurationTitle: '페이드 길이',
        saveSelection: '선택 저장',
        saveToRack: '보관함 저장',
        noFile: '보관함에서 파일을 선택하세요',
        clipboardReady: (seconds: number) => `클립보드 오디오 준비됨 (${seconds.toFixed(2)}s)`,
        effects: '효과',
        pitchTab: '피치',
        frqTab: 'FRQ',
        formantFilter: '포먼트 필터',
        formant: '포먼트',
        reverbDelay: '리버브 및 딜레이',
        compressor: '컴프레서',
        delayTime: '딜레이 시간',
        feedback: '피드백',
        reverbMix: '리버브 양',
        threshold: '임계값',
        ratio: '비율',
        formantDetail: '포먼트 상세',
        formantF1: 'F1 (목)',
        formantF2: 'F2 (입)',
        formantF3: 'F3 (앞쪽)',
        formantF4: 'F4 (디테일)',
        resonance: '공명도 (Q)',
        singerFormant: '싱어즈 포먼트',
        singerFormantHint: '2.5~4kHz 대역을 부스트해 성악식 존재감을 더합니다.',
        centerFreq: '중심 주파수',
        boostGain: '부스트 게인',
        qBandwidth: 'Q (대역폭)',
        masterOutput: '최종 출력',
        normalize: '노멀라이즈',
        normalizeShort: 'Norm',
        normalizeTitle: '출력 피크를 안전한 레벨로 정규화',
        bypass: '바이패스',
        bypassTitle: '효과 처리를 우회하고 원신호만 확인',
        gain: '게인',
    },
    en: {
        undo: 'Undo',
        redo: 'Redo',
        play: 'Play',
        pause: 'Pause',
        stop: 'Stop',
        cutTitle: 'Cut selection',
        copy: 'Copy',
        copyTitle: 'Copy selection',
        mixPaste: 'Mix Paste',
        mixPasteTitle: 'Layer the clipboard audio at the current position',
        imprint: 'Imprint',
        imprintTitle: 'Apply the clipboard texture to the selection',
        fadeIn: 'Fade In',
        fadeOut: 'Fade Out',
        fadeSeconds: 's',
        fadeInTitle: (seconds: number) => `Fade in for the first ${seconds} seconds`,
        fadeOutTitle: (seconds: number) => `Fade out for the last ${seconds} seconds`,
        fadeDurationTitle: 'Fade duration',
        saveSelection: 'Save Selection',
        saveToRack: 'Save to Rack',
        noFile: 'Select a file from the rack',
        clipboardReady: (seconds: number) => `Clipboard audio ready (${seconds.toFixed(2)}s)`,
        effects: 'Effects',
        pitchTab: 'Pitch',
        frqTab: 'FRQ',
        formantFilter: 'Formant Filter',
        formant: 'Formant',
        reverbDelay: 'Reverb & Delay',
        compressor: 'Compressor',
        delayTime: 'Delay Time',
        feedback: 'Feedback',
        reverbMix: 'Reverb Mix',
        threshold: 'Threshold',
        ratio: 'Ratio',
        formantDetail: 'Formant Detail',
        formantF1: 'F1 (Throat)',
        formantF2: 'F2 (Mouth)',
        formantF3: 'F3 (Front)',
        formantF4: 'F4 (Detail)',
        resonance: 'Resonance (Q)',
        singerFormant: "Singer's Formant",
        singerFormantHint: 'Boost the 2.5-4kHz range to add a classical singer presence.',
        centerFreq: 'Center Freq',
        boostGain: 'Boost Gain',
        qBandwidth: 'Q (Bandwidth)',
        masterOutput: 'Master Output',
        normalize: 'Normalize',
        normalizeShort: 'Norm',
        normalizeTitle: 'Normalize the output peak to a safe level',
        bypass: 'Bypass',
        bypassTitle: 'Temporarily bypass processing and monitor the dry signal',
        gain: 'Gain',
    },
    ja: {
        undo: '元に戻す',
        redo: 'やり直す',
        play: '再生',
        pause: '一時停止',
        stop: '停止',
        cutTitle: '選択範囲をカット',
        copy: 'コピー',
        copyTitle: '選択範囲をコピー',
        mixPaste: 'ミックス貼り付け',
        mixPasteTitle: 'クリップボード音声を現在位置に重ねて貼り付け',
        imprint: 'インプリント',
        imprintTitle: '選択範囲へクリップボードの質感を適用',
        fadeIn: 'フェードイン',
        fadeOut: 'フェードアウト',
        fadeSeconds: '秒',
        fadeInTitle: (seconds: number) => `先頭 ${seconds} 秒をフェードイン`,
        fadeOutTitle: (seconds: number) => `末尾 ${seconds} 秒をフェードアウト`,
        fadeDurationTitle: 'フェード長',
        saveSelection: '選択を保存',
        saveToRack: 'ラックに保存',
        noFile: 'ラックからファイルを選択してください',
        clipboardReady: (seconds: number) => `クリップボード音声を保持中 (${seconds.toFixed(2)}s)`,
        effects: 'エフェクト',
        pitchTab: 'ピッチ',
        frqTab: 'FRQ',
        formantFilter: 'フォルマントフィルター',
        formant: 'フォルマント',
        reverbDelay: 'リバーブとディレイ',
        compressor: 'コンプレッサー',
        delayTime: 'ディレイ時間',
        feedback: 'フィードバック',
        reverbMix: 'リバーブ量',
        threshold: 'しきい値',
        ratio: '比率',
        formantDetail: 'フォルマント詳細',
        formantF1: 'F1 (喉)',
        formantF2: 'F2 (口)',
        formantF3: 'F3 (前方)',
        formantF4: 'F4 (細部)',
        resonance: '共鳴 (Q)',
        singerFormant: 'シンガーズフォルマント',
        singerFormantHint: '2.5〜4kHz 帯域を持ち上げて歌唱的な抜けを加えます。',
        centerFreq: '中心周波数',
        boostGain: 'ブースト量',
        qBandwidth: 'Q (帯域幅)',
        masterOutput: '最終出力',
        normalize: 'ノーマライズ',
        normalizeShort: 'Norm',
        normalizeTitle: '出力ピークを安全なレベルに正規化',
        bypass: 'バイパス',
        bypassTitle: '処理を一時的に迂回してドライ信号を確認',
        gain: 'Gain',
    },
} as const;

const StudioTab: React.FC<StudioTabProps> = ({ audioContext, activeFile, files, onUpdateFile, onAddToRack, setActiveFileId, isActive, monitorGainValue = 1.0, projectHandleRef, onProjectStateChange, canGlobalUndo = false, canGlobalRedo = false, onGlobalUndo, onGlobalRedo, onCommitCustomHistory }) => {
    const { language } = useLanguage();
    const isMobile = useIsMobile();
    const text = STUDIO_TEXT[language];
    const [editTrim, setEditTrim] = useState({ start: 0, end: 1 });
    const [isPlaying, setIsPlaying] = useState(false);
    const [playheadMode, setPlayheadMode] = useState<'all' | 'selection'>('all');
    const [isPaused, setIsPaused] = useState(false);
    const [playheadPos, setPlayheadPos] = useState(0);
    const [showAutomation, setShowAutomation] = useState(false);
    const [volumeKeyframes, setVolumeKeyframes] = useState<KeyframePoint[]>([{ t: 0, v: 1 }, { t: 1, v: 1 }]);

    // Clipboard State
    const [clipboard, setClipboard] = useState<AudioBuffer | null>(null);
    const [mixPasteGain, setMixPasteGain] = useState(1.0);
    const [fitClipboardToSelection, setFitClipboardToSelection] = useState(true);

    // UI Tabs
    const [sideTab, setSideTab] = useState<'effects' | 'formant_filter' | 'formant' | 'pitch' | 'frq'>('effects');
    const [effectsSectionEnabled, setEffectsSectionEnabled] = useState(true);
    const [formantFilterSectionEnabled, setFormantFilterSectionEnabled] = useState(true);
    const [formantSectionEnabled, setFormantSectionEnabled] = useState(true);

    // Professional Audio States
    const [masterGain, setMasterGain] = useState(1.0);
    const [bypassEffects, setBypassEffects] = useState(false);
    const [pitchCents, setPitchCents] = useState(0);
    const [genderShift, setGenderShift] = useState(1.0);
    const [formant, setFormant] = useState<FormantParams>({ f1: 500, f2: 1500, f3: 2500, f4: 3500, resonance: 4.0 });

    // 노말라이제이션 (렌더링 버퍼에 peak normalization 적용)
    const [normalizationEnabled, setNormalizationEnabled] = useState(false);
    const [autoLevelCompEnabled, setAutoLevelCompEnabled] = useState(true);
    const [autoLevelCompDb, setAutoLevelCompDb] = useState(0);

    // Singer's Formant: 2.5~4kHz 대역 부스트 (성악 기법)
    const [singersFormantEnabled, setSingersFormantEnabled] = useState(false);
    const [singersFormantFreq, setSingersFormantFreq] = useState(3200);  // Hz (2500~4000)
    const [singersFormantGain, setSingersFormantGain] = useState(8);     // dB (0~20)
    const [singersFormantQ, setSingersFormantQ] = useState(3.0);         // Q (0.5~10)

    const [eqBands, setEqBands] = useState<EQBand[]>(() => DEFAULT_STUDIO_EQ_BANDS.map(b => ({ ...b })));

    // Effects Params
    const [enableDelay, setEnableDelay] = useState(false);
    const [delayTime, setDelayTime] = useState(0.2);
    const [delayFeedback, setDelayFeedback] = useState(0.3);

    const [enableReverb, setEnableReverb] = useState(false);
    const [reverbMix, setReverbMix] = useState(0.3);

    const [compThresh, setCompThresh] = useState(-24);
    const [compRatio, setCompRatio] = useState(4);
    const [compAttack, setCompAttack] = useState(0.003);
    const [compRelease, setCompRelease] = useState(0.25);

    const canvasRef = useRef<HTMLCanvasElement>(null);
    const playheadLineRef = useRef<HTMLDivElement>(null);
    const playheadTimeRef = useRef<HTMLDivElement>(null);
    const sourceRef = useRef<AudioBufferSourceNode | null>(null);
    const startTimeRef = useRef(0);
    const pauseOffsetRef = useRef(0);
    const animationRef = useRef<number | null>(null);
    const manualStopRef = useRef(false);
    const lastPlayheadPosRef = useRef(0);
    const renderCacheRef = useRef<{ source: AudioBuffer; key: string; rendered: AudioBuffer } | null>(null);
    // One reverb noise seed per session, so the cached render and saved output use the same impulse.
    const [reverbSeed] = useState(randomSeed);
    const activeBuffer = useMemo(() => activeFile ? activeFile.buffer : null, [activeFile]);

    const waveformPeaks = useMemo(() => {
        if (!activeBuffer) return null;
        const data = activeBuffer.getChannelData(0);
        const width = WAVEFORM_CACHE_WIDTH;
        const peaks = new Float32Array(width * 2);
        const step = Math.max(1, Math.ceil(data.length / width));

        for (let i = 0; i < width; i++) {
            let min = 1.0;
            let max = -1.0;
            const start = i * step;
            const end = Math.min(start + step, data.length);
            for (let j = start; j < end; j++) {
                const sample = data[j];
                if (sample < min) min = sample;
                if (sample > max) max = sample;
            }
            peaks[i * 2] = min;
            peaks[i * 2 + 1] = max;
        }
        return { width, peaks };
    }, [activeBuffer]);

    const applyPlayheadDom = useCallback((nextPos: number, durationSec: number) => {
        if (playheadLineRef.current) {
            playheadLineRef.current.style.left = `${nextPos}%`;
        }
        if (playheadTimeRef.current) {
            const totalSeconds = (nextPos / 100) * durationSec;
            const mins = Math.floor(totalSeconds / 60);
            const secs = Math.floor(totalSeconds % 60);
            const ms = Math.floor((totalSeconds % 1) * 100);
            playheadTimeRef.current.textContent = `${mins}:${secs.toString().padStart(2, '0')}.${ms.toString().padStart(2, '0')}`;
        }
    }, []);

    const setPlayheadImmediate = useCallback((nextPos: number) => {
        lastPlayheadPosRef.current = nextPos;
        applyPlayheadDom(nextPos, activeBuffer?.duration || 0);
        setPlayheadPos(nextPos);
    }, [applyPlayheadDom, activeBuffer]);

    // Free cached processed AudioBuffer when switching away from Studio on mobile to reduce RAM pressure.
    useEffect(() => {
        if (!isActive) {
            renderCacheRef.current = null;
        }
    }, [isActive]);

    const mixPasteLabel = language === 'ko' ? '\uBBF9\uC2A4' : language === 'ja' ? '\u30DF\u30C3\u30AF\u30B9' : 'Mix';
    const fitSelectionLabel = language === 'ko' ? '\uC120\uD0DD\uAD6C\uAC04 \uB9DE\uCDA4' : language === 'ja' ? '\u9078\u629E\u7BC4\u56F2\u306B\u5408\u308F\u305B\u308B' : 'Fit Selection';
    const gainGraphLabel = language === 'ko' ? '\uAC8C\uC778 \uADF8\uB798\uD504' : language === 'ja' ? '\u30B2\u30A4\u30F3\u30B0\u30E9\u30D5' : 'Gain Graph';
    const insertSilenceLabel = language === 'ko' ? '\uBB35\uC74C \uC0BD\uC785' : language === 'ja' ? '\u7121\u97F3\u633F\u5165' : 'Insert Silence';
    const insertSilenceTitle = language === 'ko'
        ? '\uC7AC\uC0DD \uC704\uCE58(\uB610\uB294 \uC120\uD0DD \uC2DC \uC120\uD0DD \uC2DC\uC791)\uC5D0 \uBB35\uC74C\uC744 \uC0BD\uC785'
        : language === 'ja'
            ? '\u518D\u751F\u4F4D\u7F6E\uff08\u9078\u629E\u6642\u306F\u9078\u629E\u958B\u59CB\uff09\u306B\u7121\u97F3\u3092\u633F\u5165'
            : 'Insert silence at playhead (or selection start)';
    const gainGraphHint = language === 'ko'
        ? 'Shift+\uD074\uB9AD \uCD94\uAC00, \uB4DC\uB798\uADF8 \uC774\uB3D9, \uC6B0\uD074\uB9AD \uC0AD\uC81C'
        : language === 'ja'
            ? 'Shift+\u30AF\u30EA\u30C3\u30AF\u3067\u8FFD\u52A0\u3001\u30C9\u30E9\u30C3\u30B0\u3067\u79FB\u52D5\u3001\u53F3\u30AF\u30EA\u30C3\u30AF\u3067\u524A\u9664'
            : 'Shift+Click add, drag move, right-click delete';
    const autoLevelLabel = language === 'ko' ? '\uC790\uB3D9 \uB808\uBCA8' : language === 'ja' ? '\u81EA\u52D5\u30EC\u30D9\u30EB' : 'Auto Level';
    const modeTitle = language === 'ko' ? '\uD3B8\uC9D1 \uC0C1\uD0DC' : language === 'ja' ? '\u7DE8\u96C6\u72B6\u614B' : 'Editor State';
    const modeSelection = language === 'ko' ? '\uC120\uD0DD \uD3B8\uC9D1' : language === 'ja' ? '\u9078\u629E\u7DE8\u96C6' : 'Selection';
    const modeGain = language === 'ko' ? '\uAC8C\uC778 \uADF8\uB798\uD504' : language === 'ja' ? '\u30B2\u30A4\u30F3\u30B0\u30E9\u30D5' : 'Gain Graph';
    const modePlayback = language === 'ko' ? '\uC7AC\uC0DD' : language === 'ja' ? '\u518D\u751F' : 'Playback';
    const modePaused = language === 'ko' ? '\uC77C\uC2DC\uC815\uC9C0' : language === 'ja' ? '\u4E00\u6642\u505C\u6B62' : 'Paused';
    const modeStopped = language === 'ko' ? '\uC815\uC9C0' : language === 'ja' ? '\u505C\u6B62' : 'Stopped';
    const modeRange = language === 'ko' ? '\uC120\uD0DD \uAD6C\uAC04' : language === 'ja' ? '\u9078\u629E\u7BC4\u56F2' : 'Range';
    const modeComp = language === 'ko' ? '\uB808\uBCA8 \uBCF4\uC815' : language === 'ja' ? '\u30EC\u30D9\u30EB\u88DC\u6B63' : 'Comp';
    const modeHint = language === 'ko' ? 'Space \uC7AC\uC0DD/\uC77C\uC2DC\uC815\uC9C0' : language === 'ja' ? 'Space \u518D\u751F/\u4E00\u6642\u505C\u6B62' : 'Space play/pause';
    const sectionOnLabel = language === 'ko' ? '켜짐' : language === 'ja' ? 'オン' : 'On';
    const sectionOffLabel = language === 'ko' ? '꺼짐' : language === 'ja' ? 'オフ' : 'Off';

    const mixBuffersWithGain = useCallback((base: AudioBuffer, overlay: AudioBuffer, startSample: number, gain: number) => {
        const numChannels = Math.max(base.numberOfChannels, overlay.numberOfChannels);
        const length = Math.max(base.length, startSample + overlay.length);
        const newBuf = audioContext.createBuffer(numChannels, length, base.sampleRate);
        const safeGain = Math.max(0, Math.min(2, gain));

        for (let i = 0; i < numChannels; i++) {
            const out = newBuf.getChannelData(i);
            const baseData = i < base.numberOfChannels ? base.getChannelData(i) : null;
            const overlayData = i < overlay.numberOfChannels ? overlay.getChannelData(i) : null;

            for (let j = 0; j < length; j++) {
                const dry = baseData && j < baseData.length ? baseData[j] : 0;
                const wet = overlayData && j >= startSample && (j - startSample) < overlay.length ? overlayData[j - startSample] * safeGain : 0;
                out[j] = Math.tanh(dry + wet);
            }
        }
        return newBuf;
    }, [audioContext]);

    const handleUndo = useCallback(() => {
        onGlobalUndo?.();
    }, [onGlobalUndo]);

    const handleRedo = useCallback(() => {
        onGlobalRedo?.();
    }, [onGlobalRedo]);

    // --- Clipboard Operations ---
    const handleCopy = useCallback(() => {
        if (!activeBuffer) return;
        const newBuf = AudioUtils.createBufferFromSlice(audioContext, activeBuffer, editTrim.start, editTrim.end);
        if (newBuf) {
            setClipboard(newBuf);
            // Optional: Visual feedback could be added here
        }
    }, [activeBuffer, audioContext, editTrim]);

    const handleInsertSilence = useCallback(() => {
        if (!activeBuffer) return;

        const hasSelection = editTrim.start > 0.0001 || editTrim.end < 0.9999;
        const startSample = hasSelection
            ? Math.floor(activeBuffer.length * editTrim.start)
            : Math.floor((lastPlayheadPosRef.current / 100) * activeBuffer.length);

        const insertSamples = hasSelection
            ? Math.max(1, Math.floor((editTrim.end - editTrim.start) * activeBuffer.length))
            : Math.max(1, Math.floor(activeBuffer.sampleRate * 0.2)); // 200ms default

        const newLength = activeBuffer.length + insertSamples;
        const newBuf = audioContext.createBuffer(activeBuffer.numberOfChannels, newLength, activeBuffer.sampleRate);

        for (let ch = 0; ch < activeBuffer.numberOfChannels; ch++) {
            const src = activeBuffer.getChannelData(ch);
            const dst = newBuf.getChannelData(ch);

            if (startSample > 0) dst.set(src.subarray(0, startSample), 0);
            dst.fill(0, startSample, startSample + insertSamples);
            dst.set(src.subarray(startSample), startSample + insertSamples);
        }

        onUpdateFile(newBuf);
    }, [activeBuffer, audioContext, editTrim, playheadPos, onUpdateFile]);

    const handlePasteMix = useCallback(async () => {
        if (!activeBuffer || !clipboard) return;

        let overlayBuf = clipboard;
        let startSample = Math.floor((lastPlayheadPosRef.current / 100) * activeBuffer.length);
        const hasSelection = editTrim.start > 0.0001 || editTrim.end < 0.9999;

        if (hasSelection) {
            const selectionStartSample = Math.floor(activeBuffer.length * editTrim.start);
            const selectionDurSec = (editTrim.end - editTrim.start) * activeBuffer.duration;
            startSample = selectionStartSample;

            if (fitClipboardToSelection && selectionDurSec > 0.001) {
                const ratio = overlayBuf.duration / selectionDurSec;
                if (Number.isFinite(ratio) && ratio > 0) {
                    const stretched = await AudioUtils.applyStretch(overlayBuf, ratio);
                    if (stretched) overlayBuf = stretched;
                }
            }
        }

        const newBuf = mixBuffersWithGain(activeBuffer, overlayBuf, startSample, mixPasteGain);
        onUpdateFile(newBuf);
    }, [activeBuffer, clipboard, playheadPos, editTrim, fitClipboardToSelection, mixPasteGain, onUpdateFile, mixBuffersWithGain]);

    const handlePasteImprint = useCallback(async () => {
        if (!activeBuffer || !clipboard) return;

        // Convolve the active buffer (carrier) with clipboard (modulator)
        // This applies the clipboard's texture/reverb characteristic to the selection

        // 1. Extract selection to apply effect
        const selectionBuf = AudioUtils.createBufferFromSlice(audioContext, activeBuffer, editTrim.start, editTrim.end);

        if (selectionBuf) {
            const processedSelection = await AudioUtils.convolveBuffers(audioContext, selectionBuf, clipboard, 0.5);
            if (processedSelection) {
                // 2. Replace the selection with processed audio
                // Delete original range
                const tempBuf = AudioUtils.deleteRange(audioContext, activeBuffer, editTrim.start, editTrim.end);
                if (tempBuf) {
                    // Insert processed
                    const startSample = Math.floor(activeBuffer.duration * editTrim.start * activeBuffer.sampleRate);
                    const finalBuf = AudioUtils.mixBuffersAtTime(audioContext, tempBuf, processedSelection, startSample);
                    if (finalBuf) onUpdateFile(finalBuf);
                }
            }
        }
    }, [activeBuffer, clipboard, audioContext, editTrim, onUpdateFile]);

    const handleCutSelection = useCallback(() => {
        if (!activeBuffer) return;
        const newBuf = AudioUtils.deleteRange(audioContext, activeBuffer, editTrim.start, editTrim.end);
        if (newBuf) {
            onUpdateFile(newBuf);
            setEditTrim({ start: 0, end: 1 });
        }
    }, [activeBuffer, audioContext, editTrim, onUpdateFile]);

    // --- Fade In / Fade Out ---
    const [fadeDuration, setFadeDuration] = useState(0.5); // 초

    const [importSeq, setImportSeq] = useState(0);
    const didMountRef = useRef(false);
    const lastImportSeqRef = useRef(0);
    const lastNotifiedSigRef = useRef('');

    const projectSnapshot = useMemo(() => ({
        editTrim,
        showAutomation,
        volumeKeyframes,
        mixPasteGain,
        fitClipboardToSelection,
        sideTab,
        effectsSectionEnabled,
        formantFilterSectionEnabled,
        formantSectionEnabled,
        masterGain,
        bypassEffects,
        pitchCents,
        genderShift,
        formant,
        normalizationEnabled,
        autoLevelCompEnabled,
        singersFormantEnabled,
        singersFormantFreq,
        singersFormantGain,
        singersFormantQ,
        eqBands,
        enableDelay,
        delayTime,
        delayFeedback,
        enableReverb,
        reverbMix,
        compThresh,
        compRatio,
        compAttack,
        compRelease,
        fadeDuration,
    }), [
        editTrim, showAutomation, volumeKeyframes, mixPasteGain, fitClipboardToSelection,
        sideTab, effectsSectionEnabled, formantFilterSectionEnabled, formantSectionEnabled,
        masterGain, bypassEffects, pitchCents, genderShift, formant,
        normalizationEnabled, autoLevelCompEnabled, singersFormantEnabled,
        singersFormantFreq, singersFormantGain, singersFormantQ, eqBands,
        enableDelay, delayTime, delayFeedback, enableReverb, reverbMix,
        compThresh, compRatio, compAttack, compRelease, fadeDuration,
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
        if (sig !== lastNotifiedSigRef.current) {
            lastNotifiedSigRef.current = sig;
            onProjectStateChange?.();
        }
    }, [projectSnapshot, importSeq, onProjectStateChange]);

    const applyStudioSnapshot = useCallback((raw: Record<string, unknown> | null | undefined) => {
        const s = isPlainObject(raw) ? raw : {};
        const num = (v: unknown, fb: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fb);
        const bool = (v: unknown, fb: boolean) => (typeof v === 'boolean' ? v : fb);
        const trimObj = isPlainObject(s.editTrim) ? s.editTrim : null;
        const tStart = trimObj ? Math.max(0, Math.min(1, num(trimObj.start, 0))) : 0;
        const tEnd = trimObj ? Math.max(tStart, Math.min(1, num(trimObj.end, 1))) : 1;
        setEditTrim({ start: tStart, end: tEnd });
        setShowAutomation(bool(s.showAutomation, false));
        const validKfs = Array.isArray(s.volumeKeyframes)
            ? s.volumeKeyframes.filter((p): p is KeyframePoint => isPlainObject(p) && typeof p.t === 'number' && Number.isFinite(p.t) && typeof p.v === 'number' && Number.isFinite(p.v)).map(p => ({ t: p.t, v: p.v }))
            : [];
        setVolumeKeyframes(validKfs.length >= 2 ? validKfs : [{ t: 0, v: 1 }, { t: 1, v: 1 }]);
        setMixPasteGain(num(s.mixPasteGain, 1.0));
        setFitClipboardToSelection(bool(s.fitClipboardToSelection, true));
        const validSideTabs = ['effects', 'formant_filter', 'formant', 'pitch', 'frq'] as const;
        setSideTab(validSideTabs.includes(s.sideTab as any) ? (s.sideTab as typeof validSideTabs[number]) : 'effects');
        setEffectsSectionEnabled(bool(s.effectsSectionEnabled, true));
        setFormantFilterSectionEnabled(bool(s.formantFilterSectionEnabled, true));
        setFormantSectionEnabled(bool(s.formantSectionEnabled, true));
        setMasterGain(num(s.masterGain, 1.0));
        setBypassEffects(bool(s.bypassEffects, false));
        setPitchCents(num(s.pitchCents, 0));
        setGenderShift(num(s.genderShift, 1.0));
        const fObj = isPlainObject(s.formant) ? s.formant : {};
        setFormant({
            f1: num(fObj.f1, 500),
            f2: num(fObj.f2, 1500),
            f3: num(fObj.f3, 2500),
            f4: num(fObj.f4, 3500),
            resonance: num(fObj.resonance, 4.0),
        });
        setNormalizationEnabled(bool(s.normalizationEnabled, false));
        setAutoLevelCompEnabled(bool(s.autoLevelCompEnabled, true));
        setSingersFormantEnabled(bool(s.singersFormantEnabled, false));
        setSingersFormantFreq(num(s.singersFormantFreq, 3200));
        setSingersFormantGain(num(s.singersFormantGain, 8));
        setSingersFormantQ(num(s.singersFormantQ, 3.0));
        const validEq = Array.isArray(s.eqBands)
            ? s.eqBands.filter((b): b is EQBand => isPlainObject(b) && typeof b.id === 'number' && typeof b.type === 'string' && typeof b.freq === 'number' && typeof b.gain === 'number' && typeof b.q === 'number' && typeof b.on === 'boolean').map(b => ({ ...b }))
            : [];
        setEqBands(validEq.length > 0 ? validEq : DEFAULT_STUDIO_EQ_BANDS.map(b => ({ ...b })));
        setEnableDelay(bool(s.enableDelay, false));
        setDelayTime(num(s.delayTime, 0.2));
        setDelayFeedback(num(s.delayFeedback, 0.3));
        setEnableReverb(bool(s.enableReverb, false));
        setReverbMix(num(s.reverbMix, 0.3));
        setCompThresh(num(s.compThresh, -24));
        setCompRatio(num(s.compRatio, 4));
        setCompAttack(num(s.compAttack, 0.003));
        setCompRelease(num(s.compRelease, 0.25));
        setFadeDuration(num(s.fadeDuration, 0.5));
        setClipboard(null);
        setImportSeq(seq => seq + 1);
    }, []);

    useEffect(() => {
        if (!projectHandleRef) return;
        projectHandleRef.current = {
            exportState: () => (jsonEqual(projectSnapshot, DEFAULT_STUDIO_SNAPSHOT) ? null : projectSnapshot),
            importState: applyStudioSnapshot,
        };
        return () => {
            if (projectHandleRef) projectHandleRef.current = null;
        };
    }, [projectHandleRef, projectSnapshot, applyStudioSnapshot]);

    const handleFadeIn = useCallback(() => {
        if (!activeBuffer) return;
        const sr = activeBuffer.sampleRate;
        const hasSelection = editTrim.start > 0.0001 || editTrim.end < 0.9999;
        const rangeStart = hasSelection ? Math.max(0, Math.floor(editTrim.start * activeBuffer.length)) : 0;
        const rangeEnd = hasSelection ? Math.min(activeBuffer.length, Math.ceil(editTrim.end * activeBuffer.length)) : activeBuffer.length;
        const rangeLength = Math.max(0, rangeEnd - rangeStart);
        if (rangeLength <= 0) return;
        const newBuf = audioContext.createBuffer(
            activeBuffer.numberOfChannels, activeBuffer.length, sr
        );
        const fadeSamples = Math.max(1, Math.min(Math.floor(fadeDuration * sr), rangeLength));
        const fadeEnd = rangeStart + fadeSamples;
        for (let ch = 0; ch < activeBuffer.numberOfChannels; ch++) {
            const src = activeBuffer.getChannelData(ch);
            const dst = newBuf.getChannelData(ch);
            for (let i = 0; i < activeBuffer.length; i++) {
                if (i >= rangeStart && i < fadeEnd) {
                    dst[i] = src[i] * ((i - rangeStart) / fadeSamples);
                } else {
                    dst[i] = src[i];
                }
            }
        }
        onUpdateFile(newBuf);
    }, [activeBuffer, audioContext, editTrim, fadeDuration, onUpdateFile]);

    const handleFadeOut = useCallback(() => {
        if (!activeBuffer) return;
        const sr = activeBuffer.sampleRate;
        const hasSelection = editTrim.start > 0.0001 || editTrim.end < 0.9999;
        const rangeStart = hasSelection ? Math.max(0, Math.floor(editTrim.start * activeBuffer.length)) : 0;
        const rangeEnd = hasSelection ? Math.min(activeBuffer.length, Math.ceil(editTrim.end * activeBuffer.length)) : activeBuffer.length;
        const rangeLength = Math.max(0, rangeEnd - rangeStart);
        if (rangeLength <= 0) return;
        const newBuf = audioContext.createBuffer(
            activeBuffer.numberOfChannels, activeBuffer.length, sr
        );
        const fadeSamples = Math.max(1, Math.min(Math.floor(fadeDuration * sr), rangeLength));
        const fadeStart = rangeEnd - fadeSamples;
        for (let ch = 0; ch < activeBuffer.numberOfChannels; ch++) {
            const src = activeBuffer.getChannelData(ch);
            const dst = newBuf.getChannelData(ch);
            for (let i = 0; i < activeBuffer.length; i++) {
                if (i >= fadeStart && i < rangeEnd) {
                    dst[i] = src[i] * (1 - (i - fadeStart) / fadeSamples);
                } else {
                    dst[i] = src[i];
                }
            }
        }
        onUpdateFile(newBuf);
    }, [activeBuffer, audioContext, editTrim, fadeDuration, onUpdateFile]);

    const handleSaveSelection = useCallback(() => {
        if (!activeBuffer) return;
        const newBuf = AudioUtils.createBufferFromSlice(audioContext, activeBuffer, editTrim.start, editTrim.end);
        if (newBuf) {
            onAddToRack(newBuf, `${activeFile?.name}_Cut`);
        }
    }, [activeBuffer, audioContext, editTrim, activeFile, onAddToRack]);

    const applyOutputLevelCompensation = useCallback((reference: AudioBuffer, processed: AudioBuffer, compareLength?: number) => {
        let levelDb = 0;
        let limiterDb = 0;

        if (autoLevelCompEnabled) {
            const matched = AudioUtils.matchOutputLevelInPlace(reference, processed, compareLength ?? reference.length, 12);
            levelDb = matched.levelDb;
            limiterDb = matched.limiterDb;
        } else {
            limiterDb = AudioUtils.applyPeakLimiterInPlace(processed);
        }

        const totalDb = levelDb + limiterDb;
        setAutoLevelCompDb(prev => (Math.abs(prev - totalDb) > 0.05 ? totalDb : prev));
    }, [autoLevelCompEnabled]);

    const renderFormantOnly = useCallback(async (buf: AudioBuffer) => {
        if (!buf || !audioContext) return null;
        const rendered = await renderStudioFormantFilter(buf, {
            genderShift,
            formant,
            singersFormant: { enabled: singersFormantEnabled, freq: singersFormantFreq, gain: singersFormantGain, q: singersFormantQ },
        });

        applyOutputLevelCompensation(buf, rendered, buf.length);

        return rendered;
    }, [audioContext, formant, genderShift, singersFormantEnabled, singersFormantFreq, singersFormantGain, singersFormantQ, applyOutputLevelCompensation]);

    const applyFormantLabel = language === 'ko' ? '\uD3EC\uBA3C\uD2B8 \uC801\uC6A9' : language === 'ja' ? '\u30D5\u30A9\u30EB\u30DE\u30F3\u30C8\u9069\u7528' : 'Apply Formant';
    const applyFormantHint = language === 'ko'
        ? '\uC120\uD0DD \uC601\uC5ED\uC774 \uC788\uC73C\uBA74 \uADF8 \uAD6C\uAC04\uC5D0\uB9CC \uC801\uC6A9\uB429\uB2C8\uB2E4.'
        : language === 'ja'
            ? '\u9078\u629E\u9818\u57DF\u304C\u3042\u308C\u3070\u305D\u306E\u533A\u9593\u3060\u3051\u306B\u9069\u7528\u3055\u308C\u307E\u3059\u3002'
            : 'If a selection exists, apply only to that range.';

    const handleApplyFormantFilter = useCallback(async () => {
        if (!activeBuffer || !formantFilterSectionEnabled) return;

        const hasSelectedRange = editTrim.start > 0.0001 || editTrim.end < 0.9999;

        if (hasSelectedRange) {
            const selectionBuf = AudioUtils.createBufferFromSlice(audioContext, activeBuffer, editTrim.start, editTrim.end);
            if (!selectionBuf) return;

            const processedSelection = await renderFormantOnly(selectionBuf);
            if (!processedSelection) return;
            const startSample = Math.floor(activeBuffer.duration * editTrim.start * activeBuffer.sampleRate);
            const endSample = Math.min(activeBuffer.length, startSample + processedSelection.length);
            const finalBuf = audioContext.createBuffer(activeBuffer.numberOfChannels, activeBuffer.length, activeBuffer.sampleRate);

            for (let ch = 0; ch < finalBuf.numberOfChannels; ch++) {
                const dst = finalBuf.getChannelData(ch);
                const src = activeBuffer.getChannelData(Math.min(ch, activeBuffer.numberOfChannels - 1));
                dst.set(src);
                const proc = processedSelection.getChannelData(Math.min(ch, processedSelection.numberOfChannels - 1));
                const replaceLen = Math.max(0, endSample - startSample);
                for (let i = 0; i < replaceLen; i++) {
                    dst[startSample + i] = proc[i];
                }
            }

            onUpdateFile(finalBuf);
            return;
        }

        const processed = await renderFormantOnly(activeBuffer);
        if (processed) onUpdateFile(processed);
    }, [activeBuffer, audioContext, editTrim, formantFilterSectionEnabled, onUpdateFile, renderFormantOnly]);

    const stopPlayback = useCallback(() => {
        if (sourceRef.current) { try { sourceRef.current.stop(); } catch (e) { } sourceRef.current = null; }
        setIsPlaying(false);
        if (animationRef.current) cancelAnimationFrame(animationRef.current);
    }, []);

    const handleStop = useCallback(() => {
        stopPlayback();
        setIsPaused(false); setPlayheadImmediate(0); pauseOffsetRef.current = 0;
    }, [setPlayheadImmediate, stopPlayback]);

    const renderStudioAudio = useCallback(async (buf: AudioBuffer) => {
        if (!buf || !audioContext) return null;

        const eqKey = eqBands
            .map(b => `${b.id}:${b.on ? 1 : 0}:${b.type}:${b.freq.toFixed(1)}:${b.gain.toFixed(2)}:${b.q.toFixed(2)}`)
            .join(';');
        const volumeKey = volumeKeyframes
            .map(p => `${p.t.toFixed(4)}:${p.v.toFixed(4)}`)
            .join(';');
        const renderKey = [
            buf.length,
            buf.sampleRate,
            pitchCents,
            genderShift.toFixed(3),
            masterGain.toFixed(3),
            bypassEffects ? 1 : 0,
            effectsSectionEnabled ? 1 : 0,
            formantFilterSectionEnabled ? 1 : 0,
            formantSectionEnabled ? 1 : 0,
            normalizationEnabled ? 1 : 0,
            autoLevelCompEnabled ? 1 : 0,
            enableDelay ? 1 : 0,
            delayTime.toFixed(3),
            delayFeedback.toFixed(3),
            enableReverb ? 1 : 0,
            reverbMix.toFixed(3),
            compThresh.toFixed(2),
            compRatio.toFixed(2),
            compAttack.toFixed(4),
            compRelease.toFixed(4),
            formant.f1.toFixed(1),
            formant.f2.toFixed(1),
            formant.f3.toFixed(1),
            formant.f4.toFixed(1),
            formant.resonance.toFixed(2),
            singersFormantEnabled ? 1 : 0,
            singersFormantFreq.toFixed(1),
            singersFormantGain.toFixed(2),
            singersFormantQ.toFixed(2),
            eqKey,
            reverbSeed,
            volumeKey
        ].join('|');

        if (renderCacheRef.current && renderCacheRef.current.source === buf && renderCacheRef.current.key === renderKey) {
            return renderCacheRef.current.rendered;
        }
        const { buffer: rendered, levelCompensationDb } = await renderStudioChain(buf, {
            bypassEffects,
            effectsEnabled: effectsSectionEnabled,
            formantEnabled: formantSectionEnabled,
            pitchCents,
            genderShift,
            masterGain,
            eqBands: toEqBandParams(eqBands),
            formant,
            singersFormant: { enabled: singersFormantEnabled, freq: singersFormantFreq, gain: singersFormantGain, q: singersFormantQ },
            compressor: { threshold: compThresh, ratio: compRatio, attack: compAttack, release: compRelease },
            delay: { enabled: enableDelay, time: delayTime, feedback: delayFeedback },
            reverb: { enabled: enableReverb, mix: reverbMix, seed: reverbSeed },
            volume: volumeKeyframes,
            levelCompensation: autoLevelCompEnabled,
            normalize: normalizationEnabled,
        });
        setAutoLevelCompDb(prev => (Math.abs(prev - levelCompensationDb) > 0.05 ? levelCompensationDb : prev));
        renderCacheRef.current = { source: buf, key: renderKey, rendered };
        return rendered;
    }, [audioContext, pitchCents, genderShift, masterGain, bypassEffects, effectsSectionEnabled, formantFilterSectionEnabled, formantSectionEnabled, formant, eqBands, enableDelay, delayTime, delayFeedback, enableReverb, reverbMix, reverbSeed, compThresh, compRatio, compAttack, compRelease, volumeKeyframes, normalizationEnabled, autoLevelCompEnabled, singersFormantEnabled, singersFormantFreq, singersFormantGain, singersFormantQ, applyOutputLevelCompensation]);

    const togglePlay = useCallback(async (mode: 'all' | 'selection') => {
        if (isPlaying) {
            if (sourceRef.current) {
                manualStopRef.current = true;
                sourceRef.current.stop();
                sourceRef.current = null;
            }
            const pausedOffsetSec = Math.max(0, audioContext.currentTime - startTimeRef.current);
            pauseOffsetRef.current = pausedOffsetSec;
            if (activeBuffer && activeBuffer.duration > 0) {
                setPlayheadImmediate(Math.min(100, (pausedOffsetSec / activeBuffer.duration) * 100));
            }
            setIsPaused(true);
            setIsPlaying(false);
            if (animationRef.current) cancelAnimationFrame(animationRef.current);
            return;
        }

        if (!activeBuffer) return;
        const rendered = await renderStudioAudio(activeBuffer);
        if (!rendered) return;
        manualStopRef.current = false;

        const s = audioContext.createBufferSource();
        s.buffer = rendered;
        // 모니터 볼륨 GainNode: 렌더링 데이터는 무변경, 재생 시들리는 볼륨만 조절
        const monitorNode = audioContext.createGain();
        monitorNode.gain.value = monitorGainValue;
        s.connect(monitorNode);
        monitorNode.connect(audioContext.destination);

        let startOffset = 0;

        if (mode === 'selection') {
            const selStart = editTrim.start * activeBuffer.duration;
            const selEnd = editTrim.end * activeBuffer.duration;

            if (isPaused) {
                const paused = pauseOffsetRef.current > 0 ? pauseOffsetRef.current : selStart;
                startOffset = Math.max(selStart, Math.min(selEnd, paused));
            } else {
                startOffset = selStart;
            }
        } else {
            if (isPaused || pauseOffsetRef.current > 0) startOffset = pauseOffsetRef.current % rendered.duration;
        }

        s.start(0, startOffset);
        sourceRef.current = s;
        startTimeRef.current = audioContext.currentTime - startOffset;

        setIsPlaying(true);
        setIsPaused(false);
        setPlayheadMode(mode);

        s.onended = () => {
            if (manualStopRef.current) {
                manualStopRef.current = false;
                return;
            }
            setIsPlaying(false);
            setIsPaused(false);
            if (mode === 'all') { setPlayheadImmediate(0); pauseOffsetRef.current = 0; }
        };
    }, [isPlaying, isPaused, activeBuffer, renderStudioAudio, audioContext, editTrim, setPlayheadImmediate]);

    useEffect(() => {
        if (!isActive) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.code !== 'Space' || e.ctrlKey || e.metaKey || e.altKey) return;
            const target = e.target as HTMLElement | null;
            const tag = target?.tagName?.toLowerCase();
            if (target && (target.isContentEditable || tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'button')) return;
            if (document.querySelector('[role="dialog"]')) return;
            e.preventDefault();
            void togglePlay('all');
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [isActive, togglePlay]);

    const updatePlayhead = useCallback(() => {
        if (!isPlaying || !activeBuffer) return;
        const elapsed = audioContext.currentTime - startTimeRef.current;
        let currentPos = 0;

        if (playheadMode === 'all') {
            currentPos = ((elapsed / activeBuffer.duration) * 100);
        } else {
            const selStartPct = editTrim.start;
            const totalDur = activeBuffer.duration;
            const currentSec = (selStartPct * totalDur) + elapsed;
            currentPos = (currentSec / totalDur) * 100;
        }

        if (currentPos >= 100 && playheadMode === 'all') currentPos = 100;
        currentPos = Math.max(0, Math.min(100, currentPos));
        if (
            Math.abs(currentPos - lastPlayheadPosRef.current) >= PLAYHEAD_EPSILON ||
            currentPos === 0 ||
            currentPos === 100
        ) {
            lastPlayheadPosRef.current = currentPos;
            applyPlayheadDom(currentPos, activeBuffer.duration);
        }
        animationRef.current = requestAnimationFrame(updatePlayhead);
    }, [isPlaying, activeBuffer, audioContext, playheadMode, editTrim, applyPlayheadDom]);

    useEffect(() => {
        if (isPlaying) animationRef.current = requestAnimationFrame(updatePlayhead);
        else {
            if (animationRef.current) cancelAnimationFrame(animationRef.current);
            setPlayheadPos(lastPlayheadPosRef.current);
        }
        return () => { if (animationRef.current) cancelAnimationFrame(animationRef.current); };
    }, [isPlaying, updatePlayhead]);

    useEffect(() => {
        if (!canvasRef.current || !waveformPeaks) return;
        const ctx = canvasRef.current.getContext('2d', { alpha: false });
        if (!ctx) return;
        const { width: w, height: h } = canvasRef.current;

        ctx.fillStyle = '#1e293b'; ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#f1f5f9'; ctx.fillRect(0, 0, w, RULER_HEIGHT);

        const peakData = waveformPeaks.peaks;
        const peakWidth = waveformPeaks.width;
        const waveH = h - RULER_HEIGHT;
        const amp = waveH / 2;
        const yOffset = RULER_HEIGHT;

        ctx.beginPath(); ctx.strokeStyle = '#60a5fa'; ctx.lineWidth = 1;
        for (let i = 0; i < w; i++) {
            const peakIndex = Math.min(peakWidth - 1, Math.floor((i / w) * peakWidth));
            const min = peakData[peakIndex * 2];
            const max = peakData[peakIndex * 2 + 1];
            ctx.moveTo(i, yOffset + (amp + min * amp)); ctx.lineTo(i, yOffset + (amp + max * amp));
        }
        ctx.stroke();

        if (showAutomation && volumeKeyframes.length > 0) {
            ctx.save();
            ctx.beginPath();
            ctx.strokeStyle = '#22c55e';
            ctx.lineWidth = 2;
            volumeKeyframes.forEach((p, idx) => {
                const x = p.t * w;
                const y = yOffset + (1 - Math.max(0, Math.min(1, p.v))) * waveH;
                if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            });
            ctx.stroke();

            volumeKeyframes.forEach((p, idx) => {
                const x = p.t * w;
                const y = yOffset + (1 - Math.max(0, Math.min(1, p.v))) * waveH;
                ctx.beginPath();
                ctx.fillStyle = idx === 0 || idx === volumeKeyframes.length - 1 ? '#10b981' : '#34d399';
                ctx.arc(x, y, 4.5, 0, Math.PI * 2);
                ctx.fill();
            });
            ctx.restore();
        }

        const sX = editTrim.start * w, eX = editTrim.end * w;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.15)';
        ctx.fillRect(sX, RULER_HEIGHT, eX - sX, waveH);
    }, [waveformPeaks, editTrim, showAutomation, volumeKeyframes]);

    const handleTimelineMouseDown = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
        if (!canvasRef.current) return;
        const rect = canvasRef.current.getBoundingClientRect();
        const xPct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const yPx = e.clientY - rect.top;
        const waveH = rect.height - RULER_HEIGHT;
        const vFromY = Math.max(0, Math.min(1, 1 - ((yPx - RULER_HEIGHT) / waveH)));

        const findGainHit = (pct: number, py: number) => {
            const hitRadius = e.pointerType === 'touch' ? 20 : 10;
            for (let i = 0; i < volumeKeyframes.length; i++) {
                const p = volumeKeyframes[i];
                const px = p.t * rect.width;
                const y = RULER_HEIGHT + (1 - p.v) * waveH;
                if (Math.hypot(px - (pct * rect.width), y - py) <= hitRadius) return i;
            }
            return -1;
        };

        // Gain graph editing
        if (showAutomation && yPx >= RULER_HEIGHT) {
            const hitIdx = findGainHit(xPct, yPx);

            if (e.button === 2) {
                e.preventDefault();
                if (hitIdx > 0 && hitIdx < volumeKeyframes.length - 1) {
                    const before = volumeKeyframes.map(k => ({ ...k }));
                    const after = before.filter((_, i) => i !== hitIdx);
                    setVolumeKeyframes(after);
                    onCommitCustomHistory?.(
                        () => setVolumeKeyframes(before.map(k => ({ ...k }))),
                        () => setVolumeKeyframes(after.map(k => ({ ...k }))),
                    );
                }
                return;
            }

            const addPoint = e.shiftKey || e.pointerType === 'touch';
            if (hitIdx !== -1 || addPoint) {
                const before = volumeKeyframes.map(k => ({ ...k }));
                let latest = before.map(k => ({ ...k }));
                let targetIdx = hitIdx;
                if (hitIdx === -1 && addPoint) {
                    latest = [...before, { t: xPct, v: vFromY }].sort((a, b) => a.t - b.t);
                    targetIdx = latest.findIndex(p => Math.abs(p.t - xPct) < 1e-6 && Math.abs(p.v - vFromY) < 1e-6);
                    setVolumeKeyframes(latest);
                }

                const move = (me: PointerEvent) => {
                    const curRect = canvasRef.current?.getBoundingClientRect();
                    if (!curRect) return;
                    const curXPct = Math.max(0, Math.min(1, (me.clientX - curRect.left) / curRect.width));
                    const curYPx = me.clientY - curRect.top;
                    const curV = Math.max(0, Math.min(1, 1 - ((curYPx - RULER_HEIGHT) / (curRect.height - RULER_HEIGHT))));

                    setVolumeKeyframes(prev => {
                        if (targetIdx < 0 || targetIdx >= prev.length) return prev;
                        const next = [...prev];
                        const isFirst = targetIdx === 0;
                        const isLast = targetIdx === next.length - 1;
                        const minT = isFirst ? 0 : next[targetIdx - 1].t + 0.001;
                        const maxT = isLast ? 1 : next[targetIdx + 1].t - 0.001;
                        const nextT = isFirst ? 0 : isLast ? 1 : Math.max(minT, Math.min(maxT, curXPct));
                        next[targetIdx] = { t: nextT, v: curV };
                        latest = next.map(k => ({ ...k }));
                        return next;
                    });
                };

                const up = () => {
                    window.removeEventListener('pointermove', move);
                    window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
                    const changed = latest.length !== before.length || latest.some((k, i) => Math.abs(k.t - before[i].t) > 1e-6 || Math.abs(k.v - before[i].v) > 1e-6);
                    if (changed) {
                        const after = latest.map(k => ({ ...k }));
                        onCommitCustomHistory?.(
                            () => setVolumeKeyframes(before.map(k => ({ ...k }))),
                            () => setVolumeKeyframes(after.map(k => ({ ...k }))),
                        );
                    }
                };

                window.addEventListener('pointermove', move);
                window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
                return;
            }
        }

        // default: selection drag
        setPlayheadImmediate(xPct * 100);
        pauseOffsetRef.current = xPct * (activeBuffer?.duration || 0);
        const startX = xPct;
        setEditTrim({ start: startX, end: startX });

        const move = (me: PointerEvent) => {
            const curRect = canvasRef.current?.getBoundingClientRect();
            if (!curRect) return;
            const curX = Math.max(0, Math.min(1, (me.clientX - curRect.left) / curRect.width));
            setEditTrim({
                start: Math.min(startX, curX),
                end: Math.max(startX, curX)
            });
        };

        const up = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
        };

        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
    }, [showAutomation, volumeKeyframes, onCommitCustomHistory, activeBuffer, setPlayheadImmediate]);

    const formatTime = (sec: number) => {
        const m = Math.floor(sec / 60), s = Math.floor(sec % 60), ms = Math.floor((sec % 1) * 1000);
        return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}.${ms.toString().padStart(3, '0')}`;
    };

    return (
        <div className="flex flex-col p-3 md:p-6 gap-3 md:gap-6 animate-in fade-in font-sans font-bold h-full overflow-y-auto custom-scrollbar">
            <EditorModeBar
                title={modeTitle}
                hint={modeHint}
                items={[
                    { label: 'Mode', value: showAutomation ? modeGain : modeSelection, tone: showAutomation ? 'emerald' : 'indigo' },
                    { label: modeRange, value: `${(editTrim.start * 100).toFixed(1)}% ~ ${(editTrim.end * 100).toFixed(1)}%`, tone: 'sky' },
                    { label: modePlayback, value: isPlaying ? text.play : isPaused ? modePaused : modeStopped, tone: isPlaying ? 'emerald' : 'neutral' },
                    { label: modeComp, value: `${autoLevelCompDb >= 0 ? '+' : ''}${autoLevelCompDb.toFixed(1)} dB`, tone: autoLevelCompDb >= 0 ? 'amber' : 'rose' },
                ]}
            />
            <div className="bg-white/60 rounded-2xl md:rounded-3xl border border-slate-300 p-3 md:p-8 flex flex-col gap-4 md:gap-6 shadow-sm">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-200 pb-4 flex-shrink-0">
                    <div className="flex min-w-0 max-w-full items-center gap-2 overflow-x-auto custom-scrollbar pb-1">
                        <div className="flex shrink-0 whitespace-nowrap bg-slate-100 p-1 rounded-lg gap-1 border border-slate-200 shadow-sm">
                            <button onClick={handleUndo} disabled={!canGlobalUndo} title={text.undo} className="p-1.5 hover:bg-white rounded text-slate-900 disabled:opacity-30"><Undo2 size={16} /></button>
                            <button onClick={handleRedo} disabled={!canGlobalRedo} title={text.redo} className="p-1.5 hover:bg-white rounded text-slate-900 disabled:opacity-30"><Redo2 size={16} /></button>
                            <div className="w-px h-4 bg-slate-300 mx-1"></div>
                            <button onClick={() => togglePlay('all')} className={`px-3 py-1.5 rounded-md text-xs font-black flex items-center gap-2 transition-all ${isPlaying ? 'bg-white shadow text-slate-900' : 'hover:bg-white text-slate-600'}`}>{isPlaying ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />} {isPlaying ? text.pause : text.play}</button>
                            <button onClick={handleStop} className="px-3 py-1.5 rounded-md text-xs font-black flex items-center gap-2 hover:bg-white text-red-500 transition-colors font-black"><Square size={14} fill="currentColor" /> {text.stop}</button>
                            <div className="w-px h-4 bg-slate-300 mx-1"></div>
                            <button onClick={handleCopy} className={`px-3 py-1.5 rounded-md text-xs font-black flex items-center gap-2 transition-all hover:bg-white ${clipboard ? 'text-indigo-600' : 'text-slate-500'}`} title={text.copyTitle}>
                                <Copy size={14} /> {text.copy}
                            </button>
                            <button onClick={handleInsertSilence} disabled={!activeBuffer} className="px-3 py-1.5 rounded-md text-xs font-black flex items-center gap-2 transition-all hover:bg-white text-slate-600 disabled:opacity-30" title={insertSilenceTitle}>
                                <Square size={12} /> {insertSilenceLabel}
                            </button>
                            <div className="w-px h-4 bg-slate-300 mx-1"></div>
                            {/* Fade In / Out */}
                            <div className="flex items-center gap-1 bg-violet-50 border border-violet-200 rounded-lg px-2 py-1">
                                <button
                                    onClick={handleFadeIn}
                                    disabled={!activeBuffer}
                                    className="px-2 py-1 rounded text-[11px] font-black text-violet-600 hover:bg-violet-100 disabled:opacity-30 transition-all"
                                    title={text.fadeInTitle(fadeDuration)}
                                >
                                    {text.fadeIn}
                                </button>
                                <div className="w-px h-4 bg-violet-200 mx-0.5"></div>
                                <button
                                    onClick={handleFadeOut}
                                    disabled={!activeBuffer}
                                    className="px-2 py-1 rounded text-[11px] font-black text-violet-600 hover:bg-violet-100 disabled:opacity-30 transition-all"
                                    title={text.fadeOutTitle(fadeDuration)}
                                >
                                    {text.fadeOut}
                                </button>
                                <div className="w-px h-4 bg-violet-200 mx-0.5"></div>
                                <input
                                    type="number" min={0.05} max={30} step={0.05}
                                    value={fadeDuration}
                                    onChange={e => setFadeDuration(Math.max(0.05, Number(e.target.value)))}
                                    className="w-14 text-[11px] font-black text-center border border-violet-200 rounded bg-white text-slate-700 py-0.5 outline-none focus:border-violet-400"
                                    title={text.fadeDurationTitle}
                                />
                                <span className="text-[10px] text-violet-400 font-black">{text.fadeSeconds}</span>
                            </div>
                        </div>
                        <div className="w-px h-6 bg-slate-300 mx-2"></div>
                        <div ref={playheadTimeRef} className="shrink-0 bg-slate-800 text-green-400 font-mono text-sm px-3 py-1.5 rounded-lg border border-slate-700 shadow-inner min-w-[100px] flex justify-center tracking-widest font-black">
                            {formatTime((playheadPos / 100) * (activeBuffer?.duration || 0))}
                        </div>
                    </div>
                    <div className="flex items-center gap-2 [&>button]:whitespace-nowrap [&>button]:flex-1 md:[&>button]:flex-none [&>button]:justify-center">
                        <button
                            onClick={handleSaveSelection}
                            className="px-4 py-2.5 bg-white border border-slate-200 hover:bg-indigo-50 hover:border-indigo-200 text-indigo-600 rounded-xl text-xs font-black flex items-center gap-2 shadow-sm transition-all"
                        >
                            <FilePlus size={16} /> {text.saveSelection}
                        </button>
                        <button onClick={async () => { if (activeBuffer) { const res = await renderStudioAudio(activeBuffer); if (res) onAddToRack(res, "Studio_Mix"); } }} className="px-5 py-2.5 bg-[#209ad6] hover:bg-[#1a85b9] text-white rounded-xl text-xs font-black flex items-center gap-2 shadow-lg active:scale-95 transition-all"><Save size={16} /> {text.saveToRack}</button>
                    </div>
                </div>

                <div className="flex flex-col gap-6">
                    <div className="bg-slate-900 rounded-2xl border border-slate-700 shadow-inner overflow-hidden select-none h-[240px] md:h-[400px] relative">
                        <canvas
                            ref={canvasRef}
                            width={1200}
                            height={400}
                            className="w-full h-full object-cover cursor-crosshair"
                            onPointerDown={handleTimelineMouseDown}
                            style={{ touchAction: 'none' }}
                            onContextMenu={e => e.preventDefault()}
                        />
                        <div className="absolute top-0 bottom-0 bg-white/10 border-x border-white/30 pointer-events-none" style={{ left: `${editTrim.start * 100}%`, width: `${(editTrim.end - editTrim.start) * 100}%` }} />
                        <div ref={playheadLineRef} className="absolute top-0 bottom-0 w-px bg-red-500 pointer-events-none" style={{ left: `${playheadPos}%` }} />
                        <div className="absolute top-0 bottom-0 w-4 md:w-2 cursor-ew-resize hover:bg-white/50 transition-colors" style={{ left: `calc(${editTrim.start * 100}% - 8px)`, touchAction: 'none' }} onPointerDown={(e) => { e.stopPropagation(); const startX = e.clientX; const initVal = editTrim.start; const rect = canvasRef.current!.getBoundingClientRect(); const move = (me: PointerEvent) => { const diff = (me.clientX - startX) / rect.width; setEditTrim(prev => ({ ...prev, start: Math.max(0, Math.min(prev.end, initVal + diff)) })); }; const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); }; window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up); }} />
                        <div className="absolute top-0 bottom-0 w-4 md:w-2 cursor-ew-resize hover:bg-white/50 transition-colors" style={{ left: `calc(${editTrim.end * 100}% - 8px)`, touchAction: 'none' }} onPointerDown={(e) => { e.stopPropagation(); const startX = e.clientX; const initVal = editTrim.end; const rect = canvasRef.current!.getBoundingClientRect(); const move = (me: PointerEvent) => { const diff = (me.clientX - startX) / rect.width; setEditTrim(prev => ({ ...prev, end: Math.min(1, Math.max(prev.start, initVal + diff)) })); }; const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); }; window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up); }} />
                        {!activeBuffer && (
                            <div className="absolute inset-0 flex items-center justify-center text-slate-500 font-black uppercase tracking-widest bg-slate-900/50 backdrop-blur-sm">{text.noFile}</div>
                        )}
                        {clipboard && (
                            <div className="absolute top-4 right-4 bg-indigo-500/90 text-white text-[10px] font-black px-3 py-1.5 rounded-full shadow-lg border border-white/20 backdrop-blur pointer-events-none animate-in fade-in slide-in-from-top-2">
                                {text.clipboardReady(clipboard.duration)}
                            </div>
                        )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 bg-white border border-slate-200 rounded-xl p-2 md:p-3 [&_button]:whitespace-nowrap">
                        <button onClick={handleCutSelection} className="px-3 py-1.5 rounded-md text-xs font-black flex items-center gap-2 transition-all hover:bg-slate-50 text-slate-700 border border-slate-200" title={text.cutTitle}>
                            <Scissors size={14} /> {language === 'ko' ? '잘라내기' : language === 'ja' ? 'カット' : 'Cut'}
                        </button>
                        <button onClick={handlePasteMix} disabled={!clipboard} className="px-3 py-1.5 rounded-md text-xs font-black flex items-center gap-2 transition-all hover:bg-slate-50 text-slate-700 border border-slate-200 disabled:opacity-30 disabled:hover:bg-transparent" title={text.mixPasteTitle}>
                            <Layers size={14} /> {text.mixPaste}
                        </button>
                        <div className="flex items-center gap-1 bg-emerald-50 border border-emerald-200 rounded-lg px-2 py-1">
                            <span className="text-[10px] font-black text-emerald-700">{mixPasteLabel}</span>
                            <input
                                type="range"
                                min={0}
                                max={2}
                                step={0.05}
                                value={mixPasteGain}
                                onChange={e => setMixPasteGain(Number(e.target.value))}
                                className="w-16 h-1.5 bg-emerald-100 rounded-full appearance-none accent-emerald-600"
                                title={mixPasteLabel}
                            />
                            <span className="text-[10px] font-black text-emerald-700 w-8 text-right">{Math.round(mixPasteGain * 100)}%</span>
                            <button
                                onClick={() => setFitClipboardToSelection(!fitClipboardToSelection)}
                                className={`text-[9px] px-2 py-0.5 rounded border font-black ${fitClipboardToSelection ? 'bg-emerald-600 text-white border-emerald-700' : 'bg-white text-emerald-700 border-emerald-300'}`}
                            >
                                {fitSelectionLabel}
                            </button>
                        </div>
                        <button onClick={handlePasteImprint} disabled={!clipboard} className="px-3 py-1.5 rounded-md text-xs font-black flex items-center gap-2 transition-all hover:bg-slate-50 text-pink-600 border border-pink-100 disabled:opacity-30 disabled:hover:bg-transparent" title={text.imprintTitle}>
                            <Fingerprint size={14} /> {text.imprint}
                        </button>
                        <button
                            onClick={() => setShowAutomation(!showAutomation)}
                            className={`px-3 py-1.5 rounded-md text-xs font-black flex items-center gap-2 transition-all ${showAutomation ? 'bg-emerald-600 text-white shadow' : 'bg-white text-emerald-700 border border-emerald-200 hover:bg-emerald-50'}`}
                            title={gainGraphHint}
                        >
                            <Activity size={14} />
                            {gainGraphLabel}
                        </button>
                        <div className="flex flex-wrap items-center gap-2 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1">
                            <span className="text-[10px] font-black text-slate-500 uppercase tracking-tight">{text.masterOutput}</span>
                            <button
                                onClick={() => setAutoLevelCompEnabled(!autoLevelCompEnabled)}
                                className={`h-7 px-2 rounded-md border flex items-center justify-center gap-1.5 text-[10px] font-black uppercase tracking-tight transition-all ${autoLevelCompEnabled ? 'bg-emerald-600 text-white border-emerald-500 shadow-sm' : 'bg-white text-slate-500 border-slate-200'}`}
                                title={autoLevelLabel}
                            >
                                <Activity size={11} className={autoLevelCompEnabled ? "text-emerald-100" : ""} />
                                {autoLevelLabel}
                            </button>
                            <button
                                onClick={() => setNormalizationEnabled(!normalizationEnabled)}
                                className={`h-7 px-2 rounded-md border flex items-center justify-center gap-1.5 text-[10px] font-black uppercase tracking-tight transition-all ${normalizationEnabled ? 'bg-indigo-600 text-white border-indigo-500 shadow-sm' : 'bg-white text-slate-500 border-slate-200'}`}
                                title={text.normalizeTitle}
                            >
                                <Activity size={11} className={normalizationEnabled ? "text-indigo-200" : ""} />
                                {text.normalizeShort}
                            </button>
                            <button
                                onClick={() => setBypassEffects(!bypassEffects)}
                                className={`h-7 px-2 rounded-md border flex items-center justify-center gap-1.5 text-[10px] font-black uppercase tracking-tight transition-all ${bypassEffects ? 'bg-amber-500 text-white border-amber-400 shadow-sm' : 'bg-white text-slate-400 border-slate-200'}`}
                                title={text.bypassTitle}
                            >
                                <Power size={11} className={bypassEffects ? "animate-pulse" : ""} />
                                {text.bypass}
                            </button>
                            <div className="flex items-center gap-1">
                                <span className="text-[9px] font-black text-slate-400 uppercase">{text.gain}</span>
                                <input
                                    type="range"
                                    min="0"
                                    max="2"
                                    step="0.01"
                                    value={masterGain}
                                    onChange={e => setMasterGain(Number(e.target.value))}
                                    className="w-24 h-1.5 bg-slate-200 rounded-full appearance-none accent-indigo-500"
                                />
                                <span className="text-[10px] font-black text-indigo-600 w-9 text-right">{(masterGain * 100).toFixed(0)}%</span>
                            </div>
                            <span className={`text-[10px] font-black w-[62px] text-right ${autoLevelCompDb >= 0 ? 'text-amber-600' : 'text-rose-600'}`}>
                                {autoLevelCompDb >= 0 ? '+' : ''}{autoLevelCompDb.toFixed(1)}dB
                            </span>
                        </div>
                    </div>

                    <div className="flex gap-3 md:gap-6 flex-col lg:flex-row">
                        <div className="flex-1 bg-slate-900 rounded-2xl border border-slate-700 relative flex flex-col shadow-inner h-[240px] md:h-[320px] overflow-hidden">
                            <ParametricEQ bands={eqBands} onChange={setEqBands} audioContext={audioContext} playingSource={sourceRef.current} />
                        </div>

                        <div className="w-full lg:w-[420px] bg-white border border-slate-200 rounded-2xl flex flex-col overflow-hidden shrink-0 shadow-sm h-[420px] md:h-[320px]">
                            <div className="px-3 py-2 border-b border-slate-200 bg-white flex flex-wrap items-center gap-2">
                                {([
                                    { id: 'effects', label: text.effects, enabled: effectsSectionEnabled, toggle: () => setEffectsSectionEnabled(v => !v) },
                                    { id: 'formant_filter', label: text.formantFilter, enabled: formantFilterSectionEnabled, toggle: () => setFormantFilterSectionEnabled(v => !v) },
                                    { id: 'formant', label: text.formant, enabled: formantSectionEnabled, toggle: () => setFormantSectionEnabled(v => !v) }
                                ] as const).map(section => (
                                    <button
                                        key={section.id}
                                        onClick={section.toggle}
                                        className={`px-2.5 py-1 rounded-lg border text-[10px] font-black transition-all ${section.enabled ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-500 border-slate-200'}`}
                                    >
                                        {section.label} · {section.enabled ? sectionOnLabel : sectionOffLabel}
                                    </button>
                                ))}
                            </div>
                            <div className="flex overflow-x-auto custom-scrollbar border-b border-slate-200 bg-slate-50/50">
                                {[
                                    { id: 'effects', label: text.effects },
                                    { id: 'formant_filter', label: text.formantFilter },
                                    { id: 'formant', label: text.formant },
                                    { id: 'pitch', label: text.pitchTab },
                                    { id: 'frq', label: text.frqTab }
                                ].map((tab) => (
                                    <button key={tab.id} data-testid={`studio-side-${tab.id}`} onClick={() => setSideTab(tab.id as any)} className={`flex-1 shrink-0 whitespace-nowrap px-2 py-3 text-[10px] font-black uppercase tracking-tight transition-all ${sideTab === tab.id ? 'bg-white text-slate-900 border-b-2 border-indigo-500 shadow-sm' : 'text-slate-500 hover:bg-slate-50'}`}>{tab.label}</button>
                                ))}
                            </div>
                            <div className="p-5 flex-1 overflow-y-auto custom-scrollbar space-y-6">
                                {sideTab === 'effects' && (
                                    <div className={`space-y-6 ${effectsSectionEnabled ? '' : 'opacity-45 pointer-events-none'}`}>
                                        <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-3">
                                            <div className="flex items-center justify-between">
                                                <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-2"><Sparkles size={12} /> {text.reverbDelay}</h3>
                                                <div className="flex gap-2">
                                                    <button onClick={() => setEnableDelay(!enableDelay)} className={`text-[9px] px-2 py-0.5 rounded border font-black ${enableDelay ? 'bg-indigo-500 text-white border-indigo-600' : 'bg-white text-slate-400'}`}>DLY</button>
                                                    <button onClick={() => setEnableReverb(!enableReverb)} className={`text-[9px] px-2 py-0.5 rounded border font-black ${enableReverb ? 'bg-indigo-500 text-white border-indigo-600' : 'bg-white text-slate-400'}`}>REV</button>
                                                </div>
                                            </div>
                                            {enableDelay && (
                                                <>
                                                    <RangeControl label={text.delayTime} value={delayTime} min={0} max={1} step={0.05} onChange={setDelayTime} unit="s" />
                                                    <RangeControl label={text.feedback} value={delayFeedback} min={0} max={0.9} step={0.05} onChange={setDelayFeedback} unit="" />
                                                </>
                                            )}
                                            {enableReverb && (
                                                <RangeControl label={text.reverbMix} value={reverbMix} min={0} max={1} step={0.05} onChange={setReverbMix} unit="" />
                                            )}
                                        </div>
                                        <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-3">
                                            <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-2"><Activity size={12} /> {text.compressor}</h3>
                                            <RangeControl label={text.threshold} value={compThresh} min={-60} max={0} step={1} onChange={setCompThresh} unit="dB" />
                                            <RangeControl label={text.ratio} value={compRatio} min={1} max={20} step={0.5} onChange={setCompRatio} unit=":1" />
                                        </div>
                                    </div>
                                )}
                                {sideTab === 'formant_filter' && (
                                    <div className={`space-y-3 ${formantFilterSectionEnabled ? '' : 'opacity-45 pointer-events-none'}`}>
                                        <FormantPad formant={formant} onChange={setFormant} />
                                        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2">
                                            <p className="text-[10px] text-slate-500 font-bold leading-tight">{applyFormantHint}</p>
                                            <button
                                                onClick={handleApplyFormantFilter}
                                                disabled={!activeBuffer || !formantFilterSectionEnabled}
                                                className="w-full py-2 rounded-lg text-xs font-black bg-indigo-500 hover:bg-indigo-600 text-white disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                                            >
                                                {applyFormantLabel}
                                            </button>
                                        </div>
                                    </div>
                                )}
                                {sideTab === 'formant' && (
                                    <div className={`space-y-4 ${formantSectionEnabled ? '' : 'opacity-45 pointer-events-none'}`}>
                                        <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-2"><AudioLines size={12} /> {text.formantDetail}</h3>
                                        <RangeControl label={text.formantF1} value={formant.f1} min={200} max={1200} step={10} onChange={v => setFormant({ ...formant, f1: v })} unit="Hz" />
                                        <RangeControl label={text.formantF2} value={formant.f2} min={500} max={3000} step={10} onChange={v => setFormant({ ...formant, f2: v })} unit="Hz" />
                                        <RangeControl label={text.formantF3} value={formant.f3} min={1500} max={4000} step={10} onChange={v => setFormant({ ...formant, f3: v })} unit="Hz" />
                                        <RangeControl label={text.formantF4} value={formant.f4} min={2500} max={5000} step={10} onChange={v => setFormant({ ...formant, f4: v })} unit="Hz" />
                                        <RangeControl label={text.resonance} value={formant.resonance} min={0.1} max={10} step={0.1} onChange={v => setFormant({ ...formant, resonance: v })} unit="" />

                                        {/* Singer's Formant */}
                                        <div className={`p-3 rounded-xl border space-y-3 transition-all ${singersFormantEnabled ? 'bg-amber-50 border-amber-200' : 'bg-slate-50 border-slate-200'}`}>
                                            <div className="flex items-center justify-between">
                                                <h3 className="text-[10px] font-black uppercase tracking-widest flex items-center gap-1.5">
                                                    <Sparkles size={11} className={singersFormantEnabled ? 'text-amber-500' : 'text-slate-400'} />
                                                    <span className={singersFormantEnabled ? 'text-amber-700' : 'text-slate-400'}>{text.singerFormant}</span>
                                                </h3>
                                                <button
                                                    onClick={() => setSingersFormantEnabled(!singersFormantEnabled)}
                                                    className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${singersFormantEnabled ? 'bg-amber-500' : 'bg-slate-300'}`}
                                                >
                                                    <span className={`inline-block h-3 w-3 transform rounded-full bg-white transition-transform ${singersFormantEnabled ? 'translate-x-3.5' : 'translate-x-0.5'}`} />
                                                </button>
                                            </div>
                                            {singersFormantEnabled && (
                                                <div className="space-y-2 animate-in fade-in slide-in-from-top-1">
                                                    <p className="text-[9px] text-amber-700/70 font-bold leading-tight">{text.singerFormantHint}</p>
                                                    <RangeControl label={text.centerFreq} value={singersFormantFreq} min={2500} max={4000} step={50} onChange={setSingersFormantFreq} unit="Hz" />
                                                    <RangeControl label={text.boostGain} value={singersFormantGain} min={0} max={20} step={0.5} onChange={setSingersFormantGain} unit="dB" />
                                                    <RangeControl label={text.qBandwidth} value={singersFormantQ} min={0.5} max={10} step={0.5} onChange={setSingersFormantQ} unit="" />
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                )}
                                {sideTab === 'pitch' && <PitchTunePanel activeFile={activeFile} files={files} onAddToRack={onAddToRack} />}
                                {sideTab === 'frq' && <FrqPanel activeFile={activeFile} files={files} />}
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default React.memo(StudioTab);
