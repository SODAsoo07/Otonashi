
import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Wand2, Play, Save, Sliders, Activity, Volume2, Mic2, FileAudio, Undo2, Redo2, History, AudioLines, Wind, Music, Zap } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { AudioFile, EQBand } from '../types';
import ParametricEQ from './ParametricEQ';
import { renderClassicConsonant, type ClassicConsonantParams } from '../packages/engine-renderer/src/web/renderClassicConsonant';
import { randomSeed } from '../packages/engine-renderer/src/random';
import StructuredConsonantEditor from './consonant/StructuredConsonantEditor';
import type { ConsonantEditRequest } from './easy/recipe';
import type { ConsonantSpec } from '../packages/engine-renderer/src/consonant/types';
import { isPlainObject, jsonEqual, type AdvancedTabHandle } from '../utils/projectStorage';

interface ConsonantGeneratorTabProps {
    audioContext: AudioContext;
    files: AudioFile[];
    onAddToRack: (buffer: AudioBuffer, name: string) => void;
    isActive: boolean;
    monitorGainValue?: number;
    editRequest?: ConsonantEditRequest | null;
    onEditReturn?: (spec: ConsonantSpec) => void;
    onEditCancel?: () => void;
    projectHandleRef?: React.MutableRefObject<AdvancedTabHandle | null>;
    onProjectStateChange?: () => void;
}

interface FilterState {
    on: boolean;
    freq: number;
    q: number;
}

const GENERATOR_TEXT = {
    ko: {
        title: '자음 생성기',
        quickPresets: '빠른 프리셋',
        masterEq: '마스터 EQ',
        source: '소스',
        synth: '신디사이저',
        file: '파일',
        selectFile: '파일 선택',
        noiseMix: '노이즈 비율',
        whiteNoise: '화이트 노이즈',
        pinkNoise: '핑크 노이즈',
        transient: '트랜지언트',
        burstGain: '버스트 게인',
        burstFreq: '버스트 주파수',
        burstDecay: '버스트 감쇠',
        filter: '멀티 필터',
        highpass: '하이패스',
        bandpass: '밴드패스',
        lowpass: '로우패스',
        envelope: '엔벌로프 (ADSR)',
        duration: '길이',
        attack: '어택',
        decay: '디케이',
        sustain: '서스테인',
        release: '릴리즈',
        outputGain: '출력 게인',
        transientOn: '트랜지언트 ON',
        generateAndPlay: '생성 및 재생',
        playing: '재생 중...',
        saveToRack: '보관함에 저장',
    },
    en: {
        title: 'Consonant Generator',
        quickPresets: 'Quick Presets',
        masterEq: 'Master EQ',
        source: 'Source',
        synth: 'Synth',
        file: 'File',
        selectFile: 'Select file',
        noiseMix: 'Noise Mix',
        whiteNoise: 'White Noise',
        pinkNoise: 'Pink Noise',
        transient: 'Transient',
        burstGain: 'Burst Gain',
        burstFreq: 'Burst Freq',
        burstDecay: 'Burst Decay',
        filter: 'Multi Filter',
        highpass: 'Highpass',
        bandpass: 'Bandpass',
        lowpass: 'Lowpass',
        envelope: 'Envelope (ADSR)',
        duration: 'Duration',
        attack: 'Attack',
        decay: 'Decay',
        sustain: 'Sustain',
        release: 'Release',
        outputGain: 'Output Gain',
        transientOn: 'Transient ON',
        generateAndPlay: 'Generate & Play',
        playing: 'Playing...',
        saveToRack: 'Save to Rack',
    },
    ja: {
        title: '子音生成',
        quickPresets: 'クイックプリセット',
        masterEq: 'マスター EQ',
        source: 'ソース',
        synth: 'シンセ',
        file: 'ファイル',
        selectFile: 'ファイルを選択',
        noiseMix: 'ノイズ量',
        whiteNoise: 'ホワイトノイズ',
        pinkNoise: 'ピンクノイズ',
        transient: 'トランジェント',
        burstGain: 'バーストゲイン',
        burstFreq: 'バースト周波数',
        burstDecay: 'バースト減衰',
        filter: 'マルチフィルター',
        highpass: 'ハイパス',
        bandpass: 'バンドパス',
        lowpass: 'ローパス',
        envelope: 'エンベロープ (ADSR)',
        duration: '長さ',
        attack: 'アタック',
        decay: 'ディケイ',
        sustain: 'サステイン',
        release: 'リリース',
        outputGain: '出力ゲイン',
        transientOn: 'トランジェント ON',
        generateAndPlay: '生成して再生',
        playing: '再生中...',
        saveToRack: 'ラックに保存',
    },
} as const;

const DEFAULT_GENERATOR_EQ_BANDS: EQBand[] = [
    { id: 1, type: 'highpass', freq: 100, gain: 0, q: 0.7, on: true },
    { id: 2, type: 'peaking', freq: 2000, gain: 0, q: 1.0, on: true },
    { id: 3, type: 'highshelf', freq: 10000, gain: 0, q: 0.7, on: true },
];

const DEFAULT_CLASSIC_GENERATOR_SNAPSHOT = {
    duration: 200,
    attack: 10,
    decay: 50,
    sustain: 0.2,
    release: 100,
    transientOn: false,
    transientGain: 0.8,
    transientFreq: 1000,
    transientDecay: 15,
    hpFilter: { on: false, freq: 2000, q: 1.0 } as FilterState,
    lpFilter: { on: false, freq: 8000, q: 1.0 } as FilterState,
    bpFilter: { on: false, freq: 4000, q: 1.0 } as FilterState,
    gain: 1.0,
    noiseType: 'white' as 'white' | 'pink',
    baseSource: 'synth' as 'synth' | 'file',
    sourceMix: 0,
    voiceFreq: 120,
    voiceWave: 'sawtooth' as OscillatorType,
    eqBands: DEFAULT_GENERATOR_EQ_BANDS,
    selectedFileId: '',
};

const ConsonantGeneratorTab: React.FC<ConsonantGeneratorTabProps> = ({ audioContext, files, onAddToRack, isActive, monitorGainValue = 1.0, editRequest, onEditReturn, onEditCancel, projectHandleRef, onProjectStateChange }) => {
    const { language } = useLanguage();
    const text = GENERATOR_TEXT[language];
    // Envelope Params
    const [duration, setDuration] = useState(200);
    const [attack, setAttack] = useState(10);
    const [decay, setDecay] = useState(50);
    const [sustain, setSustain] = useState(0.2);
    const [release, setRelease] = useState(100);

    // Transient (Burst) Params
    const [transientOn, setTransientOn] = useState(false);
    const [transientGain, setTransientGain] = useState(0.8);
    const [transientFreq, setTransientFreq] = useState(1000); // Center freq for burst
    const [transientDecay, setTransientDecay] = useState(15); // Very short decay

    // Filter Params
    const [hpFilter, setHpFilter] = useState<FilterState>({ on: false, freq: 2000, q: 1.0 });
    const [lpFilter, setLpFilter] = useState<FilterState>({ on: false, freq: 8000, q: 1.0 });
    const [bpFilter, setBpFilter] = useState<FilterState>({ on: false, freq: 4000, q: 1.0 });

    const [gain, setGain] = useState(1.0);
    const [noiseType, setNoiseType] = useState<'white' | 'pink'>('white');

    // Voice Source Params
    const [baseSource, setBaseSource] = useState<'synth' | 'file'>('synth');
    const [sourceMix, setSourceMix] = useState(0);
    const [voiceFreq, setVoiceFreq] = useState(120);
    const [voiceWave, setVoiceWave] = useState<OscillatorType>('sawtooth');

    // EQ Bands
    const [eqBands, setEqBands] = useState<EQBand[]>(() => DEFAULT_GENERATOR_EQ_BANDS.map(b => ({ ...b })));
    const [showEQ, setShowEQ] = useState(false);
    const [selectedFileId, setSelectedFileId] = useState("");
    const structuredHandleRef = useRef<AdvancedTabHandle | null>(null);
    const [importSeq, setImportSeq] = useState(0);
    const didMountRef = useRef(false);
    const lastImportSeqRef = useRef(0);
    const lastNotifiedSigRef = useRef('');

    const [isPlaying, setIsPlaying] = useState(false);
    const [generatedBuffer, setGeneratedBuffer] = useState<AudioBuffer | null>(null);
    // One seed per session: the waveform preview, playback and saved file share the same noise.
    const [noiseSeed] = useState(randomSeed);
    // M1: the segment-based editor is the default; this screen stays as "classic".
    const [mode, setMode] = useState<'structured' | 'classic'>('structured');
    const structuredShown = mode === 'structured';
    useEffect(() => { if (editRequest) setMode('structured'); }, [editRequest?.token]); // eslint-disable-line react-hooks/exhaustive-deps
    const [playheadTime, setPlayheadTime] = useState(0);

    const canvasRef = useRef<HTMLCanvasElement>(null);
    const sourceRef = useRef<AudioBufferSourceNode | null>(null);

    // History
    const [history, setHistory] = useState<any[]>([]);
    const [historyIndex, setHistoryIndex] = useState(-1);

    const applyConsonantPreset = (char: 'S' | 'Sh' | 'T' | 'K' | 'P') => {
        // Reset base params for clear start
        setBaseSource('synth');
        setSourceMix(0);
        setNoiseType('white');

        switch (char) {
            case 'S':
                setDuration(190); setAttack(6); setDecay(35); setSustain(0.86); setRelease(42);
                setGain(0.95);
                setHpFilter({ on: true, freq: 4300, q: 0.9 });
                setBpFilter({ on: true, freq: 7600, q: 2.4 });
                setLpFilter({ on: true, freq: 13000, q: 0.9 });
                setTransientOn(true); setTransientGain(0.22); setTransientFreq(7200); setTransientDecay(5);
                break;
            case 'Sh':
                setDuration(210); setAttack(8); setDecay(45); setSustain(0.84); setRelease(58);
                setGain(0.95);
                setHpFilter({ on: true, freq: 1700, q: 0.8 });
                setBpFilter({ on: true, freq: 3200, q: 1.4 });
                setLpFilter({ on: true, freq: 7200, q: 0.9 });
                setTransientOn(true); setTransientGain(0.18); setTransientFreq(3300); setTransientDecay(6);
                break;
            case 'T':
                setDuration(72); setAttack(1); setDecay(18); setSustain(0); setRelease(24);
                setGain(1.0);
                setHpFilter({ on: true, freq: 2500, q: 0.9 });
                setBpFilter({ on: true, freq: 4400, q: 2.5 });
                setLpFilter({ on: true, freq: 10500, q: 0.8 });
                setTransientOn(true); setTransientGain(1.08); setTransientFreq(4800); setTransientDecay(7);
                break;
            case 'K':
                setDuration(86); setAttack(1); setDecay(24); setSustain(0); setRelease(34);
                setGain(1.0);
                setHpFilter({ on: true, freq: 1200, q: 0.8 });
                setBpFilter({ on: true, freq: 1900, q: 2.7 });
                setLpFilter({ on: true, freq: 7600, q: 0.9 });
                setTransientOn(true); setTransientGain(1.02); setTransientFreq(1950); setTransientDecay(10);
                break;
            case 'P':
                setDuration(76); setAttack(1); setDecay(22); setSustain(0); setRelease(34);
                setGain(1.0);
                setNoiseType('pink');
                setHpFilter({ on: true, freq: 320, q: 0.7 });
                setBpFilter({ on: true, freq: 950, q: 1.8 });
                setLpFilter({ on: true, freq: 3400, q: 0.8 });
                setTransientOn(true); setTransientGain(1.05); setTransientFreq(850); setTransientDecay(9);
                break;
        }
        commitChange(`${char} 프리셋 적용`);
    };

    const getCurrentState = useCallback(() => ({
        duration, attack, decay, sustain, release, hpFilter, lpFilter, bpFilter, gain, noiseType, baseSource, sourceMix, voiceFreq, voiceWave, selectedFileId, eqBands,
        transientOn, transientGain, transientFreq, transientDecay
    }), [duration, attack, decay, sustain, release, hpFilter, lpFilter, bpFilter, gain, noiseType, baseSource, sourceMix, voiceFreq, voiceWave, selectedFileId, eqBands, transientOn, transientGain, transientFreq, transientDecay]);

    const saveHistory = useCallback((label: string) => {
        const state = getCurrentState();
        setHistory(prev => {
            const newHist = prev.slice(0, historyIndex + 1);
            if (newHist.length > 0 && JSON.stringify(newHist[newHist.length - 1].state) === JSON.stringify(state)) return prev;
            return [...newHist.slice(-9), { state, label }];
        });
        setHistoryIndex(prev => Math.min(prev + 1, 9));
    }, [getCurrentState, historyIndex]);

    useEffect(() => { if (history.length === 0) saveHistory("초기 상태"); }, []);

    const restoreState = useCallback((state: any) => {
        const s = isPlainObject(state) ? state : {};
        const num = (v: unknown, fb: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fb);
        const bool = (v: unknown, fb: boolean) => (typeof v === 'boolean' ? v : fb);
        const filter = (v: unknown, fb: FilterState): FilterState =>
            isPlainObject(v)
                ? { on: bool(v.on, fb.on), freq: num(v.freq, fb.freq), q: num(v.q, fb.q) }
                : { ...fb };
        setDuration(num(s.duration, 200));
        setAttack(num(s.attack, 10));
        setDecay(num(s.decay, 50));
        setSustain(num(s.sustain, 0.2));
        setRelease(num(s.release, 100));
        setHpFilter(filter(s.hpFilter, { on: false, freq: 2000, q: 1.0 }));
        setLpFilter(filter(s.lpFilter, { on: false, freq: 8000, q: 1.0 }));
        setBpFilter(filter(s.bpFilter, { on: false, freq: 4000, q: 1.0 }));
        setGain(num(s.gain, 1.0));
        setNoiseType(s.noiseType === 'pink' ? 'pink' : 'white');
        setBaseSource(s.baseSource === 'file' ? 'file' : 'synth');
        setSourceMix(num(s.sourceMix, 0));
        setVoiceFreq(num(s.voiceFreq, 120));
        const waves: OscillatorType[] = ['sine', 'square', 'sawtooth', 'triangle'];
        setVoiceWave(waves.includes(s.voiceWave as OscillatorType) ? (s.voiceWave as OscillatorType) : 'sawtooth');
        setSelectedFileId(typeof s.selectedFileId === 'string' ? s.selectedFileId : '');
        const validEq = Array.isArray(s.eqBands)
            ? s.eqBands.filter((b): b is EQBand => isPlainObject(b) && typeof b.id === 'number' && typeof b.type === 'string' && typeof b.freq === 'number' && typeof b.gain === 'number' && typeof b.q === 'number' && typeof b.on === 'boolean').map(b => ({ ...b }))
            : [];
        setEqBands(validEq.length > 0 ? validEq : DEFAULT_GENERATOR_EQ_BANDS.map(b => ({ ...b })));
        setTransientOn(bool(s.transientOn, false));
        setTransientGain(num(s.transientGain, 0.8));
        setTransientFreq(num(s.transientFreq, 1000));
        setTransientDecay(num(s.transientDecay, 15));
    }, []);

    useEffect(() => {
        const classicSnap = getCurrentState();
        const sig = JSON.stringify({ mode, classic: classicSnap });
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
    }, [mode, getCurrentState, importSeq, onProjectStateChange]);

    useEffect(() => {
        if (!projectHandleRef) return;
        projectHandleRef.current = {
            exportState: () => {
                const classic = getCurrentState();
                const classicDirty = !jsonEqual(classic, DEFAULT_CLASSIC_GENERATOR_SNAPSHOT);
                const structured = structuredHandleRef.current?.exportState() ?? null;
                if (mode === 'structured' && !classicDirty && !structured) return null;
                const out: Record<string, unknown> = {};
                if (mode !== 'structured') out.mode = mode;
                if (classicDirty) out.classic = classic;
                if (structured) out.structured = structured;
                return Object.keys(out).length > 0 ? out : null;
            },
            importState: raw => {
                const s = isPlainObject(raw) ? raw : {};
                setMode(s.mode === 'classic' ? 'classic' : 'structured');
                restoreState(isPlainObject(s.classic) ? s.classic : null);
                structuredHandleRef.current?.importState(isPlainObject(s.structured) ? s.structured : null);
                setImportSeq(seq => seq + 1);
            },
        };
        return () => {
            if (projectHandleRef) projectHandleRef.current = null;
        };
    }, [projectHandleRef, mode, getCurrentState, restoreState]);

    const handleUndo = () => { if (historyIndex > 0) { const p = historyIndex - 1; restoreState(history[p].state); setHistoryIndex(p); } };
    const handleRedo = () => { if (historyIndex < history.length - 1) { const n = historyIndex + 1; restoreState(history[n].state); setHistoryIndex(n); } };
    const commitChange = (label: string = "파라미터 변경") => saveHistory(label);

    const buildRenderParams = (): ClassicConsonantParams => ({
        durationMs: duration, attackMs: attack, decayMs: decay, sustain, releaseMs: release, gain,
        noiseType, baseSource, sourceMix, voiceFreq, voiceWave,
        hpFilter, lpFilter, bpFilter,
        eqBands: eqBands.map(({ on, type, freq, q, gain: bandGain }) => ({ on, type, freq, q, gain: bandGain })),
        transient: { on: transientOn, gain: transientGain, freq: transientFreq, decayMs: transientDecay },
        seed: noiseSeed,
    });

    const generateAudio = async () => {
        if (!audioContext) return null;
        const sourceBuffer = baseSource === 'file' ? files.find(f => f.id === selectedFileId)?.buffer ?? null : null;
        return await renderClassicConsonant(buildRenderParams(), { sampleRate: audioContext.sampleRate, sourceBuffer });
    };

    const handleGenerateAndPlay = useCallback(async () => {
        if (isPlaying) {
            if (sourceRef.current) { try { sourceRef.current.stop() } catch (e) { } sourceRef.current = null; }
            setIsPlaying(false); setPlayheadTime(0); return;
        }
        const buf = await generateAudio();
        if (buf) {
            setGeneratedBuffer(buf);
            const source = audioContext.createBufferSource(); source.buffer = buf;
            const monitorNode = audioContext.createGain(); monitorNode.gain.value = monitorGainValue;
            source.connect(monitorNode); monitorNode.connect(audioContext.destination); source.start();
            sourceRef.current = source; setIsPlaying(true);
            const startTime = audioContext.currentTime;
            const animate = () => {
                const elapsed = audioContext.currentTime - startTime;
                if (elapsed < buf.duration) { setPlayheadTime(elapsed); requestAnimationFrame(animate); } else { setIsPlaying(false); setPlayheadTime(0); }
            };
            requestAnimationFrame(animate);
        }
    }, [isPlaying, generateAudio, audioContext]);

    useEffect(() => {
        if (!isActive || structuredShown) return;
        const handleKey = (e: KeyboardEvent) => { if (e.code === 'Space') { e.preventDefault(); handleGenerateAndPlay(); } };
        window.addEventListener('keydown', handleKey);
        return () => window.removeEventListener('keydown', handleKey);
    }, [isActive, structuredShown, handleGenerateAndPlay]);

    const handleSave = async () => {
        const buf = generatedBuffer || await generateAudio();
        if (buf) { onAddToRack(buf, `Gen_Sound`); }
    };

    useEffect(() => {
        const draw = async () => {
            const buf = generatedBuffer || await generateAudio();
            if (!buf || !canvasRef.current) return;
            const ctx = canvasRef.current.getContext('2d'); if (!ctx) return;
            const w = canvasRef.current.width, h = canvasRef.current.height;
            const data = buf.getChannelData(0); const step = Math.ceil(data.length / w);
            ctx.clearRect(0, 0, w, h); ctx.fillStyle = '#1e293b'; ctx.fillRect(0, 0, w, h);
            ctx.beginPath(); ctx.strokeStyle = '#22d3ee'; ctx.lineWidth = 2;
            for (let i = 0; i < w; i++) {
                let min = 1.0, max = -1.0;
                for (let j = 0; j < step; j++) {
                    const idx = (i * step) + j; if (idx < data.length) { const datum = data[idx]; if (datum < min) min = datum; if (datum > max) max = datum; }
                }
                ctx.moveTo(i, h / 2 + min * h / 2.5); ctx.lineTo(i, h / 2 + max * h / 2.5);
            }
            ctx.stroke();
            if (playheadTime > 0) {
                const durationSec = duration / 1000; const px = (playheadTime / durationSec) * w;
                if (px >= 0 && px <= w) { ctx.beginPath(); ctx.strokeStyle = '#ef4444'; ctx.lineWidth = 2; ctx.moveTo(px, 0); ctx.lineTo(px, h); ctx.stroke(); }
            }
        };
        draw();
    }, [duration, attack, decay, sustain, release, hpFilter, lpFilter, bpFilter, gain, noiseType, sourceMix, voiceFreq, voiceWave, generatedBuffer, baseSource, selectedFileId, playheadTime, eqBands, transientOn, transientGain, transientFreq, transientDecay]);

    useEffect(() => { setGeneratedBuffer(null); }, [duration, attack, decay, sustain, release, hpFilter, lpFilter, bpFilter, gain, noiseType, sourceMix, voiceFreq, voiceWave, baseSource, selectedFileId, eqBands, transientOn, transientGain, transientFreq, transientDecay]);

    const FilterControl = ({ label, state, onChange, minFreq }: { label: string, state: FilterState, onChange: (s: FilterState) => void, minFreq: number }) => (
        <div className={`space-y-2 p-3 rounded-lg border transition-all ${state.on ? 'bg-indigo-50 border-indigo-200' : 'bg-slate-50 border-slate-200 opacity-70'}`}>
            <div className="flex items-center justify-between">
                <label className="flex items-center gap-2 text-xs font-black cursor-pointer select-none">
                    <input type="checkbox" checked={state.on} onChange={e => onChange({ ...state, on: e.target.checked })} className="rounded accent-indigo-500" />
                    {label}
                </label>
                {state.on && (
                    <input
                        type="number"
                        value={state.freq}
                        onChange={e => onChange({ ...state, freq: Number(e.target.value) })}
                        className="w-16 text-[10px] text-slate-900 font-mono font-black bg-white border border-slate-300 rounded px-1 text-right focus:outline-none focus:border-indigo-500"
                    />
                )}
            </div>
            {state.on && (
                <div className="space-y-1">
                    <input type="range" min={minFreq} max={20000} step="100" value={state.freq} onChange={e => onChange({ ...state, freq: Number(e.target.value) })} className="w-full h-1.5 bg-slate-200 rounded-full appearance-none accent-indigo-500" />
                    <div className="flex items-center gap-2">
                        <span className="text-[10px] text-slate-400">Q</span>
                        <input type="range" min="0.1" max="20" step="0.1" value={state.q} onChange={e => onChange({ ...state, q: Number(e.target.value) })} className="flex-1 h-1.5 bg-slate-200 rounded-full appearance-none accent-slate-400" />
                        <input
                            type="number"
                            step="0.1"
                            value={state.q}
                            onChange={e => onChange({ ...state, q: Number(e.target.value) })}
                            className="w-10 text-[9px] text-slate-500 font-mono bg-transparent text-right outline-none"
                        />
                    </div>
                </div>
            )}
        </div>
    );

    // Kept mounted while classic is shown so edits survive switching modes.
    const structuredEditor = (
        <div className="flex-1 flex-col min-h-0" style={{ display: structuredShown ? 'flex' : 'none' }}>
            <StructuredConsonantEditor
                audioContext={audioContext}
                files={files}
                onAddToRack={onAddToRack}
                isActive={isActive && structuredShown}
                monitorGainValue={monitorGainValue}
                onSwitchToClassic={() => setMode('classic')}
                editRequest={editRequest}
                onEditReturn={onEditReturn}
                onEditCancel={onEditCancel}
                projectHandleRef={structuredHandleRef}
                onProjectStateChange={onProjectStateChange}
            />
        </div>
    );
    return (
        <>
        {structuredEditor}
        {!structuredShown && <div className="flex-1 p-3 md:p-6 flex flex-col gap-3 md:gap-6 animate-in fade-in overflow-hidden font-sans font-bold">
            <div className="bg-white/60 rounded-2xl md:rounded-3xl border border-slate-300 p-3 md:p-8 flex flex-col gap-4 md:gap-6 shadow-sm h-full overflow-y-auto custom-scrollbar">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-200 pb-4">
                    <div className="flex flex-wrap items-center gap-3 [&_button]:whitespace-nowrap">
                        <div className="p-2 bg-cyan-500 rounded-xl text-white shadow-lg shadow-cyan-200"><Wand2 size={24} /></div>
                        <h2 className="text-xl text-slate-800 tracking-tight font-black">{text.title}</h2>
                        <div className="grid grid-cols-2 rounded-lg border border-slate-200 bg-slate-100 p-1">
                            <button data-testid="consonant-mode-structured" onClick={() => setMode('structured')} className="rounded-md px-3 py-1.5 text-xs font-black text-slate-500 hover:text-slate-800">
                                {language === 'ko' ? '구조 모드' : language === 'ja' ? '構造モード' : 'Structured'}
                            </button>
                            <button data-testid="consonant-mode-classic" className="rounded-md bg-white px-3 py-1.5 text-xs font-black text-sky-700 shadow-sm">
                                {language === 'ko' ? '클래식 모드' : language === 'ja' ? 'クラシックモード' : 'Classic'}
                            </button>
                        </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 font-black [&_button]:whitespace-nowrap">
                        <span className="text-xs text-slate-400 font-black mr-2 uppercase tracking-tight">{text.quickPresets}:</span>
                        <button onClick={() => applyConsonantPreset('S')} className="w-8 h-8 flex items-center justify-center bg-white hover:bg-indigo-50 border border-slate-300 rounded-lg text-xs font-black text-indigo-900 transition-all shadow-sm">S</button>
                        <button onClick={() => applyConsonantPreset('Sh')} className="w-8 h-8 flex items-center justify-center bg-white hover:bg-indigo-50 border border-slate-300 rounded-lg text-xs font-black text-indigo-900 transition-all shadow-sm">Sh</button>
                        <div className="w-px h-6 bg-slate-300 mx-1"></div>
                        <button onClick={() => applyConsonantPreset('T')} className="w-8 h-8 flex items-center justify-center bg-white hover:bg-pink-50 border border-slate-300 rounded-lg text-xs font-black text-pink-900 transition-all shadow-sm">T</button>
                        <button onClick={() => applyConsonantPreset('K')} className="w-8 h-8 flex items-center justify-center bg-white hover:bg-pink-50 border border-slate-300 rounded-lg text-xs font-black text-pink-900 transition-all shadow-sm">K</button>
                        <button onClick={() => applyConsonantPreset('P')} className="w-8 h-8 flex items-center justify-center bg-white hover:bg-pink-50 border border-slate-300 rounded-lg text-xs font-black text-pink-900 transition-all shadow-sm">P</button>
                        <div className="w-px h-6 bg-slate-300 mx-2"></div>
                        <button onClick={() => setShowEQ(!showEQ)} className={`px-4 py-2 rounded-md text-sm font-black flex items-center gap-2 transition-all ${showEQ ? 'bg-white shadow text-pink-600' : 'text-slate-500'}`}><AudioLines size={16} /> {text.masterEq}</button>
                    </div>
                </div>

                {showEQ && (
                    <div className="flex justify-center mb-4 animate-in fade-in slide-in-from-top-4 shrink-0">
                        <div className="w-full max-w-4xl h-48">
                            <ParametricEQ bands={eqBands} onChange={setEqBands} audioContext={audioContext} playingSource={sourceRef.current} />
                        </div>
                    </div>
                )}

                <div className="flex-1 grid grid-cols-1 lg:grid-cols-3 gap-4 md:gap-8 min-h-0">
                    <div className="lg:col-span-1 flex flex-col gap-4 md:gap-6 lg:overflow-y-auto custom-scrollbar lg:pr-2" onPointerUp={() => commitChange()}>
                        {/* Source Selection */}
                        <div className="bg-white p-4 md:p-6 rounded-xl border border-slate-200 shadow-sm space-y-4">
                            <h3 className="text-sm font-black text-slate-500 uppercase flex items-center gap-2"><Mic2 size={16} /> {text.source}</h3>
                            <div className="space-y-3">
                                <div className="flex gap-2 p-1 bg-slate-100 rounded-lg">
                                    <button onClick={() => setBaseSource('synth')} className={`flex-1 py-1.5 rounded text-xs font-black transition-all ${baseSource === 'synth' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>신디사이저</button>
                                    <button onClick={() => setBaseSource('file')} className={`flex-1 py-1.5 rounded text-xs font-black transition-all ${baseSource === 'file' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>파일</button>
                                </div>
                                {baseSource === 'file' ? (
                                    <select value={selectedFileId} onChange={e => setSelectedFileId(e.target.value)} className="w-full p-2 border rounded text-xs font-black text-slate-900"><option value="">{text.selectFile}</option>{files.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select>
                                ) : (
                                    <div className="space-y-3">
                                        <div className="space-y-1"><div className="flex justify-between text-xs text-slate-500 font-bold"><span>{text.noiseMix}</span><span>{Math.round((1 - sourceMix) * 100)}%</span></div><input type="range" min="0" max="1" step="0.05" value={1 - sourceMix} onChange={e => setSourceMix(1 - Number(e.target.value))} className="w-full h-1.5 bg-slate-200 rounded-full appearance-none accent-indigo-500" /></div>
                                        <div className="flex gap-2"><button onClick={() => setNoiseType('white')} className={`flex-1 py-1 text-[10px] font-black rounded border ${noiseType === 'white' ? 'bg-slate-700 text-white' : 'bg-white text-slate-500'}`}>{text.whiteNoise}</button><button onClick={() => setNoiseType('pink')} className={`flex-1 py-1 text-[10px] font-black rounded border ${noiseType === 'pink' ? 'bg-slate-700 text-white' : 'bg-white text-slate-500'}`}>{text.pinkNoise}</button></div>
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Transient Generator (New) */}
                        <div className={`bg-white p-4 md:p-6 rounded-xl border transition-all shadow-sm space-y-4 ${transientOn ? 'border-amber-300 ring-1 ring-amber-100' : 'border-slate-200'}`}>
                            <div className="flex items-center justify-between">
                                <h3 className="text-sm font-black text-slate-500 uppercase flex items-center gap-2"><Zap size={16} className={transientOn ? "text-amber-500" : ""} /> {text.transient}</h3>
                                <label className="relative inline-flex items-center cursor-pointer">
                                    <input type="checkbox" checked={transientOn} onChange={e => setTransientOn(e.target.checked)} className="sr-only peer" />
                                    <div className="w-9 h-5 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-amber-500"></div>
                                </label>
                            </div>
                            {transientOn && (
                                <div className="space-y-3 animate-in fade-in slide-in-from-top-2">
                                    <div className="space-y-1"><div className="flex justify-between text-xs text-slate-500 font-bold"><span>{text.burstGain}</span><span>{Math.round(transientGain * 100)}%</span></div><input type="range" min="0" max="1.5" step="0.1" value={transientGain} onChange={e => setTransientGain(Number(e.target.value))} className="w-full h-1.5 bg-slate-200 rounded-full appearance-none accent-amber-500" /></div>
                                    <div className="space-y-1"><div className="flex justify-between text-xs text-slate-500 font-bold"><span>{text.burstFreq}</span><span>{transientFreq} Hz</span></div><input type="range" min="100" max="8000" step="100" value={transientFreq} onChange={e => setTransientFreq(Number(e.target.value))} className="w-full h-1.5 bg-slate-200 rounded-full appearance-none accent-amber-500" /></div>
                                    <div className="space-y-1"><div className="flex justify-between text-xs text-slate-500 font-bold"><span>{text.burstDecay}</span><span>{transientDecay} ms</span></div><input type="range" min="5" max="50" step="1" value={transientDecay} onChange={e => setTransientDecay(Number(e.target.value))} className="w-full h-1.5 bg-slate-200 rounded-full appearance-none accent-amber-500" /></div>
                                </div>
                            )}
                        </div>

                        {/* Multi-Filter Section */}
                        <div className="bg-white p-4 md:p-6 rounded-xl border border-slate-200 shadow-sm space-y-4">
                            <h3 className="text-sm font-black text-slate-500 uppercase flex items-center gap-2"><Sliders size={16} /> {text.filter}</h3>
                            <div className="space-y-3">
                                <FilterControl label={text.highpass} state={hpFilter} onChange={setHpFilter} minFreq={200} />
                                <FilterControl label={text.bandpass} state={bpFilter} onChange={setBpFilter} minFreq={100} />
                                <FilterControl label={text.lowpass} state={lpFilter} onChange={setLpFilter} minFreq={500} />
                            </div>
                        </div>

                        {/* Envelope Section */}
                        <div className="bg-white p-4 md:p-6 rounded-xl border border-slate-200 shadow-sm space-y-5">
                            <h3 className="text-sm font-black text-slate-500 uppercase flex items-center gap-2"><Activity size={16} /> {text.envelope}</h3>
                            <div className="space-y-4">
                                <div className="space-y-1"><div className="flex justify-between text-xs text-slate-500 font-bold"><span>{text.duration}</span><span>{duration} ms</span></div><input type="range" min="20" max="1000" value={duration} onChange={e => setDuration(Number(e.target.value))} className="w-full h-2 bg-slate-200 rounded-full appearance-none accent-indigo-500" /></div>
                                <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                                    <div className="space-y-1"><div className="flex justify-between text-xs text-slate-500 font-bold"><span>{text.attack}</span><span>{attack} ms</span></div><input type="range" min="0" max="200" value={attack} onChange={e => setAttack(Number(e.target.value))} className="w-full h-2 bg-slate-200 rounded-full appearance-none accent-indigo-500" /></div>
                                    <div className="space-y-1"><div className="flex justify-between text-xs text-slate-500 font-bold"><span>{text.decay}</span><span>{decay} ms</span></div><input type="range" min="0" max="200" value={decay} onChange={e => setDecay(Number(e.target.value))} className="w-full h-2 bg-slate-200 rounded-full appearance-none accent-indigo-500" /></div>
                                    <div className="space-y-1"><div className="flex justify-between text-xs text-slate-500 font-bold"><span>{text.sustain}</span><span>{Math.round(sustain * 100)}%</span></div><input type="range" min="0" max="1" step="0.01" value={sustain} onChange={e => setSustain(Number(e.target.value))} className="w-full h-2 bg-slate-200 rounded-full appearance-none accent-indigo-500" /></div>
                                    <div className="space-y-1"><div className="flex justify-between text-xs text-slate-500 font-bold"><span>{text.release}</span><span>{release} ms</span></div><input type="range" min="0" max="500" value={release} onChange={e => setRelease(Number(e.target.value))} className="w-full h-2 bg-slate-200 rounded-full appearance-none accent-indigo-500" /></div>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Visualizer & Action Column */}
                    <div className="lg:col-span-2 flex flex-col gap-4">
                        <div className="flex-1 min-h-[200px] bg-slate-900 rounded-2xl border border-slate-700 relative overflow-hidden shadow-inner group">
                            <canvas ref={canvasRef} width={800} height={400} className="w-full h-full object-cover opacity-80" />
                            <div className="absolute top-4 right-4 flex flex-col items-end gap-1 font-black">
                                {transientOn && <span className="bg-amber-500/20 text-amber-400 px-2 py-1 rounded text-xs backdrop-blur font-mono border border-amber-500/30">{text.transientOn}</span>}
                                {hpFilter.on && <span className="bg-black/50 text-cyan-400 px-2 py-1 rounded text-xs backdrop-blur font-mono">HP {hpFilter.freq}Hz</span>}
                                {bpFilter.on && <span className="bg-black/50 text-cyan-400 px-2 py-1 rounded text-xs backdrop-blur font-mono">BP {bpFilter.freq}Hz</span>}
                                {lpFilter.on && <span className="bg-black/50 text-cyan-400 px-2 py-1 rounded text-xs backdrop-blur font-mono">LP {lpFilter.freq}Hz</span>}
                            </div>
                        </div>
                        <div className="md:h-24 bg-white rounded-2xl border border-slate-300 p-4 md:p-6 flex flex-col md:flex-row md:items-center justify-between gap-3 shadow-sm">
                            <div className="flex items-center gap-6">
                                <div className="flex flex-col gap-1">
                                    <span className="text-xs font-black text-slate-400 uppercase tracking-tighter">{text.outputGain}</span>
                                    <div className="flex items-center gap-3">
                                        <Volume2 size={20} className="text-slate-500" />
                                        <input type="range" min="0" max="2" step="0.1" value={gain} onChange={e => setGain(Number(e.target.value))} className="flex-1 md:flex-none md:w-32 h-2 bg-slate-200 rounded-full appearance-none accent-slate-600" />
                                        <span className="text-sm font-black text-slate-900 w-10">{Math.round(gain * 100)}%</span>
                                    </div>
                                </div>
                            </div>
                            <div className="flex gap-2 md:gap-4 [&>button]:whitespace-nowrap [&>button]:justify-center max-md:[&>button]:flex-1 max-md:[&>button]:px-4">
                                <button onClick={handleGenerateAndPlay} className="px-8 py-4 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-black flex items-center gap-2 shadow-lg transition-all active:scale-95 text-base">
                                    <Play size={20} fill="currentColor" /> {isPlaying ? text.playing : text.generateAndPlay}
                                </button>
                                <button onClick={handleSave} className="px-8 py-4 bg-white border border-slate-300 text-slate-900 hover:bg-slate-50 rounded-xl font-black flex items-center gap-2 transition-all active:scale-95 text-base">
                                    <Save size={20} /> {text.saveToRack}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>}
        </>
    );
};

export default React.memo(ConsonantGeneratorTab);
