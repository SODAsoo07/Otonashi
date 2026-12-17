import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Activity } from 'lucide-react';
import JSZip from 'jszip';
import { useLanguage } from '../../contexts/LanguageContext';
import { useAppFeedback } from '../../contexts/AppFeedbackContext';
import { AudioFile } from '../../types';
import { AudioUtils } from '../../utils/audioUtils';

interface FrqPanelProps {
    activeFile: AudioFile | undefined;
    files: AudioFile[];
}

const STEP_SAMPLES = 256;
const WINDOW_MS = 30;

const TEXT = {
    ko: {
        title: 'FRQ (UTAU 피치 데이터)',
        hint: '현재 파일의 F0 곡선을 확인하고 UTAU용 .frq로 저장합니다. 간편 모드에서는 내보낼 때 자동 생성됩니다.',
        detected: '검출 F0',
        notDetected: '미검출',
        interpolate: 'F0 보간 (무성·호흡 구간을 부드럽게)',
        forcePitch: '강제 피치 적용',
        single: '현재 파일 .frq 저장',
        zip: '보관함 전체 .frq ZIP',
        zipBusy: 'FRQ ZIP 생성 중...',
        noZipData: 'ZIP에 담을 FRQ 데이터가 없습니다.',
        noFile: '파일을 선택하세요',
    },
    en: {
        title: 'FRQ (UTAU pitch data)',
        hint: 'Check the F0 curve of the current file and save it as a UTAU .frq. Easy mode generates these automatically on export.',
        detected: 'Detected F0',
        notDetected: 'Not detected',
        interpolate: 'F0 interpolation (smooth unvoiced/breathy parts)',
        forcePitch: 'Force pitch',
        single: 'Save current file .frq',
        zip: 'All rack files .frq ZIP',
        zipBusy: 'Building FRQ ZIP...',
        noZipData: 'No FRQ data to include in the ZIP.',
        noFile: 'Select a file',
    },
    ja: {
        title: 'FRQ (UTAU ピッチデータ)',
        hint: '現在のファイルの F0 曲線を確認し、UTAU 用 .frq として保存します。簡単モードでは書き出し時に自動生成されます。',
        detected: '検出 F0',
        notDetected: '未検出',
        interpolate: 'F0 補間 (無声・息の区間を滑らかに)',
        forcePitch: '強制ピッチ適用',
        single: '現在のファイルの .frq を保存',
        zip: 'ラック全体の .frq ZIP',
        zipBusy: 'FRQ ZIP 生成中...',
        noZipData: 'ZIP に含める FRQ データがありません。',
        noFile: 'ファイルを選択してください',
    },
} as const;

const frqName = (file: AudioFile) => `${file.name.replace(/\.[^/.]+$/, '')}_wav.frq`;

const downloadBlob = (blob: Blob, name: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
};

const FrqPanel: React.FC<FrqPanelProps> = ({ activeFile, files }) => {
    const { language } = useLanguage();
    const feedback = useAppFeedback();
    const text = TEXT[language];
    const [interpolate, setInterpolate] = useState(false);
    const [forcePitchOn, setForcePitchOn] = useState(false);
    const [forcePitch, setForcePitch] = useState(261.6);
    const [zipBusy, setZipBusy] = useState(false);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const workerRef = useRef<Worker | null>(null);
    const msgIdRef = useRef(0);
    const pendingRef = useRef(new Map<number, { resolve: (buffer: ArrayBuffer | null) => void; reject: (err: Error) => void }>());
    const cacheRef = useRef(new Map<string, ArrayBuffer>());
    const force = forcePitchOn ? forcePitch : null;

    const detectedHz = useMemo(() => (activeFile ? Math.round(AudioUtils.detectFundamentalPitch(activeFile.buffer) || 0) : 0), [activeFile]);
    const curve = useMemo(
        () => (activeFile ? AudioUtils.detectPitchCurve(activeFile.buffer, WINDOW_MS, STEP_SAMPLES, interpolate, force) : []),
        [activeFile, interpolate, force],
    );

    useEffect(() => () => {
        workerRef.current?.terminate();
        workerRef.current = null;
        pendingRef.current.clear();
    }, []);

    const requestFrq = useCallback((samples: Float32Array, sampleRate: number) => {
        if (!workerRef.current) {
            workerRef.current = new Worker(new URL('../../utils/frqZipWorker.ts', import.meta.url), { type: 'module' });
            workerRef.current.onmessage = (e: MessageEvent) => {
                const { id, buffer, error } = e.data || {};
                const pending = pendingRef.current.get(id);
                if (!pending) return;
                pendingRef.current.delete(id);
                if (error) pending.reject(new Error(error));
                else pending.resolve(buffer ?? null);
            };
        }
        const id = ++msgIdRef.current;
        return new Promise<ArrayBuffer | null>((resolve, reject) => {
            pendingRef.current.set(id, { resolve, reject });
            workerRef.current!.postMessage(
                { id, samples, sampleRate, windowMs: WINDOW_MS, stepSamples: STEP_SAMPLES, interpolate, forcePitch: force },
                [samples.buffer],
            );
        });
    }, [interpolate, force]);

    useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d', { alpha: false });
        if (!canvas || !ctx) return;
        const { width: w, height: h } = canvas;
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(0, 0, w, h);
        if (!activeFile) return;

        const data = activeFile.buffer.getChannelData(0);
        const step = Math.ceil(data.length / w);
        const amp = h / 2;
        ctx.beginPath();
        ctx.strokeStyle = '#60a5fa';
        ctx.lineWidth = 1;
        for (let i = 0; i < w; i++) {
            let min = 1.0, max = -1.0;
            const end = Math.min((i + 1) * step, data.length);
            for (let j = i * step; j < end; j++) {
                if (data[j] < min) min = data[j];
                if (data[j] > max) max = data[j];
            }
            ctx.moveTo(i, amp + min * amp);
            ctx.lineTo(i, amp + max * amp);
        }
        ctx.stroke();

        if (curve.length > 0) {
            ctx.beginPath();
            ctx.strokeStyle = '#ef4444';
            ctx.lineWidth = 2;
            curve.forEach((pt, idx) => {
                const x = (pt.t / activeFile.buffer.duration) * w;
                const y = Math.max(0, Math.min(h, h - ((pt.f0 - 50) / 950) * h));
                if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            });
            ctx.stroke();
        }
    }, [activeFile, curve]);

    const handleSingle = () => {
        if (!activeFile || curve.length === 0) return;
        downloadBlob(new Blob([AudioUtils.generateFrqBuffer(curve, STEP_SAMPLES)], { type: 'application/octet-stream' }), frqName(activeFile));
    };

    const handleZip = async () => {
        if (files.length === 0 || zipBusy) return;
        setZipBusy(true);
        try {
            const zip = new JSZip();
            const used = new Set<string>();
            for (const file of files) {
                const key = `${file.id}:${file.buffer.length}:${file.buffer.sampleRate}:${interpolate ? 'i1' : 'i0'}:${force ?? 'auto'}`;
                let frq = cacheRef.current.get(key) ?? null;
                if (!frq) {
                    try {
                        frq = await requestFrq(file.buffer.getChannelData(0).slice(), file.buffer.sampleRate);
                    } catch {
                        frq = null;
                    }
                    if (!frq) continue;
                    cacheRef.current.set(key, frq);
                    if (cacheRef.current.size > 80) {
                        const oldest = cacheRef.current.keys().next().value;
                        if (oldest) cacheRef.current.delete(oldest);
                    }
                }
                let name = frqName(file);
                for (let i = 1; used.has(name); i++) name = frqName(file).replace(/_wav\.frq$/, `_${i}_wav.frq`);
                used.add(name);
                zip.file(name, frq);
            }
            if (Object.keys(zip.files).length === 0) {
                feedback.toast(text.noZipData, 'warning');
                return;
            }
            downloadBlob(await zip.generateAsync({ type: 'blob' }), `otonashi_frq_${Date.now()}.zip`);
        } finally {
            setZipBusy(false);
        }
    };

    return (
        <div className="space-y-4" data-testid="studio-frq-panel">
            <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-2"><Activity size={12} /> {text.title}</h3>
            <p className="text-[10px] text-slate-500 font-bold leading-tight">{text.hint}</p>

            <div className="relative h-28 rounded-xl border border-slate-700 bg-slate-900 overflow-hidden">
                <canvas ref={canvasRef} width={760} height={224} className="w-full h-full" />
                {!activeFile && <div className="absolute inset-0 flex items-center justify-center text-[10px] font-black text-slate-500">{text.noFile}</div>}
            </div>

            <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-black text-slate-700">
                <span className="text-[10px] text-slate-400">{text.detected}</span>
                <span>{detectedHz ? `${detectedHz} Hz` : text.notDetected}</span>
            </div>

            <label className={`flex items-center gap-2 text-xs font-bold text-slate-700 ${forcePitchOn ? 'opacity-50' : 'cursor-pointer'}`}>
                <input type="checkbox" checked={interpolate} disabled={forcePitchOn} onChange={e => setInterpolate(e.target.checked)} className="accent-pink-500" />
                {text.interpolate}
            </label>
            <div className="flex items-center gap-2">
                <label className="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
                    <input type="checkbox" checked={forcePitchOn} onChange={e => setForcePitchOn(e.target.checked)} className="accent-pink-500" />
                    {text.forcePitch}
                </label>
                <input
                    type="number"
                    step="0.1"
                    min={50}
                    max={2000}
                    value={forcePitch}
                    disabled={!forcePitchOn}
                    onChange={e => setForcePitch(Number(e.target.value))}
                    className="w-20 px-2 py-0.5 text-xs border border-slate-300 rounded font-bold text-slate-700 text-center disabled:bg-slate-100 disabled:text-slate-400"
                />
                <span className="text-[10px] font-bold text-slate-400">Hz</span>
            </div>

            <div className="grid grid-cols-2 gap-2">
                <button
                    data-testid="studio-frq-download"
                    onClick={handleSingle}
                    disabled={!activeFile || curve.length === 0}
                    className="py-2 rounded-lg text-xs font-black bg-pink-500 hover:bg-pink-600 text-white disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-1.5"
                >
                    <Download size={13} /> {text.single}
                </button>
                <button
                    onClick={handleZip}
                    disabled={files.length === 0 || zipBusy}
                    className="py-2 rounded-lg text-xs font-black bg-slate-800 hover:bg-slate-900 text-white disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-1.5"
                >
                    <Download size={13} /> {zipBusy ? text.zipBusy : text.zip}
                </button>
            </div>
        </div>
    );
};

export default FrqPanel;
