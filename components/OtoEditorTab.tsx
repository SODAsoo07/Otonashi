import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  FileAudio,
  FileText,
  FolderOpen,
  Loader2,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import type { AudioFile } from '../types';
import { triggerBlobDownload, encodeProjectWav } from '../utils/projectStorage';
import { otoLine } from '../packages/engine-renderer/src/voicebank/oto';
import {
  decodeOtoText,
  parseOtoIni,
  type ParsedOtoEntry,
} from '../packages/engine-renderer/src/voicebank/otoParser';
import { otoOverrideKey } from '../packages/engine-renderer/src/voicebank/packaging';
import { encodeShiftJis } from '../packages/engine-renderer/src/voicebank/sjis';
import OtoWaveformTuner from './easy/OtoWaveformTuner';

export interface OtoTabSession {
  token: number;
  source: 'easy' | 'manual';
  encoding: 'shift_jis' | 'utf-8';
  entries: ParsedOtoEntry[];
  wavBytesByPath: Record<string, Uint8Array>;
  /** Optional lazy WAV loader so large banks (e.g. 372 Korean WAVs) open instantaneously. */
  fetchWavBytes?: (filename: string) => Promise<Uint8Array | null>;
  initialPath?: string;
  initialAlias?: string;
  /** Optional subfolder prefix map so multi-pitch entries keep their exact folder name on export. */
  folderPrefixByEntryKey?: Record<string, string>;
}

interface OtoEditorTabProps {
  audioContext: AudioContext;
  files: AudioFile[];
  session: OtoTabSession | null;
  otoOverrides: Record<string, ParsedOtoEntry>;
  onOtoOverrideChange: (key: string, entry: ParsedOtoEntry) => void;
  onClearOtoOverrides: () => void;
  onReturnToEasy?: () => void;
  onImportFromEasy?: () => Promise<OtoTabSession | null>;
  isActive: boolean;
  /** Incremented when a project is imported/recovered so stale sessions are cleared. */
  resetKey?: number;
}

const TEXT = {
  ko: {
    title: '원음설정 (oto.ini)',
    subtitle: 'WAV 파형 위에서 오프셋·오버랩·선행발성·고정 범위·컷오프를 직접 드래그해 미세 조정합니다.',
    returnEasy: '간편 모드로 돌아가기',
    importEasy: '간편 모드에서 불러오기',
    importingEasy: '불러오는 중...',
    loadFiles: 'WAV / oto.ini 불러오기',
    loadFromRack: '보관함 음원으로 생성',
    exportOto: 'oto.ini 저장',
    resetAll: '수정 초기화',
    encoding: '인코딩',
    search: '별칭 / 파일명 검색...',
    dropHint: 'WAV와 oto.ini 파일을 여기에 드래그해서 놓으세요.',
    emptyTitle: '불러온 원음설정 항목이 없습니다',
    emptyDesc: 'WAV + oto.ini 파일을 직접 불러오거나, 보관함 음원으로 새 항목을 만들거나, 간편 모드의 내보내기 미리보기에서 바로 열 수 있습니다.',
    missingWav: (name: string) => `${name} WAV 파일을 찾을 수 없습니다. 같은 폴더의 WAV 파일을 함께 불러와 주세요.`,
    edited: '수정됨',
    prev: '이전',
    next: '다음',
    linePreview: '현재 oto.ini 라인',
    countSummary: (total: number, edited: number) => `총 ${total}개 · 수정 ${edited}건`,
    easyBadge: '간편 모드 연동 중 — ZIP 내보내기 시 자동 반영',
    noMatch: '검색 결과가 없습니다.',
    selectEntry: '왼쪽 목록에서 조정할 별칭을 선택하세요.',
    loadingWav: 'WAV 불러오는 중...',
  },
  en: {
    title: 'Otoing (oto.ini)',
    subtitle: 'Drag offset, overlap, preutterance, consonant, and cutoff markers directly over the waveform.',
    returnEasy: 'Back to Easy Mode',
    importEasy: 'Import from Easy Mode',
    importingEasy: 'Importing...',
    loadFiles: 'Load WAV / oto.ini',
    loadFromRack: 'Create from Rack',
    exportOto: 'Save oto.ini',
    resetAll: 'Reset edits',
    encoding: 'Encoding',
    search: 'Search alias / file...',
    dropHint: 'Drop WAV and oto.ini files here.',
    emptyTitle: 'No oto.ini entries loaded',
    emptyDesc: 'Load WAV + oto.ini files, generate blank entries from the File Rack, or open directly from Easy Mode Export Preview.',
    missingWav: (name: string) => `WAV file "${name}" not found. Please load the matching WAV file.`,
    edited: 'Edited',
    prev: 'Prev',
    next: 'Next',
    linePreview: 'Current oto.ini line',
    countSummary: (total: number, edited: number) => `${total} entries · ${edited} edited`,
    easyBadge: 'Linked to Easy Mode — applied automatically on ZIP export',
    noMatch: 'No matching entries.',
    selectEntry: 'Select an alias on the left to start tuning.',
    loadingWav: 'Loading WAV...',
  },
  ja: {
    title: '原音設定 (oto.ini)',
    subtitle: 'WAV 波形上でオフセット・オーバーラップ・先行発声・固定範囲・ブランクを直接調整します。',
    returnEasy: 'かんたんモードに戻る',
    importEasy: 'かんたんモードから読込',
    importingEasy: '読込中...',
    loadFiles: 'WAV / oto.ini を読込',
    loadFromRack: 'ラック音源から作成',
    exportOto: 'oto.ini を保存',
    resetAll: '編集を初期化',
    encoding: '文字コード',
    search: 'エイリアス・ファイル名検索...',
    dropHint: 'WAV と oto.ini をここにドロップしてください。',
    emptyTitle: '原音設定の項目がありません',
    emptyDesc: 'WAV + oto.ini を読み込むか、ラック音源から作成、またはかんたんモードのプレビューから開けます。',
    missingWav: (name: string) => `${name} の WAV が見つかりません。対応する WAV を読み込んでください。`,
    edited: '編集済',
    prev: '前へ',
    next: '次へ',
    linePreview: '現在の oto.ini 行',
    countSummary: (total: number, edited: number) => `計 ${total} 件 · 編集 ${edited} 件`,
    easyBadge: 'かんたんモード連携中 — ZIP書き出し時に自動反映',
    noMatch: '該当する項目がありません。',
    selectEntry: '左の一覧から調整するエイリアスを選択してください。',
    loadingWav: 'WAV を読み込み中...',
  },
} as const;

export const OtoEditorTab: React.FC<OtoEditorTabProps> = ({
  audioContext,
  files,
  session,
  otoOverrides,
  onOtoOverrideChange,
  onClearOtoOverrides,
  onReturnToEasy,
  onImportFromEasy,
  isActive,
  resetKey = 0,
}) => {
  const { language } = useLanguage();
  const t = TEXT[language];
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [sourceMode, setSourceMode] = useState<'easy' | 'manual'>('manual');
  const [encoding, setEncoding] = useState<'shift_jis' | 'utf-8'>('utf-8');
  const [entries, setEntries] = useState<ParsedOtoEntry[]>([]);
  const [wavMap, setWavMap] = useState<Record<string, Uint8Array>>({});
  const [lazyWavLoading, setLazyWavLoading] = useState(false);
  const [importingEasy, setImportingEasy] = useState(false);
  const [importedEasySession, setImportedEasySession] = useState<OtoTabSession | null>(null);
  const [selectedIndex, setSelectedIndex] = useState<number>(0);
  const [query, setQuery] = useState('');
  const [dragOver, setDragOver] = useState(false);

  const lastResetKeyRef = useRef(resetKey);
  useEffect(() => {
    if (resetKey === lastResetKeyRef.current) return;
    lastResetKeyRef.current = resetKey;
    setImportedEasySession(null);
    setSourceMode('manual');
    setEntries([]);
    setWavMap({});
    setSelectedIndex(0);
    setQuery('');
  }, [resetKey]);

  const activeSession = importedEasySession && (!session || importedEasySession.token >= session.token)
    ? importedEasySession
    : session;

  // Load incoming session from Easy Mode / ExportPreviewModal
  useEffect(() => {
    if (!activeSession) return;
    setSourceMode(activeSession.source);
    setEncoding(activeSession.encoding);
    setEntries(activeSession.entries);
    setWavMap(activeSession.wavBytesByPath);

    let idx = 0;
    if (activeSession.initialPath || activeSession.initialAlias) {
      const targetFile = activeSession.initialPath?.toLowerCase();
      const targetBase = targetFile?.split('/').pop();
      const found = activeSession.entries.findIndex(e => {
        const fn = e.filename.toLowerCase();
        const fileOk = !targetFile || fn === targetFile || fn === targetBase;
        const aliasOk = !activeSession.initialAlias || e.alias === activeSession.initialAlias;
        return fileOk && aliasOk;
      });
      if (found >= 0) idx = found;
    }
    setSelectedIndex(idx);
  }, [activeSession?.token]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleImportFromEasy = async () => {
    if (!onImportFromEasy || importingEasy) return;
    setImportingEasy(true);
    try {
      const loaded = await onImportFromEasy();
      if (loaded) setImportedEasySession(loaded);
    } finally {
      setImportingEasy(false);
    }
  };

  const resolveWavBytes = (entry: ParsedOtoEntry): Uint8Array | null => {
    const fn = entry.filename.toLowerCase();
    const base = fn.split('/').pop() ?? fn;
    return wavMap[fn] ?? wavMap[base] ?? null;
  };

  useEffect(() => {
    const entry = entries[selectedIndex];
    if (!entry || resolveWavBytes(entry) || !activeSession?.fetchWavBytes) return;
    let alive = true;
    const key = entry.filename.toLowerCase();
    setLazyWavLoading(true);
    void activeSession.fetchWavBytes(entry.filename).then(bytes => {
      if (!alive || !bytes) return;
      const base = key.split('/').pop() ?? key;
      setWavMap(prev => ({ ...prev, [key]: bytes, [base]: bytes }));
    }).finally(() => {
      if (alive) setLazyWavLoading(false);
    });
    return () => { alive = false; };
  }, [entries, selectedIndex, activeSession, wavMap]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleLoadFiles = async (fileList: File[]) => {
    if (fileList.length === 0) return;
    const nextWavs: Record<string, Uint8Array> = { ...wavMap };
    let nextEntries: ParsedOtoEntry[] = entries;
    let nextEncoding = encoding;

    for (const file of fileList) {
      const low = file.name.toLowerCase();
      if (low.endsWith('.ini') || low.endsWith('.txt')) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        // Heuristic: UTF-8 check falling back to Shift_JIS if invalid sequences appear
        let decoded = '';
        try {
          decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
          nextEncoding = 'utf-8';
        } catch {
          decoded = decodeOtoText(bytes, 'shift_jis');
          nextEncoding = 'shift_jis';
        }
        nextEntries = parseOtoIni(decoded);
      } else if (low.endsWith('.wav') || file.type.startsWith('audio/')) {
        const buf = new Uint8Array(await file.arrayBuffer());
        nextWavs[low] = buf;
      }
    }

    setSourceMode('manual');
    setEncoding(nextEncoding);
    setWavMap(nextWavs);
    setEntries(nextEntries);
    if (nextEntries.length > 0 && selectedIndex >= nextEntries.length) {
      setSelectedIndex(0);
    }
  };

  const handleCreateFromRack = () => {
    if (files.length === 0) return;
    const nextWavs: Record<string, Uint8Array> = {};
    const nextEntries: ParsedOtoEntry[] = [];
    for (const f of files) {
      const filename = /\.wav$/i.test(f.name) ? f.name : `${f.name}.wav`;
      const wavBytes = new Uint8Array(encodeProjectWav(f.buffer));
      nextWavs[filename.toLowerCase()] = wavBytes;
      const durMs = Math.round(f.buffer.duration * 1000 * 10) / 10;
      const alias = filename.replace(/\.wav$/i, '');
      nextEntries.push({
        folder: '',
        filename,
        alias,
        offsetMs: 0,
        consonantMs: Math.min(80, Math.round(durMs * 0.25)),
        cutoffMs: -Math.max(10, Math.round(durMs - 20)),
        preutterMs: Math.min(40, Math.round(durMs * 0.12)),
        overlapMs: Math.min(15, Math.round(durMs * 0.04)),
      });
    }
    setSourceMode('manual');
    setWavMap(nextWavs);
    setEntries(nextEntries);
    setSelectedIndex(0);
  };

  const filteredIndexed = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries
      .map((entry, idx) => ({ entry, idx }))
      .filter(({ entry }) => {
        if (!q) return true;
        return entry.alias.toLowerCase().includes(q) || entry.filename.toLowerCase().includes(q);
      });
  }, [entries, query]);

  const activeOrigEntry = entries[selectedIndex] ?? null;
  const activeKey = activeOrigEntry ? otoOverrideKey(activeOrigEntry.filename, activeOrigEntry.alias) : '';
  const activeEntry = activeOrigEntry ? (otoOverrides[activeKey] ?? activeOrigEntry) : null;
  const activeWavBytes = activeOrigEntry ? resolveWavBytes(activeOrigEntry) : null;

  const editedCount = useMemo(() => {
    let count = 0;
    for (const e of entries) {
      if (otoOverrides[otoOverrideKey(e.filename, e.alias)]) count++;
    }
    return count;
  }, [entries, otoOverrides]);

  const handleExportOto = () => {
    if (entries.length === 0) return;
    const lines = entries.map(e => {
      const ov = otoOverrides[otoOverrideKey(e.filename, e.alias)] ?? e;
      return otoLine({
        filename: e.filename,
        alias: e.alias,
        offsetMs: ov.offsetMs,
        consonantMs: ov.consonantMs,
        cutoffMs: ov.cutoffMs,
        preutterMs: ov.preutterMs,
        overlapMs: ov.overlapMs,
      });
    });
    const text = `${lines.join('\r\n')}\r\n`;
    const bytes = encoding === 'shift_jis' ? encodeShiftJis(text) : new TextEncoder().encode(text);
    triggerBlobDownload(new Blob([bytes.slice().buffer], { type: 'text/plain;charset=utf-8' }), 'oto.ini');
  };

  const moveSelection = (delta: number) => {
    if (filteredIndexed.length === 0) return;
    const pos = filteredIndexed.findIndex(item => item.idx === selectedIndex);
    const nextPos = pos < 0 ? 0 : (pos + delta + filteredIndexed.length) % filteredIndexed.length;
    setSelectedIndex(filteredIndexed[nextPos].idx);
  };

  // Keyboard navigation while tab is active
  useEffect(() => {
    if (!isActive) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault();
        moveSelection(1);
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault();
        moveSelection(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div
      data-testid="oto-editor-tab"
      className={`flex flex-1 flex-col gap-4 overflow-y-auto p-4 md:p-6 custom-scrollbar ${dragOver ? 'ring-2 ring-inset ring-indigo-400 bg-indigo-50/30' : ''}`}
      onDragOver={e => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={e => {
        e.preventDefault();
        setDragOver(false);
        const dropped: File[] = e.dataTransfer.files ? Array.from(e.dataTransfer.files) as File[] : [];
        void handleLoadFiles(dropped);
      }}
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="flex items-center gap-2 text-lg font-black text-slate-800">
              <SlidersHorizontal size={20} className="text-indigo-500" />
              {t.title}
            </h2>
            {sourceMode === 'easy' && (
              <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-[10px] font-black text-indigo-700">
                {t.easyBadge}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs font-bold text-slate-500">{t.subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {sourceMode === 'easy' && onReturnToEasy && (
            <button
              type="button"
              onClick={onReturnToEasy}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-black text-slate-700 hover:bg-slate-50"
            >
              <ArrowLeft size={14} /> {t.returnEasy}
            </button>
          )}
          {onImportFromEasy && (
            <button
              type="button"
              data-testid="oto-tab-import-easy"
              disabled={importingEasy}
              onClick={() => void handleImportFromEasy()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-black text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
            >
              {importingEasy ? <Loader2 size={14} className="animate-spin" /> : <Wand2 size={14} />}
              {importingEasy ? t.importingEasy : t.importEasy}
            </button>
          )}
          <button
            type="button"
            data-testid="oto-tab-load-files"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-black text-indigo-700 hover:bg-indigo-100"
          >
            <Upload size={14} /> {t.loadFiles}
          </button>
          <button
            type="button"
            disabled={files.length === 0}
            onClick={handleCreateFromRack}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-black text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            <FolderOpen size={14} /> {t.loadFromRack}
          </button>
          <button
            type="button"
            data-testid="oto-tab-export"
            disabled={entries.length === 0}
            onClick={handleExportOto}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-800 px-3.5 py-2 text-xs font-black text-white shadow-sm hover:bg-slate-900 disabled:bg-slate-300"
          >
            <Download size={14} /> {t.exportOto}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".wav,.ini,.txt,audio/*"
            className="hidden"
            onChange={e => {
              const picked: File[] = e.target.files ? Array.from(e.target.files) as File[] : [];
              e.target.value = '';
              void handleLoadFiles(picked);
            }}
          />
        </div>
      </div>

      {/* Main Content */}
      {entries.length === 0 ? (
        <div className="flex flex-1 min-h-[320px] flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-slate-300 bg-white/70 p-8 text-center">
          <FileText size={36} className="text-slate-300" />
          <div className="space-y-1">
            <p className="text-sm font-black text-slate-700">{t.emptyTitle}</p>
            <p className="max-w-md text-xs font-bold leading-relaxed text-slate-400">{t.emptyDesc}</p>
          </div>
          <p className="text-[11px] font-bold text-indigo-500">{t.dropHint}</p>
          {onImportFromEasy && (
            <button
              type="button"
              disabled={importingEasy}
              onClick={() => void handleImportFromEasy()}
              className="mt-2 inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-black text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
            >
              {importingEasy ? <Loader2 size={14} className="animate-spin" /> : <Wand2 size={14} />}
              {importingEasy ? t.importingEasy : t.importEasy}
            </button>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-4 lg:flex-row">
          {/* Entry List Sidebar */}
          <div className="flex w-full shrink-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white lg:w-72">
            <div className="space-y-2 border-b border-slate-100 p-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  placeholder={t.search}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2.5 text-xs font-bold text-slate-700 outline-none focus:border-indigo-400 focus:bg-white"
                />
              </div>
              <div className="flex items-center justify-between gap-2 text-[10px] font-bold text-slate-500">
                <span>{t.countSummary(entries.length, editedCount)}</span>
                <select
                  aria-label={t.encoding}
                  value={encoding}
                  onChange={e => setEncoding(e.target.value === 'shift_jis' ? 'shift_jis' : 'utf-8')}
                  className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-600"
                >
                  <option value="utf-8">UTF-8</option>
                  <option value="shift_jis">Shift_JIS</option>
                </select>
              </div>
              {editedCount > 0 && (
                <button
                  type="button"
                  onClick={onClearOtoOverrides}
                  className="flex w-full items-center justify-center gap-1 rounded-lg border border-amber-200 bg-amber-50 py-1 text-[10px] font-black text-amber-800 hover:bg-amber-100"
                >
                  <Trash2 size={11} /> {t.resetAll} ({editedCount})
                </button>
              )}
            </div>

            <div className="max-h-[260px] flex-1 overflow-y-auto p-1.5 lg:max-h-none custom-scrollbar">
              {filteredIndexed.length === 0 ? (
                <p className="py-8 text-center text-xs font-bold text-slate-400">{t.noMatch}</p>
              ) : (
                <ul className="space-y-1">
                  {filteredIndexed.map(({ entry, idx }) => {
                    const key = otoOverrideKey(entry.filename, entry.alias);
                    const isSelected = idx === selectedIndex;
                    const isEdited = Boolean(otoOverrides[key]);
                    const hasWav = Boolean(resolveWavBytes(entry));
                    return (
                      <li key={`${key}-${idx}`}>
                        <button
                          type="button"
                          onClick={() => setSelectedIndex(idx)}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                            isSelected
                              ? 'bg-indigo-600 text-white shadow-sm'
                              : 'hover:bg-slate-50 text-slate-700'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate font-mono text-xs font-black">{entry.alias}</span>
                              {isEdited && (
                                <span
                                  className={`shrink-0 rounded px-1 py-0.5 text-[9px] font-black ${
                                    isSelected ? 'bg-amber-300 text-amber-950' : 'bg-amber-100 text-amber-800'
                                  }`}
                                >
                                  {t.edited}
                                </span>
                              )}
                            </div>
                            <div className={`flex items-center gap-1 truncate text-[10px] font-bold ${isSelected ? 'text-indigo-100' : 'text-slate-400'}`}>
                              <FileAudio size={10} className="shrink-0" />
                              <span className="truncate">{entry.filename}</span>
                            </div>
                          </div>
                          {!hasWav && !activeSession?.fetchWavBytes && (
                            <span className={`h-2 w-2 shrink-0 rounded-full ${isSelected ? 'bg-rose-300' : 'bg-rose-400'}`} title="WAV missing" />
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>

          {/* Right Editor Area */}
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            {activeEntry && activeOrigEntry ? (
              <>
                <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
                  <button
                    type="button"
                    onClick={() => moveSelection(-1)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-black text-slate-700 hover:bg-slate-100"
                  >
                    <ChevronLeft size={14} /> {t.prev}
                  </button>
                  <span className="truncate font-mono text-xs font-black text-slate-700">
                    {activeEntry.filename} = {activeEntry.alias}
                  </span>
                  <button
                    type="button"
                    onClick={() => moveSelection(1)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-black text-slate-700 hover:bg-slate-100"
                  >
                    {t.next} <ChevronRight size={14} />
                  </button>
                </div>

                {activeWavBytes ? (
                  <OtoWaveformTuner
                    audioContext={audioContext}
                    wavBytes={activeWavBytes}
                    entry={activeEntry}
                    originalEntry={activeOrigEntry}
                    onChange={next => onOtoOverrideChange(activeKey, next)}
                  />
                ) : lazyWavLoading ? (
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-6 text-center text-xs font-bold text-indigo-700">
                    {t.loadingWav}
                  </div>
                ) : (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-6 text-center text-xs font-bold text-amber-800">
                    {t.missingWav(activeEntry.filename)}
                  </div>
                )}

                <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-1">
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">{t.linePreview}</span>
                  <pre className="overflow-x-auto rounded-lg bg-slate-50 px-3 py-2 font-mono text-xs font-bold text-slate-700 border border-slate-100">
                    {otoLine({
                      filename: activeEntry.filename,
                      alias: activeEntry.alias,
                      offsetMs: activeEntry.offsetMs,
                      consonantMs: activeEntry.consonantMs,
                      cutoffMs: activeEntry.cutoffMs,
                      preutterMs: activeEntry.preutterMs,
                      overlapMs: activeEntry.overlapMs,
                    })}
                  </pre>
                </div>
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center rounded-2xl border border-slate-200 bg-white p-8 text-xs font-bold text-slate-400">
                {t.selectEntry}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default OtoEditorTab;
