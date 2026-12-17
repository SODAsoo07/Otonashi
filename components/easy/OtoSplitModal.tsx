import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Loader2, Scissors, Upload, X } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import { getLanguageAdapter, type VoicebankLanguageId } from '../../packages/engine-renderer/src/voicebank/languageAdapter';
import {
  decodeOtoText,
  matchFilenameToConsonantKey,
  matchFilenameToVowelKey,
  otoCutoffEndMs,
  parseOtoIni,
} from '../../packages/engine-renderer/src/voicebank/otoParser';
import { analyzeSource } from '../../packages/engine-renderer/src/voicebank/analysis';
import type { RegisteredAudioInput } from './VoicebankImportModal';

interface OtoSplitModalProps {
  audioContext: AudioContext;
  languageId: VoicebankLanguageId;
  onRegisterAudioBuffers: (items: RegisteredAudioInput[]) => string[];
  onApplySplits: (result: {
    vowelSources: Record<string, string>;
    consonantSources: Record<string, string>;
    defaultVowelId?: string;
  }) => void;
  onClose: () => void;
}

interface DecodedWavItem {
  fileName: string;
  samples: Float32Array;
  sampleRate: number;
  durationMs: number;
}

const TEXT = {
  ko: {
    title: 'OTO + WAV 자·모음 자동 분할',
    subtitle: 'WAV 파일과 oto.ini(파일 첨부 또는 텍스트 붙여넣기)를 넣으면 offset·preutterance·consonant·cutoff 기준으로 자음과 모음 구간을 자동 분리해 각 슬롯에 배치합니다.',
    pickWavs: 'WAV 파일 선택 (복수 가능)',
    pickOto: 'oto.ini 파일 선택',
    dropHint: 'WAV 파일과 oto.ini 파일을 한 번에 끌어다 놓을 수도 있습니다.',
    otoTextLabel: '또는 oto.ini 내용 붙여넣기',
    otoPlaceholder: 'a.wav=あ,100,60,-400,10,5\nka.wav=か,120,150,-420,90,30',
    loadedWavs: (n: number) => `불러온 WAV ${n}개`,
    previewTitle: '자동 분할 미리보기',
    noMatch: 'WAV 파일과 일치하는 oto.ini 항목을 찾지 못했습니다. 파일명이 oto.ini와 일치하는지 확인해 주세요.',
    extractVowels: '모음 구간 적용',
    extractConsonants: '자음 구간 적용',
    apply: (v: number, c: number) => `모음 ${v}개 · 자음 ${c}개 적용`,
    cancel: '취소',
  },
  en: {
    title: 'Auto-Split Vowels & Consonants via oto.ini',
    subtitle: 'Provide WAV file(s) and an oto.ini file (or pasted lines) to automatically separate consonant (offset..preutterance) and vowel (consonant..cutoff) regions into individual slots.',
    pickWavs: 'Choose WAV file(s)',
    pickOto: 'Choose oto.ini file',
    dropHint: 'Or drag and drop WAV files and oto.ini together here.',
    otoTextLabel: 'Or paste oto.ini lines',
    otoPlaceholder: 'a.wav=a,100,60,-400,10,5\nka.wav=ka,120,150,-420,90,30',
    loadedWavs: (n: number) => `${n} WAV file(s) loaded`,
    previewTitle: 'Auto-split preview',
    noMatch: 'No matching oto.ini entries found for the loaded WAV files. Check that filenames match.',
    extractVowels: 'Apply vowel segments',
    extractConsonants: 'Apply consonant segments',
    apply: (v: number, c: number) => `Apply ${v} vowels & ${c} consonants`,
    cancel: 'Cancel',
  },
  ja: {
    title: 'oto.ini + WAV から子音・母音を自動分割',
    subtitle: 'WAV ファイルと oto.ini (ファイルまたは貼り付け) を入力すると、offset・先行発声・固定範囲・ブランクから子音区間と母音区間を自動分離して割り当てます。',
    pickWavs: 'WAV ファイルを選択 (複数可)',
    pickOto: 'oto.ini ファイルを選択',
    dropHint: 'WAV ファイルと oto.ini をまとめてドラッグ＆ドロップすることもできます。',
    otoTextLabel: 'または oto.ini の内容を貼り付け',
    otoPlaceholder: 'a.wav=あ,100,60,-400,10,5\nka.wav=か,120,150,-420,90,30',
    loadedWavs: (n: number) => `読み込み済み WAV ${n} 件`,
    previewTitle: '自動分割プレビュー',
    noMatch: '読み込んだ WAV に一致する oto.ini 項目が見つかりませんでした。ファイル名をご確認ください。',
    extractVowels: '母音区間を割り当て',
    extractConsonants: '子音区間を割り当て',
    apply: (v: number, c: number) => `母音 ${v} 件・子音 ${c} 件を適用`,
    cancel: 'キャンセル',
  },
} as const;

const monoFromBuffer = (buffer: AudioBuffer): Float32Array => {
  const out = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i] += d[i] / buffer.numberOfChannels;
  }
  return out;
};

const applyFade = (x: Float32Array, sr: number, ms: number) => {
  const n = Math.min(Math.round((ms / 1000) * sr), Math.floor(x.length / 4));
  for (let i = 0; i < n; i++) {
    const w = i / n;
    x[i] *= w;
    x[x.length - 1 - i] *= w;
  }
};

const OtoSplitModal: React.FC<OtoSplitModalProps> = ({
  audioContext,
  languageId,
  onRegisterAudioBuffers,
  onApplySplits,
  onClose,
}) => {
  const { language } = useLanguage();
  const t = TEXT[language];
  const adapter = getLanguageAdapter(languageId);
  const wavRef = useRef<HTMLInputElement>(null);
  const otoRef = useRef<HTMLInputElement>(null);

  const [decoding, setDecoding] = useState(false);
  const [wavs, setWavs] = useState<DecodedWavItem[]>([]);
  const [otoText, setOtoText] = useState('');
  const [wantVowels, setWantVowels] = useState(true);
  const [wantConsonants, setWantConsonants] = useState(true);
  const [dragOver, setDragOver] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleWavFiles = async (picked: File[]) => {
    if (picked.length === 0) return;
    setDecoding(true);
    try {
      if (audioContext.state === 'suspended') await audioContext.resume();
      const items: DecodedWavItem[] = [];
      for (const f of picked) {
        try {
          const buf = await audioContext.decodeAudioData(await f.arrayBuffer());
          const mono = monoFromBuffer(buf);
          items.push({
            fileName: f.name,
            samples: mono,
            sampleRate: buf.sampleRate,
            durationMs: (mono.length / buf.sampleRate) * 1000,
          });
        } catch {
          // Skip undecodable audio
        }
      }
      setWavs(prev => {
        const byName = new Map(prev.map(p => [p.fileName.toLowerCase(), p]));
        for (const it of items) byName.set(it.fileName.toLowerCase(), it);
        return Array.from(byName.values());
      });
    } finally {
      setDecoding(false);
    }
  };

  const handleOtoFile = async (file: File) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    setOtoText(decodeOtoText(bytes));
  };

  const handleDropFiles = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const dropped: File[] = e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
    if (dropped.length === 0) return;
    const otoFile = dropped.find(f => /\.(ini|txt)$/i.test(f.name) || f.name.toLowerCase() === 'oto.ini');
    const audioFiles = dropped.filter(f => f !== otoFile && (/\.(wav|mp3|ogg|flac|m4a)$/i.test(f.name) || f.type.startsWith('audio/')));
    if (otoFile) await handleOtoFile(otoFile);
    if (audioFiles.length > 0) await handleWavFiles(audioFiles);
  };

  const matchedSplits = useMemo(() => {
    const entries = parseOtoIni(otoText);
    if (entries.length === 0 || wavs.length === 0) return [];
    const wavByName = new Map(wavs.map(w => [w.fileName.toLowerCase(), w]));
    const out: Array<{
      fileName: string;
      alias: string;
      vowelKey: string | null;
      consonantKey: string | null;
      cStartMs: number;
      cEndMs: number;
      vStartMs: number;
      vEndMs: number;
      wav: DecodedWavItem;
    }> = [];

    for (const entry of entries) {
      const wav = wavByName.get(entry.filename.toLowerCase()) ?? (wavs.length === 1 ? wavs[0] : undefined);
      if (!wav) continue;
      const vKey = matchFilenameToVowelKey(entry.alias, languageId) ?? matchFilenameToVowelKey(entry.filename, languageId);
      const cKey = matchFilenameToConsonantKey(entry.alias, languageId) ?? matchFilenameToConsonantKey(entry.filename, languageId);
      const isBareVowel = Boolean(vKey && !cKey);

      const cStartMs = Math.max(0, entry.offsetMs);
      const cEndMs = cKey
        ? Math.min(wav.durationMs, cStartMs + Math.max(25, entry.preutterMs > 10 ? entry.preutterMs + 5 : 95))
        : cStartMs;

      const vStartMs = isBareVowel
        ? Math.max(0, entry.offsetMs)
        : Math.max(entry.offsetMs + entry.consonantMs, entry.offsetMs + entry.preutterMs + 15);
      let vEndMs = otoCutoffEndMs(entry, wav.durationMs);
      if (vEndMs - vStartMs < 260) {
        const a = analyzeSource(wav.samples, wav.sampleRate, { skipPitch: true });
        const audibleEndMs = (a.end / wav.sampleRate) * 1000;
        if (audibleEndMs > vEndMs + 20) vEndMs = Math.min(audibleEndMs, vStartMs + 1200);
      }

      if ((vKey && vEndMs - vStartMs >= 40) || (cKey && cEndMs - cStartMs >= 15)) {
        out.push({
          fileName: wav.fileName,
          alias: entry.alias,
          vowelKey: vKey && vEndMs - vStartMs >= 40 ? vKey : null,
          consonantKey: cKey && cEndMs - cStartMs >= 15 ? cKey : null,
          cStartMs: Math.round(cStartMs),
          cEndMs: Math.round(cEndMs),
          vStartMs: Math.round(vStartMs),
          vEndMs: Math.round(vEndMs),
          wav,
        });
      }
    }
    return out;
  }, [otoText, wavs, languageId]);

  const uniqueVowelSplits = useMemo(() => {
    const map = new Map<string, (typeof matchedSplits)[number]>();
    for (const s of matchedSplits) {
      if (!s.vowelKey) continue;
      const existing = map.get(s.vowelKey);
      // Prefer bare vowel entries or longer vowel spans.
      if (!existing || (!s.consonantKey && existing.consonantKey) || (s.vEndMs - s.vStartMs > existing.vEndMs - existing.vStartMs)) {
        map.set(s.vowelKey, s);
      }
    }
    return Array.from(map.values());
  }, [matchedSplits]);

  const uniqueConsSplits = useMemo(() => {
    const map = new Map<string, (typeof matchedSplits)[number]>();
    for (const s of matchedSplits) {
      if (s.consonantKey && !map.has(s.consonantKey)) map.set(s.consonantKey, s);
    }
    return Array.from(map.values());
  }, [matchedSplits]);

  const handleApply = () => {
    const toRegister: RegisteredAudioInput[] = [];
    const vIdx: Record<string, number> = {};
    const cIdx: Record<string, number> = {};

    if (wantVowels) {
      for (const s of uniqueVowelSplits) {
        if (!s.vowelKey) continue;
        const sr = s.wav.sampleRate;
        const i0 = Math.max(0, Math.min(s.wav.samples.length - 1, Math.round((s.vStartMs / 1000) * sr)));
        const i1 = Math.max(i0 + 1, Math.min(s.wav.samples.length, Math.round((s.vEndMs / 1000) * sr)));
        const seg = s.wav.samples.slice(i0, i1);
        applyFade(seg, sr, 5);
        vIdx[s.vowelKey] = toRegister.length;
        toRegister.push({ name: `oto_v_${s.vowelKey}_${s.fileName}`, samples: seg, sampleRate: sr });
      }
    }
    if (wantConsonants) {
      for (const s of uniqueConsSplits) {
        if (!s.consonantKey) continue;
        const sr = s.wav.sampleRate;
        const i0 = Math.max(0, Math.min(s.wav.samples.length - 1, Math.round((s.cStartMs / 1000) * sr)));
        const i1 = Math.max(i0 + 1, Math.min(s.wav.samples.length, Math.round((s.cEndMs / 1000) * sr)));
        const seg = s.wav.samples.slice(i0, i1);
        applyFade(seg, sr, 3);
        cIdx[s.consonantKey] = toRegister.length;
        toRegister.push({ name: `oto_c_${s.consonantKey}_${s.fileName}`, samples: seg, sampleRate: sr });
      }
    }
    if (toRegister.length === 0) return;
    const ids = onRegisterAudioBuffers(toRegister);
    const vowelSources: Record<string, string> = {};
    for (const [k, idx] of Object.entries(vIdx)) vowelSources[k] = ids[idx];
    const consonantSources: Record<string, string> = {};
    for (const [k, idx] of Object.entries(cIdx)) consonantSources[k] = ids[idx];
    const defaultVowelId = vowelSources.a ?? vowelSources.aa ?? Object.values(vowelSources)[0];
    onApplySplits({ vowelSources, consonantSources, defaultVowelId });
    onClose();
  };

  const applyVCount = wantVowels ? uniqueVowelSplits.length : 0;
  const applyCCount = wantConsonants ? uniqueConsSplits.length : 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-testid="easy-oto-split-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        onDragOver={e => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={e => void handleDropFiles(e)}
        className={`flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border bg-white shadow-2xl transition-colors ${dragOver ? 'border-indigo-400 ring-2 ring-indigo-300' : 'border-slate-200'}`}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-4">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-black text-slate-800">
              <Scissors size={16} className="text-indigo-500" /> {t.title}
            </h3>
            <p className="mt-1 text-[11px] font-bold leading-relaxed text-slate-500">{t.subtitle}</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700">
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5 custom-scrollbar">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => wavRef.current?.click()}
              disabled={decoding}
              className="flex items-center justify-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2.5 text-xs font-black text-indigo-700 hover:bg-indigo-100 disabled:opacity-40"
            >
              {decoding ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />} {t.pickWavs}
            </button>
            <button
              type="button"
              onClick={() => otoRef.current?.click()}
              className="flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-xs font-black text-slate-700 hover:bg-slate-50"
            >
              <FileText size={14} /> {t.pickOto}
            </button>
            <input
              ref={wavRef}
              type="file"
              multiple
              accept=".wav,.mp3,audio/*"
              className="hidden"
              onChange={e => {
                const picked: File[] = e.target.files ? Array.from(e.target.files) : [];
                e.target.value = '';
                void handleWavFiles(picked);
              }}
            />
            <input
              ref={otoRef}
              type="file"
              accept=".ini,.txt"
              className="hidden"
              onChange={e => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void handleOtoFile(f);
              }}
            />
          </div>
          <p className={`rounded-xl border border-dashed px-3 py-2 text-center text-[11px] font-bold transition-colors ${dragOver ? 'border-indigo-400 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-slate-50/70 text-slate-400'}`}>
            {t.dropHint}
          </p>

          {wavs.length > 0 && (
            <p className="text-[11px] font-black text-emerald-700">{t.loadedWavs(wavs.length)}</p>
          )}

          <label className="block space-y-1">
            <span className="text-[11px] font-black text-slate-500">{t.otoTextLabel}</span>
            <textarea
              rows={4}
              value={otoText}
              onChange={e => setOtoText(e.target.value)}
              placeholder={t.otoPlaceholder}
              className="w-full rounded-xl border border-slate-300 p-2.5 font-mono text-[11px] font-bold text-slate-700"
            />
          </label>

          <div className="flex flex-wrap gap-4 text-xs font-bold text-slate-700">
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={wantVowels} onChange={e => setWantVowels(e.target.checked)} />
              {t.extractVowels} ({uniqueVowelSplits.length}/{adapter.vowels.length})
            </label>
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={wantConsonants} onChange={e => setWantConsonants(e.target.checked)} />
              {t.extractConsonants} ({uniqueConsSplits.length}/{adapter.consonants.length})
            </label>
          </div>

          {wavs.length > 0 && otoText.trim() && (
            <div className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <span className="text-[11px] font-black text-slate-600">{t.previewTitle}</span>
              {matchedSplits.length === 0 ? (
                <p className="text-[11px] font-bold text-amber-700">{t.noMatch}</p>
              ) : (
                <div className="max-h-40 space-y-1 overflow-y-auto pr-1 text-[10px] font-bold text-slate-600 custom-scrollbar">
                  {matchedSplits.slice(0, 30).map((s, idx) => (
                    <div key={idx} className="flex items-center justify-between gap-2 rounded bg-white px-2 py-1">
                      <span className="truncate font-mono text-slate-700">{s.fileName} ({s.alias})</span>
                      <span className="shrink-0 text-indigo-600">
                        {s.consonantKey ? `C[${s.consonantKey}]: ${s.cStartMs}-${s.cEndMs}ms ` : ''}
                        {s.vowelKey ? `V[${s.vowelKey}]: ${s.vStartMs}-${s.vEndMs}ms` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <button type="button" onClick={onClose} className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-black text-slate-600 hover:bg-slate-100">
            {t.cancel}
          </button>
          <button
            type="button"
            data-testid="easy-oto-split-apply"
            disabled={applyVCount + applyCCount === 0}
            onClick={handleApply}
            className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-black text-white shadow-sm hover:bg-indigo-700 disabled:opacity-40"
          >
            {t.apply(applyVCount, applyCCount)}
          </button>
        </div>
      </div>
    </div>
  );
};

export default OtoSplitModal;
