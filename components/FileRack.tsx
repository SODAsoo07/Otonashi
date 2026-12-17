import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Edit2, FileAudio, FolderOpen, Play, Plus, Search, Square, Trash2, X } from 'lucide-react';
import JSZip from 'jszip';
import { useLanguage } from '../contexts/LanguageContext';
import { useAppFeedback } from '../contexts/AppFeedbackContext';
import { AudioFile } from '../types';
import { AudioUtils } from '../utils/audioUtils';

interface FileRackProps {
  files: AudioFile[];
  activeFileId: string | null;
  setActiveFileId: (id: string) => void;
  handleFileUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  handleFilesDrop: (files: File[]) => void;
  removeFile: (id: string) => void;
  removeFiles?: (ids: string[]) => void;
  referencedFileIds?: ReadonlySet<string>;
  renameFile: (id: string, newName: string) => void;
  isOpen: boolean;
  toggleOpen: () => void;
  width: number;
  audioContext?: AudioContext;
  monitorGainValue?: number;
  /** 'drawer': the phone layout's slide-in panel (full width of its container, touch-sized controls). */
  variant?: 'rail' | 'drawer';
}

const FILE_RACK_TEXT = {
  ko: {
    confirmDelete: '파일을 삭제하시겠습니까?',
    confirmClearUnused: (n: number) => `현재 간편 모드나 선택 파일에서 사용하지 않는 파일 ${n}개를 보관함에서 삭제할까요?`,
    confirmClearAll: (n: number) => `보관함의 파일 ${n}개를 모두 삭제할까요?`,
    expand: '보관함 펼치기',
    collapse: '보관함 접기',
    upload: '파일 업로드',
    title: '파일 보관함',
    emptyLine1: '파일을 여기로 드래그하거나',
    emptyLine2: '상단의 + 버튼으로 추가하세요',
    searchPlaceholder: '파일 검색...',
    noMatch: '검색 결과가 없습니다.',
    clearUnused: (n: number) => `미사용 정리 (${n})`,
    clearAll: '모두 비우기',
    play: '미리듣기',
    stop: '정지',
    download: 'WAV 다운로드',
    rename: '이름 변경',
    delete: '삭제',
    dropOverlay: '파일을 놓아서 업로드',
  },
  en: {
    confirmDelete: 'Delete this file?',
    confirmClearUnused: (n: number) => `Remove ${n} unused file(s) not referenced by Easy Mode or active selection?`,
    confirmClearAll: (n: number) => `Delete all ${n} file(s) from the rack?`,
    expand: 'Expand rack',
    collapse: 'Collapse rack',
    upload: 'Upload file',
    title: 'File Rack',
    emptyLine1: 'Drag files here',
    emptyLine2: 'or use the + button above',
    searchPlaceholder: 'Search files...',
    noMatch: 'No matching files.',
    clearUnused: (n: number) => `Clean unused (${n})`,
    clearAll: 'Clear all',
    play: 'Preview',
    stop: 'Stop',
    download: 'Download WAV',
    rename: 'Rename',
    delete: 'Delete',
    dropOverlay: 'Drop files to upload',
  },
  ja: {
    confirmDelete: 'このファイルを削除しますか？',
    confirmClearUnused: (n: number) => `簡単モードや選択中で使用していない ${n} 件のファイルを削除しますか？`,
    confirmClearAll: (n: number) => `ラック内の ${n} 件のファイルをすべて削除しますか？`,
    expand: 'ラックを開く',
    collapse: 'ラックを閉じる',
    upload: 'ファイルをアップロード',
    title: 'ファイルラック',
    emptyLine1: 'ここにファイルをドラッグするか',
    emptyLine2: '上の + ボタンで追加してください',
    searchPlaceholder: 'ファイルを検索...',
    noMatch: '一致するファイルがありません。',
    clearUnused: (n: number) => `未使用を整理 (${n})`,
    clearAll: 'すべて削除',
    play: '試聴',
    stop: '停止',
    download: 'WAV を保存',
    rename: '名前を変更',
    delete: '削除',
    dropOverlay: 'ドロップしてアップロード',
  },
} as const;

const UTAU_FORMAT_KEY = 'otonashi.fileRack.utauFormat';

/** UTAU format is the default; a stored '0' means the user switched it off. */
const readUtauFormatPreference = (): boolean => {
  try { return localStorage.getItem(UTAU_FORMAT_KEY) !== '0'; } catch { return true; }
};

const FileRack: React.FC<FileRackProps> = ({
  files,
  activeFileId,
  setActiveFileId,
  handleFileUpload,
  handleFilesDrop,
  removeFile,
  removeFiles,
  referencedFileIds,
  renameFile,
  isOpen,
  toggleOpen,
  width,
  audioContext,
  monitorGainValue = 0.8,
  variant = 'rail',
}) => {
  const isDrawer = variant === 'drawer';
  const { language } = useLanguage();
  const feedback = useAppFeedback();
  const text = FILE_RACK_TEXT[language];
  const zipDownloadLabel = language === 'ko' ? 'ZIP 일괄 다운로드' : language === 'ja' ? 'ZIP 一括保存' : 'Download ZIP';
  const zipPreparingLabel = language === 'ko' ? 'ZIP 생성 중...' : language === 'ja' ? 'ZIP を生成中...' : 'Preparing ZIP...';
  const [editingId, setEditingId] = useState<string | null>(null);
  const [tempName, setTempName] = useState('');
  const cancelRenameRef = useRef(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isZipExporting, setIsZipExporting] = useState(false);
  const [utauFormat, setUtauFormat] = useState<boolean>(readUtauFormatPreference);
  const [searchQuery, setSearchQuery] = useState('');
  const [playingFileId, setPlayingFileId] = useState<string | null>(null);
  const previewSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const utauLabel = language === 'ko' ? 'UTAU 규격으로 저장 (44.1kHz 모노 16bit, 피크 정규화)' : language === 'ja' ? 'UTAU 規格で保存 (44.1kHz モノラル 16bit、ピーク正規化)' : 'Save in UTAU format (44.1kHz mono 16-bit, peak normalized)';

  const stopPreview = useCallback(() => {
    if (previewSourceRef.current) {
      try {
        previewSourceRef.current.onended = null;
        previewSourceRef.current.stop();
      } catch {
        // Already stopped
      }
      previewSourceRef.current = null;
    }
    setPlayingFileId(null);
  }, []);

  useEffect(() => () => stopPreview(), [stopPreview]);

  useEffect(() => {
    if (playingFileId && !files.some(f => f.id === playingFileId)) {
      stopPreview();
    }
  }, [files, playingFileId, stopPreview]);

  const togglePreview = useCallback(async (e: React.MouseEvent, file: AudioFile) => {
    e.stopPropagation();
    if (!audioContext) return;
    if (playingFileId === file.id) {
      stopPreview();
      return;
    }
    stopPreview();
    if (audioContext.state === 'suspended') {
      try { await audioContext.resume(); } catch { return; }
    }
    const src = audioContext.createBufferSource();
    src.buffer = file.buffer;
    const gain = audioContext.createGain();
    gain.gain.value = monitorGainValue;
    src.connect(gain);
    gain.connect(audioContext.destination);
    src.onended = () => {
      if (previewSourceRef.current === src) {
        previewSourceRef.current = null;
        setPlayingFileId(null);
      }
    };
    previewSourceRef.current = src;
    setPlayingFileId(file.id);
    src.start(0);
  }, [audioContext, monitorGainValue, playingFileId, stopPreview]);

  const toggleUtauFormat = () => {
    const next = !utauFormat;
    setUtauFormat(next);
    try { localStorage.setItem(UTAU_FORMAT_KEY, next ? '1' : '0'); } catch { /* storage unavailable */ }
  };

  const submitRename = (id: string) => {
    if (cancelRenameRef.current) {
      cancelRenameRef.current = false;
      setEditingId(null);
      return;
    }
    if (tempName.trim()) {
      renameFile(id, tempName.trim());
    }
    setEditingId(null);
  };

  const handleDelete = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (await feedback.confirm({ message: text.confirmDelete, danger: true })) {
      if (playingFileId === id) stopPreview();
      removeFile(id);
    }
  };

  const unusedIds = useMemo(() => {
    if (!referencedFileIds) return [];
    return files.filter(f => !referencedFileIds.has(f.id)).map(f => f.id);
  }, [files, referencedFileIds]);

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return files;
    return files.filter(f => f.name.toLowerCase().includes(q));
  }, [files, searchQuery]);

  const handleClearUnused = async () => {
    if (!removeFiles || unusedIds.length === 0) return;
    if (await feedback.confirm({ message: text.confirmClearUnused(unusedIds.length), danger: true })) {
      if (playingFileId && unusedIds.includes(playingFileId)) stopPreview();
      removeFiles(unusedIds);
    }
  };

  const handleClearAll = async () => {
    if (!removeFiles || files.length === 0) return;
    if (await feedback.confirm({ message: text.confirmClearAll(files.length), danger: true })) {
      stopPreview();
      removeFiles(files.map(f => f.id));
    }
  };

  const handleDownload = (e: React.MouseEvent, file: AudioFile) => {
    e.stopPropagation();
    const fileName = file.name.endsWith('.wav') ? file.name : `${file.name}.wav`;
    AudioUtils.downloadWav(file.buffer, fileName, { utau: utauFormat });
  };

  const handleDownloadAllZip = async () => {
    if (files.length === 0 || isZipExporting) return;
    setIsZipExporting(true);
    try {
      const zip = new JSZip();
      const usedNames = new Set<string>();
      const makeUniqueName = (rawName: string) => {
        let candidate = rawName;
        let index = 1;
        while (usedNames.has(candidate)) {
          const dot = rawName.lastIndexOf('.');
          if (dot > 0) candidate = `${rawName.slice(0, dot)}_${index}${rawName.slice(dot)}`;
          else candidate = `${rawName}_${index}`;
          index += 1;
        }
        usedNames.add(candidate);
        return candidate;
      };

      // UTAU format: one shared gain for the whole set, so relative levels between files survive.
      const commonGain = utauFormat ? AudioUtils.utauCommonGain(files.map(file => file.buffer)) : undefined;
      for (const file of files) {
        const wavName = makeUniqueName(file.name.endsWith('.wav') ? file.name : `${file.name}.wav`);
        const wavBlob = utauFormat ? AudioUtils.bufferToUtauWavBlob(file.buffer, commonGain) : AudioUtils.bufferToWavBlob(file.buffer);
        zip.file(wavName, await wavBlob.arrayBuffer());
      }

      const zipBlob = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `otonashi_rack_${Date.now()}.zip`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setIsZipExporting(false);
    }
  };

  const onDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const onDragLeave = () => {
    setIsDragging(false);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleFilesDrop(Array.from(e.dataTransfer.files));
    }
  };

  if (!isOpen) {
    return (
      <aside className="bg-white/60 border-r border-slate-300 flex flex-col shrink-0 items-center py-4 gap-4 transition-all duration-300 ease-in-out font-sans overflow-hidden" style={{ width: '48px' }}>
        <button onClick={toggleOpen} className="p-1.5 hover:bg-slate-200 rounded-lg text-slate-400 transition-colors mb-2" title={text.expand}>
          <ChevronRight size={20} />
        </button>
        <button
          onClick={handleDownloadAllZip}
          disabled={files.length === 0 || isZipExporting}
          className="p-2 hover:bg-slate-200 rounded-lg transition text-slate-500 disabled:opacity-40"
          title={isZipExporting ? zipPreparingLabel : zipDownloadLabel}
        >
          <Download size={20} />
        </button>
        <label className="cursor-pointer hover:bg-slate-200 p-2 rounded-lg transition text-[#209ad6]" title={text.upload}>
          <Plus size={20} />
          <input type="file" multiple accept=".wav,.mp3,audio/*" className="hidden" onChange={handleFileUpload} />
        </label>
        <div className="w-px h-full bg-slate-200" />
        <FolderOpen className="text-slate-300" size={20} />
        <div className="flex-1 flex flex-col items-center gap-2 overflow-y-auto custom-scrollbar px-1">
          {files.map(file => (
            <button key={file.id} onClick={() => setActiveFileId(file.id)} className={`p-2 rounded-lg transition-all ${activeFileId === file.id ? 'bg-blue-100 text-blue-600 shadow-sm' : 'text-slate-400 hover:bg-slate-100'}`} title={file.name}>
              <FileAudio size={18} />
            </button>
          ))}
        </div>
      </aside>
    );
  }

  return (
    <aside
      className={`${isDrawer ? 'bg-white h-full w-full' : 'bg-white/40 border-r border-slate-300 shrink-0'} flex flex-col transition-none font-sans relative overflow-hidden ${isDragging ? 'bg-blue-50/80 border-dashed border-2 border-blue-400' : ''}`}
      style={isDrawer ? undefined : { width: `${width}px` }}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="p-4 border-b border-slate-300 flex justify-between items-center bg-slate-200/50 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button
            onClick={handleDownloadAllZip}
            disabled={files.length === 0 || isZipExporting}
            className={`${isDrawer ? 'p-2' : 'p-1'} hover:bg-slate-300 rounded transition text-slate-500 disabled:opacity-40`}
            title={isZipExporting ? zipPreparingLabel : zipDownloadLabel}
          >
            <Download size={isDrawer ? 20 : 16} />
          </button>
          <button onClick={toggleOpen} className={`${isDrawer ? 'p-2' : 'p-1'} hover:bg-slate-300 rounded transition text-slate-500`} title={text.collapse}>
            {isDrawer ? <X size={20} /> : <ChevronLeft size={16} />}
          </button>
          <span className="text-xs font-bold text-slate-600 uppercase tracking-wider font-black truncate">{text.title}</span>
          <button
            onClick={toggleUtauFormat}
            aria-pressed={utauFormat}
            title={utauLabel}
            className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-black transition ${utauFormat ? 'bg-sky-500 text-white' : 'bg-slate-200 text-slate-400 hover:text-slate-600'}`}
          >
            UTAU
          </button>
        </div>
        <label className={`cursor-pointer hover:bg-slate-300 ${isDrawer ? 'p-2' : 'p-1'} rounded transition text-[#209ad6] shrink-0`} title={text.upload}>
          <Plus className={isDrawer ? 'w-5 h-5' : 'w-4 h-4'} />
          <input type="file" multiple accept=".wav,.mp3,audio/*" className="hidden" onChange={handleFileUpload} />
        </label>
      </div>
      {files.length > 0 && (
        <div className="border-b border-slate-200 bg-white/60 px-2.5 py-2 space-y-1.5 shrink-0">
          <div className="relative flex items-center">
            <Search size={12} className="pointer-events-none absolute left-2.5 text-slate-400" />
            <input
              data-testid="rack-search"
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder={text.searchPlaceholder}
              className="w-full rounded-lg border border-slate-200 bg-white py-1 pl-7 pr-6 text-[11px] font-bold text-slate-700 outline-none focus:border-sky-400"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-1.5 rounded p-0.5 text-slate-400 hover:text-slate-600"
              >
                <X size={11} />
              </button>
            )}
          </div>
          {removeFiles && (unusedIds.length > 0 || files.length >= 2) && (
            <div className="flex flex-wrap items-center gap-1">
              {unusedIds.length > 0 && (
                <button
                  type="button"
                  data-testid="rack-clear-unused"
                  onClick={handleClearUnused}
                  className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-black text-slate-600 hover:border-amber-300 hover:bg-amber-50 hover:text-amber-700"
                >
                  {text.clearUnused(unusedIds.length)}
                </button>
              )}
              {files.length >= 2 && (
                <button
                  type="button"
                  data-testid="rack-clear-all"
                  onClick={handleClearAll}
                  className="ml-auto flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-black text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600"
                >
                  <Trash2 size={10} /> {text.clearAll}
                </button>
              )}
            </div>
          )}
        </div>
      )}
      <div className="flex-1 overflow-y-auto p-2 space-y-1 font-sans custom-scrollbar">
        {files.length === 0 && (
          <div className="flex flex-col items-center justify-center h-full text-slate-400 gap-3 p-4 text-center">
            <FolderOpen size={32} className="opacity-20" />
            <p className={`${isDrawer ? 'text-xs' : 'text-[10px]'} font-bold leading-relaxed`}>
              {!isDrawer && <>{text.emptyLine1}<br /></>}
              {text.emptyLine2}
            </p>
          </div>
        )}
        {files.length > 0 && filteredFiles.length === 0 && (
          <p className="py-8 text-center text-[11px] font-bold text-slate-400">{text.noMatch}</p>
        )}
        {filteredFiles.map(file => {
          const isPlayingThis = playingFileId === file.id;
          return (
            <div
              key={file.id}
              draggable={!isDrawer}
              onDragStart={e => e.dataTransfer.setData('fileId', file.id)}
              className={`${isDrawer ? 'p-3' : 'p-2.5'} rounded-lg ${isDrawer ? 'cursor-pointer' : 'cursor-grab'} active:cursor-grabbing text-xs flex items-center gap-1.5 transition border group ${activeFileId === file.id ? 'bg-[#a3cef0]/30 border-[#209ad6]/40 text-[#1f1e1d]' : 'bg-transparent border-transparent text-slate-500 hover:bg-slate-200'}`}
            >
              {audioContext && (
                <button
                  type="button"
                  data-testid={`rack-play-${file.id}`}
                  onClick={e => void togglePreview(e, file)}
                  title={isPlayingThis ? text.stop : text.play}
                  aria-label={isPlayingThis ? text.stop : text.play}
                  className={`flex shrink-0 items-center justify-center rounded-md border transition-colors ${isDrawer ? 'h-8 w-8' : 'h-6 w-6'} ${isPlayingThis ? 'border-sky-300 bg-sky-500 text-white' : 'border-slate-200 bg-white/80 text-slate-500 hover:border-sky-300 hover:text-sky-600'}`}
                >
                  {isPlayingThis ? <Square size={isDrawer ? 12 : 10} fill="currentColor" /> : <Play size={isDrawer ? 12 : 10} fill="currentColor" />}
                </button>
              )}
              <div className="flex-1 flex flex-col overflow-hidden" onClick={() => setActiveFileId(file.id)}>
                <div className="flex items-center gap-1.5">
                  <FileAudio className={`w-3.5 h-3.5 flex-shrink-0 ${activeFileId === file.id ? 'text-[#209ad6]' : 'text-slate-400'}`} />
                  {editingId === file.id ? (
                    <input
                      autoFocus
                      className="bg-white border border-blue-400 rounded px-1 w-full outline-none font-sans"
                      value={tempName}
                      onChange={e => setTempName(e.target.value)}
                      onBlur={() => submitRename(file.id)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          submitRename(file.id);
                        } else if (e.key === 'Escape') {
                          cancelRenameRef.current = true;
                          setEditingId(null);
                        }
                      }}
                    />
                  ) : (
                    <span className="truncate font-medium">{file.name}</span>
                  )}
                </div>
                <span className="text-[9px] text-slate-400 pl-5">{file.buffer.duration.toFixed(2)}s | {file.buffer.sampleRate}Hz</span>
              </div>
              {/* No hover on a touch screen: the drawer shows the file actions all the time, finger-sized. */}
              <div className={`flex ${isDrawer ? '' : 'opacity-0 group-hover:opacity-100'} transition-opacity gap-0.5 shrink-0`}>
                <button onClick={e => handleDownload(e, file)} className={`${isDrawer ? 'p-2' : 'p-1'} hover:text-green-600`} title={text.download}>
                  <Download size={isDrawer ? 16 : 12} />
                </button>
                <button onClick={e => { e.stopPropagation(); cancelRenameRef.current = false; setEditingId(file.id); setTempName(file.name); }} className={`${isDrawer ? 'p-2' : 'p-1'} hover:text-[#209ad6]`} title={text.rename}>
                  <Edit2 size={isDrawer ? 16 : 12} />
                </button>
                <button onClick={e => void handleDelete(e, file.id)} className={`${isDrawer ? 'p-2' : 'p-1'} hover:text-red-500`} title={text.delete}>
                  <X size={isDrawer ? 16 : 12} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
      {isDragging && (
        <div className="absolute inset-0 z-50 pointer-events-none flex items-center justify-center bg-[#209ad6]/10 backdrop-blur-[1px]">
          <div className="bg-white px-4 py-2 rounded-full shadow-lg border border-blue-200 flex items-center gap-2 text-blue-600 font-bold text-xs animate-bounce">
            <Plus size={16} /> {text.dropOverlay}
          </div>
        </div>
      )}
    </aside>
  );
};

export default FileRack;
