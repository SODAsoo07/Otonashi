import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileAudio, FileText, Loader2, Play, Search, Square, X } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';
import { triggerBlobDownload } from '../../utils/projectStorage';

export interface ExportPreviewEntry {
  path: string;
  sizeBytes: number;
  kind: 'wav' | 'frq' | 'meta';
}

interface ExportPreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  audioContext: AudioContext;
  entries: ExportPreviewEntry[] | null;
  loading: boolean;
  error: string | null;
  onFetchFile: (path: string) => Promise<Uint8Array | null>;
  onDownloadZip: () => void;
}

const TEXT = {
  ko: {
    title: '내보내기 전 파일 미리보기',
    subtitle: '전체 ZIP을 압축하기 전에 개별 WAV를 바로 들어보거나 파일별로 내려받을 수 있습니다.',
    search: '파일명 검색...',
    all: '전체',
    wav: 'WAV',
    meta: '메타/기타',
    loading: '파일 목록을 준비하는 중...',
    empty: '표시할 파일이 없습니다.',
    play: '재생',
    stop: '정지',
    download: '개별 저장',
    downloadZip: '전체 ZIP 다운로드',
    summary: (count: number, totalMb: string) => `총 ${count}개 파일 · 예상 원본 용량 ${totalMb} MB`,
    close: '닫기',
  },
  en: {
    title: 'Preview Export Files',
    subtitle: 'Audition individual WAVs or download single files before packing the full ZIP.',
    search: 'Search filenames...',
    all: 'All',
    wav: 'WAV',
    meta: 'Meta / Other',
    loading: 'Preparing file list...',
    empty: 'No files match the current filter.',
    play: 'Play',
    stop: 'Stop',
    download: 'Save',
    downloadZip: 'Download Full ZIP',
    summary: (count: number, totalMb: string) => `${count} files · ${totalMb} MB uncompressed`,
    close: 'Close',
  },
  ja: {
    title: '書き出し前ファイルプレビュー',
    subtitle: 'ZIP を作成する前に個別 WAV を試聴したり、単体ファイルを保存できます。',
    search: 'ファイル名を検索...',
    all: 'すべて',
    wav: 'WAV',
    meta: 'メタ/その他',
    loading: 'ファイル一覧を準備中...',
    empty: '表示するファイルがありません。',
    play: '再生',
    stop: '停止',
    download: '個別保存',
    downloadZip: 'ZIP をダウンロード',
    summary: (count: number, totalMb: string) => `計 ${count} ファイル · 非圧縮 ${totalMb} MB`,
    close: '閉じる',
  },
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function mimeTypeForPath(path: string): string {
  const low = path.toLowerCase();
  if (low.endsWith('.wav')) return 'audio/wav';
  if (low.endsWith('.txt') || low.endsWith('.ini') || low.endsWith('.yaml')) return 'text/plain;charset=utf-8';
  return 'application/octet-stream';
}

export const ExportPreviewModal: React.FC<ExportPreviewModalProps> = ({
  isOpen,
  onClose,
  audioContext,
  entries,
  loading,
  error,
  onFetchFile,
  onDownloadZip,
}) => {
  const { language } = useLanguage();
  const text = TEXT[language];
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'wav' | 'meta'>('all');
  const [playingPath, setPlayingPath] = useState<string | null>(null);
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);

  const stopPlayback = () => {
    try {
      sourceRef.current?.stop();
    } catch { /* ignore */ }
    sourceRef.current = null;
    setPlayingPath(null);
  };

  useEffect(() => {
    if (!isOpen) stopPlayback();
    return () => stopPlayback();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const filtered = useMemo(() => {
    if (!entries) return [];
    const q = query.trim().toLowerCase();
    return entries.filter(e => {
      if (filter === 'wav' && e.kind !== 'wav') return false;
      if (filter === 'meta' && e.kind === 'wav') return false;
      if (q && !e.path.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [entries, query, filter]);

  const totalBytes = useMemo(
    () => (entries ?? []).reduce((sum, e) => sum + e.sizeBytes, 0),
    [entries],
  );

  if (!isOpen) return null;

  const handlePlay = async (path: string) => {
    if (playingPath === path) {
      stopPlayback();
      return;
    }
    stopPlayback();
    setBusyPath(path);
    try {
      const bytes = await onFetchFile(path);
      if (!bytes) return;
      const buf = await audioContext.decodeAudioData(bytes.slice().buffer);
      if (audioContext.state === 'suspended') await audioContext.resume();
      const src = audioContext.createBufferSource();
      src.buffer = buf;
      src.connect(audioContext.destination);
      src.onended = () => {
        if (sourceRef.current === src) {
          sourceRef.current = null;
          setPlayingPath(null);
        }
      };
      sourceRef.current = src;
      setPlayingPath(path);
      src.start();
    } finally {
      setBusyPath(null);
    }
  };

  const handleDownloadSingle = async (path: string) => {
    setBusyPath(path);
    try {
      const bytes = await onFetchFile(path);
      if (!bytes) return;
      const blob = new Blob([bytes.slice().buffer], { type: mimeTypeForPath(path) });
      triggerBlobDownload(blob, path.split('/').pop() || path);
    } finally {
      setBusyPath(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-sm" onClick={onClose}>
      <div
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-start justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-base font-black text-slate-900">{text.title}</h2>
            <p className="mt-0.5 text-xs font-medium text-slate-500">{text.subtitle}</p>
          </div>
          <button
            onClick={onClose}
            aria-label={text.close}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-5 py-3">
          <div className="relative flex-1 min-w-[160px]">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder={text.search}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs font-bold text-slate-700 outline-none focus:border-sky-400 focus:bg-white"
            />
          </div>
          <div className="flex rounded-lg border border-slate-200 bg-slate-100 p-0.5">
            {(['all', 'wav', 'meta'] as const).map(k => (
              <button
                key={k}
                onClick={() => setFilter(k)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-black ${filter === k ? 'bg-white text-sky-700 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
              >
                {text[k]}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-2">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs font-bold text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              {text.loading}
            </div>
          ) : error ? (
            <div className="py-10 text-center text-xs font-bold text-rose-600">{error}</div>
          ) : filtered.length === 0 ? (
            <div className="py-10 text-center text-xs font-bold text-slate-400">{text.empty}</div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {filtered.map(entry => (
                <li key={entry.path} className="flex items-center justify-between gap-3 py-2 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    {entry.kind === 'wav' ? (
                      <FileAudio className="h-3.5 w-3.5 shrink-0 text-sky-500" />
                    ) : (
                      <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    )}
                    <span className="truncate font-mono text-[11px] font-bold text-slate-700">{entry.path}</span>
                    <span className="shrink-0 text-[10px] font-bold text-slate-400">{formatBytes(entry.sizeBytes)}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {entry.kind === 'wav' && (
                      <button
                        onClick={() => void handlePlay(entry.path)}
                        disabled={busyPath === entry.path}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] font-black text-slate-700 hover:bg-sky-50 hover:text-sky-700 disabled:opacity-50"
                      >
                        {playingPath === entry.path ? <Square className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                        {playingPath === entry.path ? text.stop : text.play}
                      </button>
                    )}
                    <button
                      onClick={() => void handleDownloadSingle(entry.path)}
                      disabled={busyPath === entry.path}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] font-black text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                    >
                      <Download className="h-3 w-3" />
                      {text.download}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <span className="text-[11px] font-bold text-slate-500">
            {entries ? text.summary(entries.length, (totalBytes / (1024 * 1024)).toFixed(2)) : ''}
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-black text-slate-600 hover:bg-slate-100"
            >
              {text.close}
            </button>
            <button
              onClick={() => {
                onClose();
                onDownloadZip();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-black text-white shadow-sm hover:bg-sky-700"
            >
              <Download className="h-3.5 w-3.5" />
              {text.downloadZip}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
export default ExportPreviewModal;
