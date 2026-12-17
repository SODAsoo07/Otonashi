import React, { useMemo, useState } from 'react';
import { Music } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import { AudioFile } from '../../types';
import { AudioUtils } from '../../utils/audioUtils';
import MultiSelectDropdown from '../ui/MultiSelectDropdown';
import RangeControl from '../ui/RangeControl';
import { renderPitchTune, type PitchTuneMode } from '../../packages/engine-renderer/src/web/pitchTune';

interface PitchTunePanelProps {
    activeFile: AudioFile | undefined;
    files: AudioFile[];
    onAddToRack: (buffer: AudioBuffer, name: string, options?: { skipPrompt?: boolean }) => void | Promise<string | null>;
}

const TEXT = {
    ko: {
        title: '피치 튜닝',
        hint: '파일의 기본 주파수(F0)를 찾아 목표 음고로 옮기고, 결과를 보관함에 새 파일로 저장합니다.',
        detected: '검출 F0',
        notDetected: '미검출',
        target: '목표 음고',
        modeLabel: '방식',
        highQuality: '음질 우선 (길이 변함)',
        highQualityHint: '재생 속도로 옮깁니다. 높이면 짧아지고 낮추면 길어집니다.',
        lengthPreserve: '길이 보존 (OLA)',
        lengthPreserveHint: '길이는 그대로지만 약간의 위상 잡음이 생길 수 있습니다.',
        applyActive: '현재 파일 튜닝 → 보관함',
        batchTitle: '여러 파일 일괄 튜닝',
        batchHint: '파일마다 F0를 따로 검출해 같은 목표 음고로 맞춥니다.',
        filePlaceholder: '파일 선택',
        noFiles: '보관함이 비어 있습니다.',
        selectAll: '전체 선택',
        clear: '선택 해제',
        selected: (n: number) => `${n}개 선택됨`,
        applyBatch: (n: number) => `${n}개 일괄 튜닝 → 보관함`,
        skipped: (names: string) => `F0를 찾지 못해 건너뜀: ${names}`,
        busy: '처리 중...',
    },
    en: {
        title: 'Pitch Tuning',
        hint: 'Detects the fundamental (F0) of a file, moves it to a target pitch, and saves the result to the rack as a new file.',
        detected: 'Detected F0',
        notDetected: 'Not detected',
        target: 'Target pitch',
        modeLabel: 'Method',
        highQuality: 'Quality first (length changes)',
        highQualityHint: 'Shifts by playback rate. Higher pitch gets shorter, lower gets longer.',
        lengthPreserve: 'Keep length (OLA)',
        lengthPreserveHint: 'Keeps the length but may add slight phasing artifacts.',
        applyActive: 'Tune current file → rack',
        batchTitle: 'Batch tuning',
        batchHint: 'Detects F0 per file and moves each one to the same target pitch.',
        filePlaceholder: 'Select files',
        noFiles: 'The rack is empty.',
        selectAll: 'Select all',
        clear: 'Clear',
        selected: (n: number) => `${n} selected`,
        applyBatch: (n: number) => `Tune ${n} file(s) → rack`,
        skipped: (names: string) => `Skipped, no F0 found: ${names}`,
        busy: 'Processing...',
    },
    ja: {
        title: 'ピッチチューニング',
        hint: 'ファイルの基本周波数(F0)を検出して目標の音高に移し、結果をラックに新しいファイルとして保存します。',
        detected: '検出 F0',
        notDetected: '未検出',
        target: '目標の音高',
        modeLabel: '方式',
        highQuality: '音質優先 (長さが変わる)',
        highQualityHint: '再生速度で移します。上げると短く、下げると長くなります。',
        lengthPreserve: '長さ保持 (OLA)',
        lengthPreserveHint: '長さはそのままですが、わずかな位相ノイズが出ることがあります。',
        applyActive: '現在のファイルをチューニング → ラック',
        batchTitle: '複数ファイル一括チューニング',
        batchHint: 'ファイルごとに F0 を検出し、同じ目標の音高に合わせます。',
        filePlaceholder: 'ファイル選択',
        noFiles: 'ラックが空です。',
        selectAll: 'すべて選択',
        clear: '選択解除',
        selected: (n: number) => `${n}件選択`,
        applyBatch: (n: number) => `${n}件を一括チューニング → ラック`,
        skipped: (names: string) => `F0 が見つからずスキップ: ${names}`,
        busy: '処理中...',
    },
} as const;

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function noteNameForHz(hz: number): string {
    if (!(hz > 0)) return '';
    const midi = Math.round(69 + 12 * Math.log2(hz / 440));
    return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

const detectHz = (file: AudioFile): number => Math.round(AudioUtils.detectFundamentalPitch(file.buffer) || 0);

const PitchTunePanel: React.FC<PitchTunePanelProps> = ({ activeFile, files, onAddToRack }) => {
    const { language } = useLanguage();
    const text = TEXT[language];
    const [targetHz, setTargetHz] = useState(261.6);
    const [mode, setMode] = useState<PitchTuneMode>('length_preserve');
    const [batchIds, setBatchIds] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');

    const detectedHz = useMemo(() => (activeFile ? detectHz(activeFile) : 0), [activeFile]);
    const validBatchIds = batchIds.filter(id => files.some(f => f.id === id));

    const tuneFiles = async (targets: AudioFile[]) => {
        setBusy(true);
        setMessage('');
        const skipped: string[] = [];
        try {
            for (const file of targets) {
                const sourceHz = file === activeFile ? detectedHz : detectHz(file);
                if (!sourceHz) {
                    skipped.push(file.name);
                    continue;
                }
                const tuned = await renderPitchTune(file.buffer, { sourceHz, targetHz, mode });
                await onAddToRack(tuned, `${file.name}_Tune`, { skipPrompt: targets.length > 1 });
            }
        } finally {
            setBusy(false);
            if (skipped.length > 0) setMessage(text.skipped(skipped.join(', ')));
        }
    };

    const modes: Array<{ id: PitchTuneMode; label: string; hint: string }> = [
        { id: 'high_quality', label: text.highQuality, hint: text.highQualityHint },
        { id: 'length_preserve', label: text.lengthPreserve, hint: text.lengthPreserveHint },
    ];

    return (
        <div className="space-y-4" data-testid="studio-pitch-panel">
            <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-2"><Music size={12} /> {text.title}</h3>
            <p className="text-[10px] text-slate-500 font-bold leading-tight">{text.hint}</p>

            <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-black text-slate-700">
                <span className="text-[10px] text-slate-400">{text.detected}</span>
                <span data-testid="studio-pitch-detected">{detectedHz ? `${detectedHz} Hz (${noteNameForHz(detectedHz)})` : text.notDetected}</span>
            </div>

            <RangeControl label={`${text.target} · ${noteNameForHz(targetHz)}`} value={targetHz} min={50} max={1000} step={0.1} onChange={setTargetHz} unit="Hz" />

            <div className="space-y-2">
                <span className="text-[10px] font-black text-slate-400">{text.modeLabel}</span>
                {modes.map(option => (
                    <label key={option.id} className={`flex items-start gap-2 p-2 rounded-lg border cursor-pointer transition-all ${mode === option.id ? 'bg-sky-50 border-sky-200' : 'bg-slate-50 border-slate-200 opacity-70'}`}>
                        <input type="radio" name="studio-pitch-mode" checked={mode === option.id} onChange={() => setMode(option.id)} className="mt-0.5 accent-sky-500" />
                        <span className="flex flex-col">
                            <span className="text-xs font-bold text-slate-700">{option.label}</span>
                            <span className="text-[10px] text-slate-500 leading-tight">{option.hint}</span>
                        </span>
                    </label>
                ))}
            </div>

            <button
                data-testid="studio-pitch-apply"
                onClick={() => activeFile && tuneFiles([activeFile])}
                disabled={!activeFile || !detectedHz || busy}
                className="w-full py-2 rounded-lg text-xs font-black bg-sky-500 hover:bg-sky-600 text-white disabled:opacity-50 disabled:cursor-not-allowed transition-all"
            >
                {busy ? text.busy : text.applyActive}
            </button>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2">
                <h4 className="text-[10px] font-black text-slate-500">{text.batchTitle}</h4>
                <p className="text-[10px] text-slate-500 font-bold leading-tight">{text.batchHint}</p>
                <MultiSelectDropdown
                    className="w-full"
                    options={files.map(f => ({ value: f.id, label: f.name }))}
                    selectedValues={validBatchIds}
                    onChange={setBatchIds}
                    placeholder={files.length === 0 ? text.noFiles : text.filePlaceholder}
                    summaryLabel={text.selected}
                    emptyLabel={text.noFiles}
                    selectAllLabel={text.selectAll}
                    clearLabel={text.clear}
                />
                <button
                    onClick={() => tuneFiles(files.filter(f => validBatchIds.includes(f.id)))}
                    disabled={validBatchIds.length === 0 || busy}
                    className="w-full py-2 rounded-lg text-xs font-black bg-slate-800 hover:bg-slate-900 text-white disabled:opacity-50 disabled:cursor-not-allowed transition-all"
                >
                    {busy ? text.busy : text.applyBatch(validBatchIds.length)}
                </button>
            </div>
            {message && <p className="text-[10px] font-bold text-amber-700">{message}</p>}
        </div>
    );
};

export default PitchTunePanel;
