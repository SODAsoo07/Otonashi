import React, { useState, useMemo, useRef, useEffect, useCallback, lazy, Suspense } from 'react';
import { Activity, AudioLines, Check, Combine, Cpu, Download, FolderOpen, Globe, HelpCircle, Loader2, Mic2, MoreVertical, Palette, Redo2, Undo2, Upload, Volume2, Wand2, X } from 'lucide-react';
import type JSZip from 'jszip';
import FileRack from './components/FileRack';
import HelpModal from './components/HelpModal';
import EasyModeScreen from './components/easy/EasyModeScreen';
import ErrorBoundary from './components/ui/ErrorBoundary';

const StudioTab = lazy(() => import('./components/StudioTab'));
const ConsonantTab = lazy(() => import('./components/ConsonantTab'));
const AdvancedTractTab = lazy(() => import('./components/AdvancedTractTab'));
const ConsonantGeneratorTab = lazy(() => import('./components/ConsonantGeneratorTab'));
const VocoderTab = lazy(() => import('./components/VocoderTab'));
const TimbrePresetTab = lazy(() => import('./components/TimbrePresetTab'));
const OtoEditorTab = lazy(() => import('./components/OtoEditorTab'));
const AudioStatusModal = lazy(() => import('./components/AudioStatusModal'));
import type { OtoTabSession } from './components/OtoEditorTab';
import type { VoicebankIconAsset } from './components/easy/EasyVoicebankPackageCard';
import type { ParsedOtoEntry } from './packages/engine-renderer/src/voicebank/otoParser';
import { DEFAULT_TIMBRE_SET, type TimbrePreset } from './packages/engine-renderer/src/voicebank/timbrePresets';
import { loadCustomTimbrePresets, saveCustomTimbrePresets } from './utils/timbreStorage';
import { createDefaultEasyRecipe, sanitizeEasyRecipe, type BakeRequest, type ConsonantEditRequest, type EasyRecipe, type TractCellEditRequest } from './components/easy/recipe';
import { sameCellTract } from './packages/engine-renderer/src/voicebank/tractVowel';
import { alignBakedPhonemes } from './packages/engine-renderer/src/voicebank/bake';
import { resamplePcm, UTAU_SAMPLE_RATE } from './packages/engine-renderer/src/utauPcm';
import type { ConsonantSpec } from './packages/engine-renderer/src/consonant/types';
import { withoutBankConsonant } from './packages/engine-renderer/src/voicebank/build';
import { LanguageProvider, useLanguage } from './contexts/LanguageContext';
import { AppFeedbackProvider, useAppFeedback } from './contexts/AppFeedbackContext';
import { AudioFile, UIConfig } from './types';
import { LANGUAGE_LABELS } from './utils/translations';
import { useIsMobile } from './utils/useIsMobile';
import { buildZipBlobAsync, type ZipFileInput } from './utils/zipAsync';
import {
    AUTOSAVE_INTERVAL_MS,
    AUTOSAVE_OTZ_PREFIX,
    MAX_FILE_BYTES,
    MAX_ICON_BASE64_LENGTH,
    MAX_PROJECT_BYTES,
    MAX_TOTAL_UPLOAD_BYTES,
    MAX_UPLOAD_FILES,
    MAX_ZIP_ENTRIES,
    MAX_ZIP_ENTRY_BYTES,
    MAX_ZIP_TOTAL_BYTES,
    PROJECT_VERSION,
    ProjectStorageError,
    arrayBufferToBase64,
    base64ToArrayBuffer,
    clearAutosavePayload,
    decodeAudioDataUrl,
    encodeProjectWav,
    extractPackedAudioEntries,
    isIncrementalAutosave,
    isZipBuffer,
    readAutosavePayload,
    readIncrementalAutosaveAudio,
    readPackedManifestOnly,
    safeZipAudioPath,
    sanitizeAdvancedTabsState,
    sanitizeEasyPackage,
    sanitizeOtoOverrides,
    sanitizeUiConfig,
    triggerBlobDownload,
    validateLegacyProjectData,
    writeAutosavePayload,
    writeIncrementalAutosave,
    type AdvancedTabHandle,
    type AdvancedTabsProjectState,
    type AutosavePayload,
    type EasyPackageState,
    type LegacySerializedProjectData,
    type PackedProjectFileData,
    type PackedSerializedProjectData,
    type ProjectAppMode,
    type ProjectTabId,
} from './utils/projectStorage';

type TabId = ProjectTabId;
type AppMode = ProjectAppMode;
type HistoryState =
    | {
        kind?: 'files';
        files: AudioFile[];
        activeFileId: string | null;
    }
    | {
        kind: 'custom';
        undo: () => void;
        redo: () => void;
    };
type TabHistory = {
    undo: HistoryState[];
    redo: HistoryState[];
};

/** Easy mode (M2) is the first screen; the five tool tabs live under "advanced". */
const APP_MODE_KEY = 'otonashi.appMode';
const readAppMode = (): AppMode => {
    try {
        const v = localStorage.getItem(APP_MODE_KEY);
        if (v === 'advanced' || v === 'oto') return v;
        return 'easy';
    } catch { return 'easy'; }
};

/** Monotonic identity per AudioBuffer so length-preserving studio edits always update autosaveSignature and IDB audio keys. */
const bufferVersionMap = new WeakMap<AudioBuffer, number>();
let nextBufferVersion = 1;
const getBufferVersion = (buffer: AudioBuffer): number => {
    let ver = bufferVersionMap.get(buffer);
    if (ver === undefined) {
        ver = nextBufferVersion++;
        bufferVersionMap.set(buffer, ver);
    }
    return ver;
};

const createEmptyTabHistories = (): Record<TabId, TabHistory> => ({
    editor: { undo: [], redo: [] },
    generator: { undo: [], redo: [] },
    consonant: { undo: [], redo: [] },
    sim: { undo: [], redo: [] },
    vocoder: { undo: [], redo: [] },
    timbre: { undo: [], redo: [] },
});

const normalizeTabId = (value: unknown): TabId => {
    // Tabs merged in M0: 'vowel' is now a view of 'sim'; 'misc' (pitch tuning) and 'frq' moved into the studio side panel.
    if (value === 'vowel') return 'sim';
    if (value === 'misc' || value === 'frq') return 'editor';
    const tabIds: TabId[] = ['editor', 'generator', 'consonant', 'sim', 'vocoder', 'timbre'];
    return tabIds.includes(value as TabId) ? value as TabId : 'editor';
};

const APP_TEXT = {
    ko: {
        subtitle: 'Augmented Vocal-Tract & Nasal Simulator',
        monitor: '모니터',
        tabs: {
            editor: '스튜디오',
            generator: '자음 생성기',
            consonant: '자모음 합성기',
            sim: '성도',
            vocoder: '보코더',
            timbre: '음색 프리셋',
        },
        undo: '현재 탭 작업 되돌리기 (Ctrl+Z)',
        redo: '현재 탭 작업 다시 실행 (Ctrl+Shift+Z / Ctrl+Y)',
        exportProject: '프로젝트 저장 (Ctrl+S)',
        importProject: '프로젝트 열기',
        autosaveSaving: '자동 저장 중...',
        autosavePending: '변경됨',
        autosaveSaved: (time: string) => `자동 저장됨 ${time}`,
        help: '사용 가이드',
        projectSaveError: '프로젝트를 저장하는 중 오류가 발생했습니다.',
        projectLoadError: '프로젝트를 불러오는 중 오류가 발생했습니다.',
        projectTooLarge: '프로젝트 크기가 안전 한도를 초과했습니다.',
        projectInvalidFormat: '유효한 OTONASHI 프로젝트 파일(.otz / .json)이 아닙니다.',
        projectMissingAudio: (count: number) => `프로젝트를 불러왔지만 오디오 파일 ${count}개를 찾을 수 없어 제외되었습니다.`,
        projectSavedToast: '프로젝트(.otz)를 저장했습니다.',
        projectLoadedToast: '프로젝트를 불러왔습니다.',
        uploadTooMany: (max: number) => `파일이 너무 많습니다. 한 번에 최대 ${max}개까지 업로드할 수 있습니다.`,
        uploadTooLarge: '업로드 총 용량이 안전 한도를 초과했습니다. 파일 크기를 줄여 주세요.',
        uploadSkipped: (count: number) => `오디오 파일 ${count}개는 용량 초과 또는 형식 오류로 건너뛰었습니다.`,
        saveToRackTitle: '보관함에 저장',
        saveToRackPrompt: '보관함에 저장할 파일 이름을 입력하세요.',
        savedToRackToast: (name: string) => `보관함에 「${name}」을(를) 저장했습니다.`,
    },
    en: {
        subtitle: 'Augmented Vocal-Tract & Nasal Simulator',
        monitor: 'Monitor',
        tabs: {
            editor: 'Studio',
            generator: 'Consonant Gen',
            consonant: 'C-V Mixer',
            sim: 'Vocal Tract',
            vocoder: 'Vocoder',
            timbre: 'Timbres',
        },
        undo: 'Undo current tab (Ctrl+Z)',
        redo: 'Redo current tab (Ctrl+Shift+Z / Ctrl+Y)',
        exportProject: 'Save project (Ctrl+S)',
        importProject: 'Open project',
        autosaveSaving: 'Autosaving...',
        autosavePending: 'Unsaved',
        autosaveSaved: (time: string) => `Autosaved ${time}`,
        help: 'Guide',
        projectSaveError: 'An error occurred while saving the project.',
        projectLoadError: 'An error occurred while loading the project.',
        projectTooLarge: 'The project exceeds the safe size limit.',
        projectInvalidFormat: 'This file is not a valid OTONASHI project (.otz / .json).',
        projectMissingAudio: (count: number) => `Project loaded, but ${count} audio file(s) were missing from the archive.`,
        projectSavedToast: 'Project (.otz) saved.',
        projectLoadedToast: 'Project loaded.',
        uploadTooMany: (max: number) => `Too many files. Please upload up to ${max} files at once.`,
        uploadTooLarge: 'Upload size exceeds the safe limit. Please reduce the total file size.',
        uploadSkipped: (count: number) => `Skipped ${count} audio file(s) due to size limit or unsupported format.`,
        saveToRackTitle: 'Save to Rack',
        saveToRackPrompt: 'Enter a file name to save in the rack.',
        savedToRackToast: (name: string) => `Saved "${name}" to the file rack.`,
    },
    ja: {
        subtitle: 'Augmented Vocal-Tract & Nasal Simulator',
        monitor: 'モニター',
        tabs: {
            editor: 'スタジオ',
            generator: '子音生成',
            consonant: 'C-V ミキサー',
            sim: '声道',
            vocoder: 'ボコーダー',
            timbre: '音色',
        },
        undo: '現在のタブを元に戻す (Ctrl+Z)',
        redo: '現在のタブをやり直す (Ctrl+Shift+Z / Ctrl+Y)',
        exportProject: 'プロジェクトを保存 (Ctrl+S)',
        importProject: 'プロジェクトを開く',
        autosaveSaving: '自動保存中...',
        autosavePending: '未保存',
        autosaveSaved: (time: string) => `自動保存 ${time}`,
        help: 'ガイド',
        projectSaveError: 'プロジェクトの保存中にエラーが発生しました。',
        projectLoadError: 'プロジェクトの読み込み中にエラーが発生しました。',
        projectTooLarge: 'プロジェクトのサイズが安全上限を超えています。',
        projectInvalidFormat: '有効な OTONASHI プロジェクトファイル (.otz / .json) ではありません。',
        projectMissingAudio: (count: number) => `プロジェクトを読み込みましたが、${count} 件の音声ファイルが見つかりませんでした。`,
        projectSavedToast: 'プロジェクト (.otz) を保存しました。',
        projectLoadedToast: 'プロジェクトを読み込みました。',
        uploadTooMany: (max: number) => `ファイル数が多すぎます。一度に最大 ${max} 件までアップロードできます。`,
        uploadTooLarge: 'アップロード合計サイズが安全上限を超えています。ファイルサイズを減らしてください。',
        uploadSkipped: (count: number) => `${count} 件の音声ファイルはサイズ超過または形式エラーのためスキップしました。`,
        saveToRackTitle: 'ラックに保存',
        saveToRackPrompt: 'ラックに保存するファイル名を入力してください。',
        savedToRackToast: (name: string) => `ラックに「${name}」を保存しました。`,
    },
} as const;

const AppContent: React.FC = () => {
    const { language, cycleLanguage } = useLanguage();
    const feedback = useAppFeedback();
    const text = APP_TEXT[language];
    const [audioContext] = useState(() => new (window.AudioContext || (window as any).webkitAudioContext)());
    const [files, setFiles] = useState<AudioFile[]>([]);
    const [activeFileId, setActiveFileId] = useState<string | null>(null);
    const [activeTab, setActiveTab] = useState<TabId>('editor');
    const [showHelp, setShowHelp] = useState(false);
    const [otoOverrides, setOtoOverrides] = useState<Record<string, ParsedOtoEntry>>({});
    const [bankIcon, setBankIcon] = useState<VoicebankIconAsset | null>(null);
    const [includeSampleWav, setIncludeSampleWav] = useState<boolean>(true);
    const [otoSession, setOtoSession] = useState<OtoTabSession | null>(null);
    const [otoMounted, setOtoMounted] = useState<boolean>(() => readAppMode() === 'oto');
    const easyOtoImporterRef = useRef<(() => Promise<OtoTabSession | null>) | null>(null);
    const easyPackage = useMemo<EasyPackageState | undefined>(() => {
        const out: EasyPackageState = {};
        if (!includeSampleWav) out.includeSampleWav = false;
        if (bankIcon && bankIcon.bytes.byteLength > 0) {
            const copy = new Uint8Array(bankIcon.bytes.byteLength);
            copy.set(bankIcon.bytes);
            const b64 = arrayBufferToBase64(copy.buffer);
            if (b64.length <= MAX_ICON_BASE64_LENGTH) {
                out.iconFilename = bankIcon.filename;
                out.iconBase64 = b64;
            }
        }
        return Object.keys(out).length > 0 ? out : undefined;
    }, [bankIcon, includeSampleWav]);
    const [showAudioStatus, setShowAudioStatus] = useState(false);
    useEffect(() => {
        const onAndroidDownload = (ev: Event) => {
            const detail = (ev as CustomEvent<{ ok: boolean; filename?: string; location?: string; error?: string }>).detail;
            if (!detail) return;
            if (!detail.ok) {
                const msg = language === 'ko'
                    ? `저장 실패 (${detail.filename ?? ''}): ${detail.error ?? '알 수 없는 오류'}`
                    : language === 'ja'
                        ? `保存失敗 (${detail.filename ?? ''}): ${detail.error ?? '不明なエラー'}`
                        : `Export failed (${detail.filename ?? ''}): ${detail.error ?? 'Unknown error'}`;
                feedback.toast(msg, 'error', 6500);
            }
        };
        window.addEventListener('otonashi-android-download', onAndroidDownload);
        return () => window.removeEventListener('otonashi-android-download', onAndroidDownload);
    }, [feedback, language]);
    const helpCloseStreakRef = useRef<{ count: number; lastAt: number }>({ count: 0, lastAt: 0 });
    const handleCloseHelp = useCallback(() => {
        setShowHelp(false);
        const now = Date.now();
        const prev = helpCloseStreakRef.current;
        const nextCount = now - prev.lastAt <= 10000 ? prev.count + 1 : 1;
        if (nextCount >= 5) {
            helpCloseStreakRef.current = { count: 0, lastAt: 0 };
            setShowAudioStatus(true);
        } else {
            helpCloseStreakRef.current = { count: nextCount, lastAt: now };
        }
    }, []);
    const [appMode, setAppModeState] = useState<AppMode>(readAppMode);
    const [easyRecipe, setEasyRecipe] = useState<EasyRecipe>(createDefaultEasyRecipe);
    // Easy mode's own undo / redo (its settings, cell edits and bake-ins), separate from the
    // advanced tabs' file history. A burst of changes (a slider drag) is one step.
    const easyHistoryRef = useRef<{ undo: EasyRecipe[]; redo: EasyRecipe[]; last: EasyRecipe; lastAt: number; skip: boolean }>({ undo: [], redo: [], last: easyRecipe, lastAt: 0, skip: false });
    const [easyHistorySize, setEasyHistorySize] = useState({ undo: 0, redo: 0 });
    useEffect(() => {
        const h = easyHistoryRef.current;
        if (h.last === easyRecipe) return;
        if (h.skip) {
            h.skip = false;
        } else {
            const now = Date.now();
            if (now - h.lastAt > 700 || h.undo.length === 0) h.undo = [...h.undo.slice(-49), h.last];
            h.lastAt = now;
            h.redo = [];
        }
        h.last = easyRecipe;
        setEasyHistorySize({ undo: h.undo.length, redo: h.redo.length });
    }, [easyRecipe]);
    /** A loaded project or restored autosave starts a fresh easy-mode history. */
    const resetEasyRecipe = useCallback((recipe: EasyRecipe) => {
        easyHistoryRef.current = { undo: [], redo: [], last: recipe, lastAt: 0, skip: false };
        setEasyHistorySize({ undo: 0, redo: 0 });
        setEasyRecipe(recipe);
    }, []);
    const stepEasyHistory = useCallback((direction: 'undo' | 'redo') => {
        const h = easyHistoryRef.current;
        const from = direction === 'undo' ? h.undo : h.redo;
        if (from.length === 0) return;
        const target = from[from.length - 1];
        if (direction === 'undo') { h.undo = h.undo.slice(0, -1); h.redo = [...h.redo, h.last]; }
        else { h.redo = h.redo.slice(0, -1); h.undo = [...h.undo, h.last]; }
        h.skip = true;
        h.lastAt = 0;
        setEasyHistorySize({ undo: h.undo.length, redo: h.redo.length });
        setEasyRecipe(target);
    }, []);
    const [consonantEditRequest, setConsonantEditRequest] = useState<ConsonantEditRequest | null>(null);
    const [tractCellRequest, setTractCellRequest] = useState<TractCellEditRequest | null>(null);
    const [bakeRequest, setBakeRequest] = useState<BakeRequest | null>(null);
    const setAppMode = useCallback((mode: AppMode) => {
        setAppModeState(mode);
        try { localStorage.setItem(APP_MODE_KEY, mode); } catch { /* storage unavailable */ }
    }, []);
    const [fileCounter, setFileCounter] = useState(1);
    const isMobile = useIsMobile();
    // On a phone the rack is a drawer over the screen (closed until asked for) and the header's
    // less-used controls sit in a menu; the desktop side rail keeps its own open state.
    const [isRackOpen, setIsRackOpen] = useState(true);
    const [isRackDrawerOpen, setIsRackDrawerOpen] = useState(false);
    const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
    useEffect(() => {
        if (!isMobile) { setIsRackDrawerOpen(false); setIsMobileMenuOpen(false); }
    }, [isMobile]);
    const [tabHistories, setTabHistories] = useState<Record<TabId, TabHistory>>(createEmptyTabHistories);
    const [pendingRecoveryTs, setPendingRecoveryTs] = useState<number | null>(null);
    // No autosave until the stored one has been looked at and, if there is one, the user has
    // answered the restore prompt: saving the fresh, empty start would overwrite it.
    const [recoveryChecked, setRecoveryChecked] = useState(false);
    const [isRecovering, setIsRecovering] = useState(false);
    const [monitorVolume, setMonitorVolume] = useState(80);
    const [isResizing, setIsResizing] = useState(false);
    const [uiConfig, setUiConfig] = useState<UIConfig>({
        primaryColor: '#209ad6',
        accentColor: '#ec4899',
        bgColor: '#f8f8f6',
        panelRadius: '1.5rem',
        headerHeight: '3.5rem',
        sidebarWidth: 256,
    });
    const fileInputRef = useRef<HTMLInputElement>(null);
    const importedVoicebankIdsRef = useRef<Set<string>>(new Set());
    const autosaveTimerRef = useRef<number | null>(null);
    const autosaveInFlightRef = useRef(false);
    const autosaveQueuedRef = useRef(false);
    const autosaveEpochRef = useRef(0);
    const lastAutosaveSignatureRef = useRef('');
    const autosaveSignatureRef = useRef('');
    const lastSavedDataSignatureRef = useRef('');
    const dataSignatureRef = useRef('');
    const [projectImportSeq, setProjectImportSeq] = useState(0);
    const lastProjectImportSeqRef = useRef(0);
    const [isProjectBusy, setIsProjectBusy] = useState(false);
    const [autosaveState, setAutosaveState] = useState<'idle' | 'pending' | 'saving' | 'saved'>('idle');
    const [lastAutosavedAt, setLastAutosavedAt] = useState<number | null>(null);
    const exportProjectRef = useRef<() => Promise<void>>(async () => {});
    const [advancedRevision, setAdvancedRevision] = useState(0);
    const notifyAdvancedStateChange = useCallback(() => {
        setAdvancedRevision(v => v + 1);
    }, []);
    // Lazy-mount advanced tabs only on first visit so mobile startup & Easy Mode avoid mounting 5 heavy editors.
    const [mountedTabs, setMountedTabs] = useState<Partial<Record<TabId, true>>>(() =>
        readAppMode() === 'advanced' ? { editor: true } : {}
    );
    useEffect(() => {
        if (appMode === 'oto') {
            setOtoMounted(true);
            return;
        }
        if (appMode !== 'advanced') return;
        setMountedTabs(prev => (prev[activeTab] ? prev : { ...prev, [activeTab]: true }));
    }, [appMode, activeTab]);

    // Holds imported state for advanced tabs that haven't mounted yet; applied the instant they mount
    // and preserved verbatim if the user re-saves before visiting them.
    const pendingAdvancedTabsRef = useRef<AdvancedTabsProjectState>({});
    const makeTabHandleRef = (tab: TabId): React.MutableRefObject<AdvancedTabHandle | null> => {
        let current: AdvancedTabHandle | null = null;
        return {
            get current() { return current; },
            set current(val: AdvancedTabHandle | null) {
                current = val;
                if (val && Object.prototype.hasOwnProperty.call(pendingAdvancedTabsRef.current, tab)) {
                    const pending = pendingAdvancedTabsRef.current[tab];
                    delete pendingAdvancedTabsRef.current[tab];
                    val.importState(pending ?? null);
                }
            },
        };
    };
    const studioHandleRef = useRef<React.MutableRefObject<AdvancedTabHandle | null>>(null as any);
    const generatorHandleRef = useRef<React.MutableRefObject<AdvancedTabHandle | null>>(null as any);
    const consonantHandleRef = useRef<React.MutableRefObject<AdvancedTabHandle | null>>(null as any);
    const simHandleRef = useRef<React.MutableRefObject<AdvancedTabHandle | null>>(null as any);
    const vocoderHandleRef = useRef<React.MutableRefObject<AdvancedTabHandle | null>>(null as any);
    if (!studioHandleRef.current) studioHandleRef.current = makeTabHandleRef('editor');
    if (!generatorHandleRef.current) generatorHandleRef.current = makeTabHandleRef('generator');
    if (!consonantHandleRef.current) consonantHandleRef.current = makeTabHandleRef('consonant');
    if (!simHandleRef.current) simHandleRef.current = makeTabHandleRef('sim');
    if (!vocoderHandleRef.current) vocoderHandleRef.current = makeTabHandleRef('vocoder');

    const monitorGainValue = monitorVolume / 100;
    const activeFile = useMemo(() => files.find(f => f.id === activeFileId), [files, activeFileId]);
    const tabConfig: Array<{ id: TabId; label: string; Icon: typeof AudioLines }> = [
        { id: 'editor', label: text.tabs.editor, Icon: AudioLines },
        { id: 'generator', label: text.tabs.generator, Icon: Wand2 },
        { id: 'consonant', label: text.tabs.consonant, Icon: Combine },
        { id: 'sim', label: text.tabs.sim, Icon: Mic2 },
        { id: 'vocoder', label: text.tabs.vocoder, Icon: Cpu },
        { id: 'timbre', label: text.tabs.timbre, Icon: Palette },
    ];
    const activeTabHistory = tabHistories[activeTab];

    const maxHistorySteps = isMobile ? 10 : 30;
    const commitHistory = useCallback((currentFiles: AudioFile[], currentActiveFileId: string | null, targetTab: TabId = activeTab) => {
        setTabHistories(prev => {
            const tabHistory = prev[targetTab];
            const nextUndo: HistoryState[] = [...tabHistory.undo.slice(-(maxHistorySteps - 1)), { kind: 'files', files: [...currentFiles], activeFileId: currentActiveFileId }];
            return {
                ...prev,
                [targetTab]: {
                    undo: nextUndo,
                    redo: [],
                },
            };
        });
    }, [activeTab, maxHistorySteps]);

    const commitCustomHistory = useCallback((undo: () => void, redo: () => void, targetTab: TabId = 'editor') => {
        setTabHistories(prev => {
            const tabHistory = prev[targetTab];
            const nextUndo: HistoryState[] = [...tabHistory.undo.slice(-(maxHistorySteps - 1)), { kind: 'custom', undo, redo }];
            return {
                ...prev,
                [targetTab]: {
                    undo: nextUndo,
                    redo: [],
                },
            };
        });
    }, [maxHistorySteps]);

    const handleGlobalUndo = useCallback(() => {
        // In easy mode, undo is easy mode's own (not the rack's: that removed the source file).
        if (appMode === 'oto') return;
        if (appMode === 'easy') { stepEasyHistory('undo'); return; }
        const currentHistory = tabHistories[activeTab];
        if (!currentHistory || currentHistory.undo.length === 0) return;
        const prevState = currentHistory.undo[currentHistory.undo.length - 1];

        if (prevState.kind === 'custom') {
            setTabHistories(prev => {
                const history = prev[activeTab];
                return {
                    ...prev,
                    [activeTab]: {
                        undo: history.undo.slice(0, -1),
                        redo: [...history.redo, prevState],
                    },
                };
            });
            prevState.undo();
            return;
        }

        setTabHistories(prev => {
            const history = prev[activeTab];
            return {
                ...prev,
                [activeTab]: {
                    undo: history.undo.slice(0, -1),
                    redo: [...history.redo, { kind: 'files', files: [...files], activeFileId }],
                },
            };
        });
        setFiles(prevState.files);
        setActiveFileId(prevState.activeFileId);
    }, [tabHistories, activeTab, files, activeFileId, appMode, stepEasyHistory]);

    const handleGlobalRedo = useCallback(() => {
        if (appMode === 'oto') return;
        if (appMode === 'easy') { stepEasyHistory('redo'); return; }
        const currentHistory = tabHistories[activeTab];
        if (!currentHistory || currentHistory.redo.length === 0) return;
        const nextState = currentHistory.redo[currentHistory.redo.length - 1];

        if (nextState.kind === 'custom') {
            setTabHistories(prev => {
                const history = prev[activeTab];
                return {
                    ...prev,
                    [activeTab]: {
                        undo: [...history.undo, nextState],
                        redo: history.redo.slice(0, -1),
                    },
                };
            });
            nextState.redo();
            return;
        }

        setTabHistories(prev => {
            const history = prev[activeTab];
            return {
                ...prev,
                [activeTab]: {
                    undo: [...history.undo, { kind: 'files', files: [...files], activeFileId }],
                    redo: history.redo.slice(0, -1),
                },
            };
        });
        setFiles(nextState.files);
        setActiveFileId(nextState.activeFileId);
    }, [tabHistories, activeTab, files, activeFileId, appMode, stepEasyHistory]);

    useEffect(() => {
        const rootStyle = document.documentElement.style;
        const safeUi = sanitizeUiConfig(uiConfig)!;
        rootStyle.setProperty('--primary', safeUi.primaryColor);
        rootStyle.setProperty('--accent', safeUi.accentColor);
        rootStyle.setProperty('--app-bg', safeUi.bgColor);
        rootStyle.setProperty('--radius', safeUi.panelRadius);
        rootStyle.setProperty('--header-h', safeUi.headerHeight);
        rootStyle.setProperty('--sidebar-w', `${isRackOpen ? safeUi.sidebarWidth : 48}px`);
    }, [uiConfig, isRackOpen]);

    useEffect(() => {
        const handleMouseMove = (e: MouseEvent) => {
            if (!isResizing) return;
            const newWidth = Math.max(200, Math.min(600, e.clientX));
            setUiConfig(prev => ({ ...prev, sidebarWidth: newWidth }));
        };

        const handleMouseUp = () => setIsResizing(false);

        if (isResizing) {
            window.addEventListener('mousemove', handleMouseMove);
            window.addEventListener('mouseup', handleMouseUp);
        }

        return () => {
            window.removeEventListener('mousemove', handleMouseMove);
            window.removeEventListener('mouseup', handleMouseUp);
        };
    }, [isResizing]);

    const ensureAudioContext = async () => {
        if (audioContext.state === 'suspended') {
            await audioContext.resume();
        }
    };

    const decodeAudioBuffer = useCallback(async (arrayBuffer: ArrayBuffer): Promise<AudioBuffer> => {
        const safeBuffer = arrayBuffer.slice(0);
        const decode = audioContext.decodeAudioData.bind(audioContext) as any;
        if (decode.length <= 1) {
            return await audioContext.decodeAudioData(safeBuffer);
        }
        return await new Promise<AudioBuffer>((resolve, reject) => {
            decode(safeBuffer, resolve, reject);
        });
    }, [audioContext]);

    const collectAdvancedTabsState = useCallback((): AdvancedTabsProjectState | undefined => {
        const collected: AdvancedTabsProjectState = {};
        const entries: Array<[TabId, React.MutableRefObject<AdvancedTabHandle | null>]> = [
            ['editor', studioHandleRef.current],
            ['generator', generatorHandleRef.current],
            ['consonant', consonantHandleRef.current],
            ['sim', simHandleRef.current],
            ['vocoder', vocoderHandleRef.current],
        ];
        for (const [tab, handleRef] of entries) {
            if (handleRef.current) {
                const state = handleRef.current.exportState();
                if (state) collected[tab] = state;
            } else if (pendingAdvancedTabsRef.current[tab]) {
                collected[tab] = pendingAdvancedTabsRef.current[tab];
            }
        }
        return Object.keys(collected).length > 0 ? collected : undefined;
    }, []);

    const applyImportedProject = useCallback((importedFiles: AudioFile[], data: {
        ui?: UIConfig;
        activeFileId?: string | null;
        activeTab?: TabId;
        fileCounter?: number;
        appMode?: AppMode;
        easyRecipe?: unknown;
        easyPackage?: unknown;
        otoOverrides?: unknown;
        advancedTabs?: unknown;
    }) => {
        // Cancel any in-flight autosave from the previous project and avoid immediate redundant re-save.
        autosaveEpochRef.current += 1;
        setProjectImportSeq(seq => seq + 1);
        importedVoicebankIdsRef.current.clear();
        // Clear any open easy-mode -> advanced-tab hand-off edits from the previous project.
        setBakeRequest(null);
        setConsonantEditRequest(null);
        setTractCellRequest(null);
        setOtoSession(null);
        setOtoOverrides(sanitizeOtoOverrides(data.otoOverrides) ?? {});

        const pkg = sanitizeEasyPackage(data.easyPackage);
        setIncludeSampleWav(pkg?.includeSampleWav !== false);
        if (pkg?.iconBase64) {
            try {
                const iconBuf = base64ToArrayBuffer(pkg.iconBase64);
                const iconBytes = new Uint8Array(iconBuf);
                const previewUrl = URL.createObjectURL(new Blob([iconBytes], { type: 'image/png' }));
                setBankIcon({ filename: pkg.iconFilename ?? 'icon.png', bytes: iconBytes, previewUrl });
            } catch {
                setBankIcon(null);
            }
        } else {
            setBankIcon(null);
        }

        const safeUi = sanitizeUiConfig(data.ui);
        if (safeUi) setUiConfig(safeUi);
        setFiles(importedFiles);
        const validActiveId =
            typeof data.activeFileId === 'string' && importedFiles.some(f => f.id === data.activeFileId)
                ? data.activeFileId
                : (importedFiles[0]?.id ?? null);
        setActiveFileId(validActiveId);
        setActiveTab(normalizeTabId(data.activeTab));
        const validCounter =
            typeof data.fileCounter === 'number' && Number.isFinite(data.fileCounter) && data.fileCounter >= 1
                ? Math.floor(data.fileCounter)
                : Math.max(1, importedFiles.length + 1);
        setFileCounter(validCounter);
        setTabHistories(createEmptyTabHistories());
        resetEasyRecipe(sanitizeEasyRecipe(data.easyRecipe) ?? createDefaultEasyRecipe());
        if (data.appMode === 'easy' || data.appMode === 'advanced' || data.appMode === 'oto') setAppMode(data.appMode);

        const safeAdvanced = sanitizeAdvancedTabsState(data.advancedTabs);
        const tabHandles: Array<[TabId, React.MutableRefObject<AdvancedTabHandle | null>]> = [
            ['editor', studioHandleRef.current],
            ['generator', generatorHandleRef.current],
            ['consonant', consonantHandleRef.current],
            ['sim', simHandleRef.current],
            ['vocoder', vocoderHandleRef.current],
        ];
        pendingAdvancedTabsRef.current = {};
        for (const [tab, handleRef] of tabHandles) {
            const incoming = safeAdvanced?.[tab] ?? null;
            if (handleRef.current) {
                handleRef.current.importState(incoming);
            } else if (incoming) {
                pendingAdvancedTabsRef.current[tab] = incoming;
            }
        }
    }, [setAppMode, resetEasyRecipe]);

    const applyLegacyProjectData = useCallback(async (raw: unknown) => {
        const data = validateLegacyProjectData(raw);
        const importedFiles: AudioFile[] = [];
        const seenIds = new Set<string>();
        let totalDecodedBytes = 0;
        for (let i = 0; i < data.files.length; i++) {
            const item = data.files[i];
            const audioBytes = decodeAudioDataUrl(item.data);
            if (audioBytes.byteLength > MAX_ZIP_ENTRY_BYTES) {
                throw new ProjectStorageError('ENTRY_TOO_LARGE', 'Legacy audio entry exceeds size limit');
            }
            totalDecodedBytes += audioBytes.byteLength;
            if (totalDecodedBytes > MAX_ZIP_TOTAL_BYTES) {
                throw new ProjectStorageError('TOTAL_UNCOMPRESSED_TOO_LARGE', 'Legacy project exceeds total size limit');
            }
            const buffer = await decodeAudioBuffer(audioBytes);
            let id = item.id.trim() || `file_${i}`;
            let dup = 1;
            while (seenIds.has(id)) id = `${item.id}_${dup++}`;
            seenIds.add(id);
            importedFiles.push({ id, name: item.name.trim() || `${id}.wav`, buffer });
        }
        applyImportedProject(importedFiles, data);
    }, [applyImportedProject, decodeAudioBuffer]);

    const buildPackedProjectManifest = useCallback((): PackedSerializedProjectData => {
        const usedPaths = new Set<string>();
        const packedFiles: PackedProjectFileData[] = files.map((file, idx) => ({
            id: file.id,
            name: file.name,
            path: safeZipAudioPath(file.id, idx, usedPaths),
        }));
        const advancedTabs = collectAdvancedTabsState();
        const manifest: PackedSerializedProjectData = {
            version: PROJECT_VERSION,
            format: 'otz',
            timestamp: Date.now(),
            files: packedFiles,
            ui: uiConfig,
            activeFileId,
            activeTab,
            fileCounter,
            appMode,
            easyRecipe,
        };
        if (easyPackage) manifest.easyPackage = easyPackage;
        if (Object.keys(otoOverrides).length > 0) manifest.otoOverrides = otoOverrides;
        if (advancedTabs) manifest.advancedTabs = advancedTabs;
        return manifest;
    }, [files, uiConfig, activeFileId, activeTab, fileCounter, appMode, easyRecipe, easyPackage, otoOverrides, collectAdvancedTabsState]);

    /** `store`: audio kept uncompressed (fallback autosave: faster, size matters less than in a project file). */
    const buildPackedProjectBlob = useCallback(async (options: { store?: boolean } = {}): Promise<Blob> => {
        if (files.length + 1 > MAX_ZIP_ENTRIES) {
            throw new ProjectStorageError('TOO_MANY_ENTRIES', `Too many files in project (${files.length})`);
        }
        const manifest = buildPackedProjectManifest();
        const zipEntries: ZipFileInput[] = [
            { path: 'project.json', data: JSON.stringify(manifest) },
        ];

        const fileById = new Map<string, AudioFile>(files.map(f => [f.id, f]));
        let totalUncompressed = 0;
        for (const item of manifest.files) {
            const src = fileById.get(item.id);
            if (!src) continue;
            const bytes = encodeProjectWav(src.buffer);
            if (bytes.byteLength > MAX_ZIP_ENTRY_BYTES) {
                throw new ProjectStorageError('ENTRY_TOO_LARGE', `Audio "${src.name}" exceeds entry size limit`);
            }
            totalUncompressed += bytes.byteLength;
            if (totalUncompressed > MAX_ZIP_TOTAL_BYTES) {
                throw new ProjectStorageError('TOTAL_UNCOMPRESSED_TOO_LARGE', 'Project exceeds uncompressed size limit');
            }
            zipEntries.push({ path: item.path, data: bytes, store: options.store });
        }
        const blob = await buildZipBlobAsync(zipEntries, {
            level: options.store ? 0 : (isMobile ? 2 : 6),
        });
        if (!options.store && blob.size > MAX_PROJECT_BYTES) {
            throw new ProjectStorageError('PROJECT_TOO_LARGE', 'Project archive exceeds maximum file size');
        }
        return blob;
    }, [buildPackedProjectManifest, files, isMobile]);

    const applyPackedProjectData = useCallback(async (manifest: PackedSerializedProjectData, zip: JSZip): Promise<string[]> => {
        const { entries, missingNames } = await extractPackedAudioEntries(manifest, zip);
        const importedFiles: AudioFile[] = [];
        for (const item of entries) {
            const buffer = await decodeAudioBuffer(item.bytes);
            importedFiles.push({ id: item.id, name: item.name, buffer });
        }
        applyImportedProject(importedFiles, manifest);
        return missingNames;
    }, [applyImportedProject, decodeAudioBuffer]);

    const getAutosaveTimestamp = useCallback(async (raw: AutosavePayload): Promise<number> => {
        if (isIncrementalAutosave(raw)) {
            return typeof raw.manifest.timestamp === 'number' && Number.isFinite(raw.manifest.timestamp)
                ? raw.manifest.timestamp
                : Date.now();
        }
        if (typeof raw === 'string') {
            if (raw.startsWith(AUTOSAVE_OTZ_PREFIX)) {
                const packed = raw.slice(AUTOSAVE_OTZ_PREFIX.length);
                const { manifest } = await readPackedManifestOnly(base64ToArrayBuffer(packed));
                return typeof manifest.timestamp === 'number' && Number.isFinite(manifest.timestamp) ? manifest.timestamp : Date.now();
            }
            const parsed = validateLegacyProjectData(JSON.parse(raw));
            return typeof parsed.timestamp === 'number' && Number.isFinite(parsed.timestamp) ? parsed.timestamp : Date.now();
        }
        const { manifest } = await readPackedManifestOnly(raw);
        return typeof manifest.timestamp === 'number' && Number.isFinite(manifest.timestamp) ? manifest.timestamp : Date.now();
    }, []);

    const applyAutosavePayload = useCallback(async (raw: AutosavePayload): Promise<string[]> => {
        if (isIncrementalAutosave(raw)) {
            const { entries, missingNames } = await readIncrementalAutosaveAudio(raw);
            const importedFiles: AudioFile[] = [];
            for (const item of entries) {
                const buffer = await decodeAudioBuffer(item.bytes);
                importedFiles.push({ id: item.id, name: item.name, buffer });
            }
            applyImportedProject(importedFiles, raw.manifest);
            return missingNames;
        }
        if (typeof raw === 'string') {
            if (raw.startsWith(AUTOSAVE_OTZ_PREFIX)) {
                const packed = raw.slice(AUTOSAVE_OTZ_PREFIX.length);
                const { manifest, zip } = await readPackedManifestOnly(base64ToArrayBuffer(packed));
                return await applyPackedProjectData(manifest, zip);
            }
            const parsed = JSON.parse(raw) as LegacySerializedProjectData;
            await applyLegacyProjectData(parsed);
            return [];
        }
        const { manifest, zip } = await readPackedManifestOnly(raw);
        return await applyPackedProjectData(manifest, zip);
    }, [applyImportedProject, applyLegacyProjectData, applyPackedProjectData, decodeAudioBuffer]);

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (!(e.ctrlKey || e.metaKey)) return;
            const key = e.key.toLowerCase();
            if (key === 's' && !e.shiftKey && !e.altKey) {
                e.preventDefault();
                void exportProjectRef.current();
                return;
            }
            const target = e.target as HTMLElement | null;
            const tagName = target?.tagName?.toLowerCase();
            const isTextInput = !!target && (target.isContentEditable || tagName === 'input' || tagName === 'textarea' || tagName === 'select');
            if (isTextInput) return;
            if (key === 'y' && !e.shiftKey) {
                e.preventDefault();
                handleGlobalRedo();
                return;
            }
            if (key !== 'z') return;
            e.preventDefault();
            if (e.shiftKey) handleGlobalRedo();
            else handleGlobalUndo();
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [handleGlobalUndo, handleGlobalRedo]);

    // Easy-mode recipe, packaging options, oto overrides, buffer identity, and advanced tab revisions all count toward autosave.
    const dataSignature = useMemo(() => {
        const fileSig = files.map(f => `${f.id}:${f.name}:${getBufferVersion(f.buffer)}:${f.buffer.length}:${f.buffer.sampleRate}`).join('|');
        return `${fileCounter}::${fileSig}::${JSON.stringify(easyRecipe)}::${JSON.stringify(easyPackage ?? null)}::${JSON.stringify(otoOverrides)}::${advancedRevision}`;
    }, [files, fileCounter, easyRecipe, easyPackage, otoOverrides, advancedRevision]);
    dataSignatureRef.current = dataSignature;

    const autosaveSignature = useMemo(
        () => `${activeTab}::${activeFileId ?? ''}::${JSON.stringify(uiConfig)}::${appMode}::${dataSignature}`,
        [activeTab, activeFileId, uiConfig, appMode, dataSignature],
    );
    autosaveSignatureRef.current = autosaveSignature;

    useEffect(() => {
        let mounted = true;
        const sigAtBoot = autosaveSignatureRef.current;
        const dataSigAtBoot = dataSignatureRef.current;
        const loadRecovery = async () => {
            let foundPending = false;
            try {
                const raw = await readAutosavePayload();
                if (!raw || !mounted) return;
                const ts = await getAutosaveTimestamp(raw);
                if (mounted) {
                    foundPending = true;
                    setPendingRecoveryTs(ts);
                }
            } catch (err) {
                console.warn('Failed to read autosave', err);
            } finally {
                if (mounted) {
                    // Use the boot-time signature so any edit made while IDB was still opening is not treated as saved.
                    if (!foundPending) {
                        lastAutosaveSignatureRef.current = sigAtBoot;
                        lastSavedDataSignatureRef.current = dataSigAtBoot;
                    }
                    setRecoveryChecked(true);
                }
            }
        };
        void loadRecovery();
        return () => { mounted = false; };
    }, [getAutosaveTimestamp]);

    const saveAutosaveNow = useCallback(async () => {
        if (autosaveInFlightRef.current) {
            autosaveQueuedRef.current = true;
            return;
        }
        const epochAtStart = autosaveEpochRef.current;
        const sigAtStart = autosaveSignatureRef.current;
        const dataSigAtStart = dataSignatureRef.current;
        const isStale = () => autosaveEpochRef.current !== epochAtStart;
        autosaveInFlightRef.current = true;
        autosaveQueuedRef.current = false;
        setAutosaveState('saving');
        try {
            const manifest = buildPackedProjectManifest();
            const audioInputs = files.map(f => ({
                id: f.id,
                key: `${f.id}::v${getBufferVersion(f.buffer)}`,
                getBytes: () => encodeProjectWav(f.buffer),
            }));
            // Fast path: incremental IndexedDB write (zero re-encoding of unchanged audio files).
            const result = await writeIncrementalAutosave(manifest, audioInputs, { isStale });
            if (result.status === 'aborted' || isStale()) return;
            if (result.status === 'failed') {
                // Skip expensive uncompressed ZIP fallback when the entry itself is too large or storage quota is exhausted.
                if (result.reason === 'entry_too_large' || result.reason === 'quota') {
                    throw new ProjectStorageError(
                        result.reason === 'entry_too_large' ? 'ENTRY_TOO_LARGE' : 'PROJECT_TOO_LARGE',
                        `Incremental autosave failed: ${result.reason}`,
                    );
                }
                const packed = await buildPackedProjectBlob({ store: true });
                if (isStale()) return;
                const wroteFallback = await writeAutosavePayload(packed, { isStale });
                if (!wroteFallback || isStale()) return;
            }
            if (!isStale()) {
                lastAutosaveSignatureRef.current = sigAtStart;
                lastSavedDataSignatureRef.current = dataSigAtStart;
                setLastAutosavedAt(Date.now());
                setAutosaveState('saved');
            }
        } catch (err) {
            console.warn('Autosave failed', err);
            if (!isStale()) {
                setAutosaveState('pending');
            }
        } finally {
            autosaveInFlightRef.current = false;
            if (autosaveQueuedRef.current && !isStale() && lastAutosaveSignatureRef.current !== autosaveSignatureRef.current) {
                autosaveQueuedRef.current = false;
                void saveAutosaveNow();
            }
        }
    }, [buildPackedProjectManifest, buildPackedProjectBlob, files]);

    const autosaveBlocked = !recoveryChecked || pendingRecoveryTs !== null;
    useEffect(() => {
        if (projectImportSeq !== lastProjectImportSeqRef.current) {
            lastProjectImportSeqRef.current = projectImportSeq;
            lastAutosaveSignatureRef.current = autosaveSignature;
            lastSavedDataSignatureRef.current = dataSignature;
            setAutosaveState('idle');
            return;
        }
        if (autosaveBlocked) return;
        if (lastAutosaveSignatureRef.current === autosaveSignature) return;
        setAutosaveState('pending');
        if (autosaveTimerRef.current) {
            window.clearTimeout(autosaveTimerRef.current);
        }
        autosaveTimerRef.current = window.setTimeout(() => {
            void saveAutosaveNow();
        }, AUTOSAVE_INTERVAL_MS);
        return () => {
            if (autosaveTimerRef.current) {
                window.clearTimeout(autosaveTimerRef.current);
                autosaveTimerRef.current = null;
            }
        };
    }, [autosaveSignature, dataSignature, projectImportSeq, saveAutosaveNow, autosaveBlocked]);

    useEffect(() => {
        const flushAutosave = () => {
            if (autosaveBlocked) return;
            if (autosaveTimerRef.current) {
                window.clearTimeout(autosaveTimerRef.current);
                autosaveTimerRef.current = null;
            }
            if (lastAutosaveSignatureRef.current !== autosaveSignatureRef.current) {
                void saveAutosaveNow();
            }
        };
        const onBeforeUnload = (e: BeforeUnloadEvent) => {
            flushAutosave();
            if (
                !autosaveBlocked &&
                (autosaveInFlightRef.current || lastSavedDataSignatureRef.current !== dataSignatureRef.current)
            ) {
                e.preventDefault();
                e.returnValue = '';
            }
        };
        const onVisibilityChange = () => {
            if (document.visibilityState === 'hidden') flushAutosave();
        };
        window.addEventListener('beforeunload', onBeforeUnload);
        window.addEventListener('pagehide', flushAutosave);
        document.addEventListener('visibilitychange', onVisibilityChange);
        return () => {
            window.removeEventListener('beforeunload', onBeforeUnload);
            window.removeEventListener('pagehide', flushAutosave);
            document.removeEventListener('visibilitychange', onVisibilityChange);
        };
    }, [saveAutosaveNow, autosaveBlocked]);

    const handleRecoverAutosave = useCallback(async () => {
        if (isRecovering) return;
        const epochAtStart = autosaveEpochRef.current;
        try {
            setIsRecovering(true);
            const raw = await readAutosavePayload();
            if (autosaveEpochRef.current !== epochAtStart) return;
            if (!raw) {
                lastAutosaveSignatureRef.current = autosaveSignatureRef.current;
                lastSavedDataSignatureRef.current = dataSignatureRef.current;
                setPendingRecoveryTs(null);
                return;
            }
            const missingNames = await applyAutosavePayload(raw);
            if (autosaveEpochRef.current !== epochAtStart + 1 && autosaveEpochRef.current !== epochAtStart) return;
            // Keep the autosave intact until overwritten by the next edit or discarded/saved,
            // so closing within 10s of recovery never loses the recovered session.
            setPendingRecoveryTs(null);
            if (missingNames.length > 0) {
                feedback.toast(text.projectMissingAudio(missingNames.length), 'warning', 6000);
            }
        } catch (err) {
            console.warn('Failed to recover autosave', err);
            feedback.toast(text.projectLoadError, 'error');
        } finally {
            setIsRecovering(false);
        }
    }, [applyAutosavePayload, feedback, text, isRecovering]);

    const handleDiscardAutosave = useCallback(() => {
        if (isRecovering) return;
        autosaveEpochRef.current += 1;
        lastAutosaveSignatureRef.current = autosaveSignatureRef.current;
        lastSavedDataSignatureRef.current = dataSignatureRef.current;
        void clearAutosavePayload();
        setPendingRecoveryTs(null);
    }, [isRecovering]);

    const handleFileUpload = async (filesToUpload: FileList | File[]) => {
        await ensureAudioContext();
        const incoming = Array.from(filesToUpload);
        if (incoming.length === 0) return;
        if (incoming.length > MAX_UPLOAD_FILES) {
            feedback.toast(text.uploadTooMany(MAX_UPLOAD_FILES), 'warning');
            return;
        }

        const totalBytes = incoming.reduce((sum, f) => sum + (f?.size ?? 0), 0);
        if (totalBytes > MAX_TOTAL_UPLOAD_BYTES) {
            feedback.toast(text.uploadTooLarge, 'warning');
            return;
        }

        const decoded: AudioFile[] = [];
        let skippedCount = 0;
        for (const file of incoming) {
            if (file.size === 0) {
                skippedCount++;
                continue;
            }
            if (file.size > MAX_FILE_BYTES) {
                console.warn('Skipping oversized file', file.name);
                skippedCount++;
                continue;
            }
            try {
                const arrayBuffer = await file.arrayBuffer();
                const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);
                decoded.push({
                    id: Math.random().toString(36).substr(2, 9),
                    name: file.name,
                    buffer: audioBuffer,
                });
            } catch (err) {
                console.error('Decoding failed', err);
                skippedCount++;
            }
        }

        if (skippedCount > 0) {
            feedback.toast(text.uploadSkipped(skippedCount), 'warning', 5000);
        }
        if (decoded.length === 0) return;

        commitHistory(files, activeFileId);
        const nextFiles = [...files, ...decoded];
        setFiles(nextFiles);
        if (!activeFileId && nextFiles.length > 0) {
            setActiveFileId(nextFiles[0].id);
        }
    };

    const handleProjectExport = async () => {
        if (isProjectBusy) return;
        setIsProjectBusy(true);
        try {
            const blob = await buildPackedProjectBlob();
            triggerBlobDownload(blob, `otonashi_project_${Date.now()}.otz`);
            feedback.toast(text.projectSavedToast, 'success');
        } catch (err) {
            console.error('Project export failed', err);
            if (err instanceof ProjectStorageError && (err.code === 'PROJECT_TOO_LARGE' || err.code === 'TOO_MANY_ENTRIES' || err.code === 'ENTRY_TOO_LARGE' || err.code === 'TOTAL_UNCOMPRESSED_TOO_LARGE')) {
                feedback.toast(text.projectTooLarge, 'error');
            } else {
                feedback.toast(text.projectSaveError, 'error');
            }
        } finally {
            setIsProjectBusy(false);
        }
    };
    exportProjectRef.current = handleProjectExport;

    const handleProjectImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (isProjectBusy) {
            e.target.value = '';
            return;
        }
        if (file.size === 0) {
            feedback.toast(text.projectInvalidFormat, 'error');
            e.target.value = '';
            return;
        }
        if (file.size > MAX_PROJECT_BYTES) {
            feedback.toast(text.projectTooLarge, 'error');
            e.target.value = '';
            return;
        }

        setIsProjectBusy(true);
        try {
            const arrayBuffer = await file.arrayBuffer();
            if (isZipBuffer(arrayBuffer) || file.name.toLowerCase().endsWith('.otz')) {
                const { manifest, zip } = await readPackedManifestOnly(arrayBuffer);
                const missingNames = await applyPackedProjectData(manifest, zip);
                if (missingNames.length > 0) {
                    feedback.toast(text.projectMissingAudio(missingNames.length), 'warning', 6000);
                } else {
                    feedback.toast(text.projectLoadedToast, 'success');
                }
            } else {
                const decodedText = new TextDecoder('utf-8').decode(arrayBuffer);
                const data = JSON.parse(decodedText) as unknown;
                await applyLegacyProjectData(data);
                feedback.toast(text.projectLoadedToast, 'success');
            }
        } catch (err) {
            console.error('Project import failed', err);
            if (err instanceof ProjectStorageError) {
                if (err.code === 'PROJECT_TOO_LARGE' || err.code === 'TOO_MANY_ENTRIES' || err.code === 'ENTRY_TOO_LARGE' || err.code === 'TOTAL_UNCOMPRESSED_TOO_LARGE') {
                    feedback.toast(text.projectTooLarge, 'error');
                } else if (err.code === 'INVALID_MANIFEST' || err.code === 'INVALID_LEGACY_PROJECT' || err.code === 'INVALID_AUDIO_PAYLOAD') {
                    feedback.toast(text.projectInvalidFormat, 'error');
                } else {
                    feedback.toast(text.projectLoadError, 'error');
                }
            } else if (err instanceof SyntaxError) {
                feedback.toast(text.projectInvalidFormat, 'error');
            } else {
                feedback.toast(text.projectLoadError, 'error');
            }
        } finally {
            setIsProjectBusy(false);
            e.target.value = '';
        }
    };

    const addToRack = async (buffer: AudioBuffer, name: string, options?: { skipPrompt?: boolean }): Promise<string | null> => {
        const suggested = `${name}_${fileCounter.toString().padStart(3, '0')}`;
        let finalName = suggested;
        if (!options?.skipPrompt) {
            const input = await feedback.prompt({
                title: text.saveToRackTitle,
                message: text.saveToRackPrompt,
                defaultValue: suggested,
            });
            if (input === null) return null;
            finalName = input.trim() || suggested;
        }
        const newFile = {
            id: Math.random().toString(36).substr(2, 9),
            name: finalName,
            buffer,
        };
        commitHistory(files, activeFileId);
        setFiles(prev => [...prev, newFile]);
        setActiveFileId(newFile.id);
        setFileCounter(prev => prev + 1);
        if (!options?.skipPrompt) {
            feedback.toast(text.savedToRackToast(finalName), 'success', 2800);
        }
        return newFile.id;
    };

    /** Adds a file without asking for a name (easy-mode hand-offs); returns its id. */
    const addToRackNamed = (buffer: AudioBuffer, name: string) => {
        commitHistory(files, activeFileId);
        const newFile = { id: Math.random().toString(36).substr(2, 9), name, buffer };
        setFiles(prev => [...prev, newFile]);
        setActiveFileId(newFile.id);
        setFileCounter(prev => prev + 1);
        return newFile.id;
    };

    /** Bakes the selected rack file into the easy-mode cell the studio was opened for. */
    const bakeSelectedFile = () => {
        const request = bakeRequest;
        const file = files.find(f => f.id === activeFileId) ?? files.find(f => f.id === request?.fileId);
        if (!request || !file) return;
        const mono = new Float32Array(file.buffer.length);
        for (let c = 0; c < file.buffer.numberOfChannels; c++) {
            const d = file.buffer.getChannelData(c);
            for (let i = 0; i < mono.length; i++) mono[i] += d[i] / file.buffer.numberOfChannels;
        }
        const edited = resamplePcm(mono, file.buffer.sampleRate, UTAU_SAMPLE_RATE);
        for (let i = 0; i < edited.length; i++) edited[i] /= request.gain;
        const phonemes = alignBakedPhonemes(request.original, edited, request.phonemes, UTAU_SAMPLE_RATE);
        setEasyRecipe(prev => ({
            ...prev,
            settings: {
                ...prev.settings,
                overrides: { ...prev.settings.overrides, [request.alias]: { ...prev.settings.overrides[request.alias], baked: { fileId: file.id, gain: request.gain, phonemes } } },
            },
        }));
        setBakeRequest(null);
        setAppMode('easy');
    };

    const sendSimToStudio = async (buffer: AudioBuffer, name: string) => {
        const id = await addToRack(buffer, name);
        if (!id) return;
        setActiveFileId(id);
        setActiveTab('editor');
    };

    const sendSimToVocoder = async (buffer: AudioBuffer, name: string) => {
        const id = await addToRack(buffer, name);
        if (!id) return;
        setActiveTab('vocoder');
    };

    const updateFile = (newBuffer: AudioBuffer) => {
        commitHistory(files, activeFileId);
        setFiles(prev => prev.map(file => (file.id === activeFileId ? { ...file, buffer: newBuffer } : file)));
    };

    const removeFile = (id: string) => {
        commitHistory(files, activeFileId);
        setFiles(prev => prev.filter(file => file.id !== id));
        if (activeFileId === id) {
            setActiveFileId(null);
        }
    };

    const removeFiles = (ids: string[]) => {
        if (ids.length === 0) return;
        const drop = new Set(ids);
        commitHistory(files, activeFileId);
        setFiles(prev => prev.filter(file => !drop.has(file.id)));
        if (activeFileId && drop.has(activeFileId)) {
            setActiveFileId(null);
        }
    };

    const referencedFileIds = useMemo(() => {
        const refs = new Set<string>();
        if (activeFileId) refs.add(activeFileId);
        if (bakeRequest?.fileId) refs.add(bakeRequest.fileId);
        if (easyRecipe.vowelSourceId) refs.add(easyRecipe.vowelSourceId);
        if (easyRecipe.consonantSourceId) refs.add(easyRecipe.consonantSourceId);
        for (const id of Object.values(easyRecipe.vowelSources ?? {})) {
            if (typeof id === 'string' && id) refs.add(id);
        }
        for (const id of Object.values(easyRecipe.consonantSources ?? {})) {
            if (typeof id === 'string' && id) refs.add(id);
        }
        for (const ov of Object.values(easyRecipe.settings.overrides ?? {}) as Array<{ baked?: { fileId?: string } } | undefined>) {
            if (ov?.baked?.fileId) refs.add(ov.baked.fileId);
        }
        return refs;
    }, [activeFileId, bakeRequest, easyRecipe]);

    const renameFile = (id: string, newName: string) => {
        commitHistory(files, activeFileId);
        setFiles(prev => prev.map(file => (file.id === id ? { ...file, name: newName } : file)));
    };

    return (
        <div className="h-screen w-full dynamic-bg text-[#1f1e1d] flex flex-col font-sans overflow-hidden select-none" style={{ height: '100dvh' }}>
            {isMobile ? (
            <header className="relative z-40 shrink-0 border-b border-slate-300 bg-white shadow-sm" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
                <div className="flex h-14 items-center gap-2 px-2">
                    <div className="dynamic-primary shrink-0 rounded-lg p-1.5 text-white shadow">
                        <Activity size={18} />
                    </div>
                    <div className="flex shrink-0 rounded-xl border border-slate-200 bg-slate-100 p-1" role="tablist">
                        {(['easy', 'advanced', 'oto'] as const).map(mode => (
                            <button
                                key={mode}
                                data-testid={`app-mode-${mode}`}
                                role="tab"
                                aria-selected={appMode === mode}
                                onClick={() => { ensureAudioContext(); setAppMode(mode); }}
                                className={`whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-black transition-all ${appMode === mode ? 'bg-white dynamic-primary-text shadow-sm border border-slate-200' : 'text-slate-500'}`}
                            >
                                {mode === 'easy'
                                    ? (language === 'ko' ? '간편' : language === 'ja' ? '簡単' : 'Easy')
                                    : mode === 'advanced'
                                        ? (language === 'ko' ? '고급' : language === 'ja' ? '詳細' : 'Advanced')
                                        : (language === 'ko' ? '원음설정' : language === 'ja' ? '原音設定' : 'Otoing')}
                            </button>
                        ))}
                    </div>
                    <div className="flex-1" />
                    <button
                        data-testid="mobile-rack-open"
                        onClick={() => setIsRackDrawerOpen(true)}
                        aria-label={language === 'ko' ? '파일 보관함' : language === 'ja' ? 'ファイルラック' : 'File rack'}
                        className="relative rounded-lg p-2 text-slate-500 active:bg-slate-100"
                    >
                        <FolderOpen size={20} />
                        {files.length > 0 && (
                            <span className="dynamic-primary absolute -right-0.5 -top-0.5 min-w-[1.1rem] rounded-full px-1 text-center text-[10px] font-black leading-[1.1rem] text-white">{files.length}</span>
                        )}
                    </button>
                    <button data-testid="global-undo" onClick={handleGlobalUndo} disabled={appMode === 'easy' ? easyHistorySize.undo === 0 : appMode === 'oto' ? true : activeTabHistory.undo.length === 0} aria-label={text.undo} className="rounded-lg p-2 text-slate-500 active:bg-slate-100 disabled:opacity-30">
                        <Undo2 size={20} />
                    </button>
                    <button data-testid="global-redo" onClick={handleGlobalRedo} disabled={appMode === 'easy' ? easyHistorySize.redo === 0 : appMode === 'oto' ? true : activeTabHistory.redo.length === 0} aria-label={text.redo} className="rounded-lg p-2 text-slate-500 active:bg-slate-100 disabled:opacity-30">
                        <Redo2 size={20} />
                    </button>
                    <button
                        data-testid="mobile-menu-toggle"
                        onClick={() => setIsMobileMenuOpen(v => !v)}
                        aria-expanded={isMobileMenuOpen}
                        aria-label={language === 'ko' ? '메뉴' : language === 'ja' ? 'メニュー' : 'Menu'}
                        className={`rounded-lg p-2 transition-colors ${isMobileMenuOpen ? 'bg-slate-100 text-slate-800' : 'text-slate-500'}`}
                    >
                        {isMobileMenuOpen ? <X size={20} /> : <MoreVertical size={20} />}
                    </button>
                </div>
                {isMobileMenuOpen && (
                    <>
                        <div className="fixed inset-0 z-0 bg-slate-900/20" onClick={() => setIsMobileMenuOpen(false)} />
                        <div data-testid="mobile-menu" className="absolute left-2 right-2 top-full z-10 mt-1 space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl">
                            <div className="flex items-center gap-3">
                                <Volume2 size={18} className="shrink-0 text-slate-400" />
                                <span className="shrink-0 text-xs font-black text-slate-500">{text.monitor}</span>
                                <input
                                    type="range"
                                    min={0}
                                    max={100}
                                    step={1}
                                    value={monitorVolume}
                                    onChange={e => setMonitorVolume(Number(e.target.value))}
                                    className="h-2 min-w-0 flex-1 accent-sky-500"
                                />
                                <span className="w-10 shrink-0 text-right text-xs font-black text-slate-500">{monitorVolume}%</span>
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                                <button disabled={isProjectBusy} onClick={() => { setIsMobileMenuOpen(false); void handleProjectExport(); }} className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-xs font-black text-slate-600 active:bg-slate-100 disabled:opacity-40">
                                    <Download size={16} /> {text.exportProject}
                                </button>
                                <button disabled={isProjectBusy} onClick={() => { setIsMobileMenuOpen(false); fileInputRef.current?.click(); }} className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-xs font-black text-slate-600 active:bg-slate-100 disabled:opacity-40">
                                    <Upload size={16} /> {text.importProject}
                                </button>
                                <button onClick={cycleLanguage} className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-xs font-black text-slate-600 active:bg-slate-100">
                                    <Globe size={16} /> {LANGUAGE_LABELS[language]}
                                </button>
                                <button onClick={() => { setIsMobileMenuOpen(false); setShowHelp(true); }} className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-xs font-black text-slate-600 active:bg-slate-100">
                                    <HelpCircle size={16} /> {language === 'ko' ? '도움말' : language === 'ja' ? 'ヘルプ' : 'Help'}
                                </button>
                            </div>
                        </div>
                    </>
                )}
                <input ref={fileInputRef} type="file" accept=".otz,.json,application/zip,application/octet-stream,application/json" className="hidden" onChange={handleProjectImport} />
            </header>
            ) : (
            <header style={{ height: 'var(--header-h)' }} className="border-b border-slate-300 bg-white flex items-center justify-between gap-3 px-3 sm:px-6 shrink-0 z-20 shadow-sm overflow-x-auto">
                <div className="flex shrink-0 items-center gap-3">
                    <div className="dynamic-primary p-1.5 rounded-lg text-white shadow-lg">
                        <Activity size={20} />
                    </div>
                    <div className="flex flex-col">
                        <h1 className="font-black text-xl tracking-tighter leading-none dynamic-primary-text">OTONASHI</h1>
                        <span className="hidden sm:inline text-[10px] text-slate-400 font-black uppercase tracking-tight">{text.subtitle}</span>
                    </div>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                <div className="flex bg-slate-100 p-1 rounded-xl border border-slate-200" role="tablist">
                    {(['easy', 'advanced', 'oto'] as const).map(mode => (
                        <button
                            key={mode}
                            data-testid={`app-mode-${mode}`}
                            role="tab"
                            aria-selected={appMode === mode}
                            onClick={() => { ensureAudioContext(); setAppMode(mode); }}
                            className={`whitespace-nowrap px-4 py-1.5 rounded-lg text-xs font-black transition-all ${appMode === mode ? 'bg-white dynamic-primary-text shadow-sm border border-slate-200' : 'text-slate-500 hover:text-slate-800'}`}
                        >
                            {mode === 'easy'
                                ? (language === 'ko' ? '간편' : language === 'ja' ? '簡単' : 'Easy')
                                : mode === 'advanced'
                                    ? (language === 'ko' ? '고급' : language === 'ja' ? '詳細' : 'Advanced')
                                    : (language === 'ko' ? '원음설정' : language === 'ja' ? '原音設定' : 'Otoing')}
                        </button>
                    ))}
                </div>
                {appMode === 'advanced' && (
                <nav className="flex bg-slate-100 p-1 rounded-xl border border-slate-200">
                    {tabConfig.map(({ id, label }) => (
                        <button
                            key={id}
                            onClick={() => {
                                ensureAudioContext();
                                setActiveTab(id);
                            }}
                            className={`px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${activeTab === id ? 'bg-white dynamic-primary-text shadow-sm border border-slate-200' : 'text-slate-500 hover:text-slate-800'}`}
                        >
                            {label}
                        </button>
                    ))}
                </nav>
                )}
                </div>
                <div className="flex items-center gap-3">
                    <button
                        onClick={cycleLanguage}
                        className="flex items-center gap-1.5 bg-slate-100 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-black text-slate-500 hover:bg-white hover:text-indigo-600 transition-all"
                        title={language}
                    >
                        <Globe size={14} /> {LANGUAGE_LABELS[language]}
                    </button>
                    <div className="flex items-center gap-2 px-2.5 py-1 rounded-xl border bg-slate-100 border-slate-200">
                        <Volume2 size={13} className="text-slate-400 shrink-0" />
                        <input
                            type="range"
                            min={0}
                            max={100}
                            step={1}
                            value={monitorVolume}
                            onChange={e => setMonitorVolume(Number(e.target.value))}
                            className="w-20 h-1.5 rounded-full appearance-none accent-sky-500"
                        />
                        <span className="text-[10px] font-black text-slate-500 w-8 text-right">{monitorVolume}%</span>
                        <span className="text-[9px] text-slate-400 font-bold">{text.monitor}</span>
                    </div>
                    <div className="flex items-center gap-1 bg-slate-100 rounded-lg p-0.5 border border-slate-200">
                        <button data-testid="global-undo" onClick={handleGlobalUndo} disabled={appMode === 'easy' ? easyHistorySize.undo === 0 : appMode === 'oto' ? true : activeTabHistory.undo.length === 0} title={text.undo} className="p-1.5 text-slate-500 hover:bg-white hover:text-indigo-600 rounded-md transition-all disabled:opacity-30">
                            <Undo2 size={16} />
                        </button>
                        <button data-testid="global-redo" onClick={handleGlobalRedo} disabled={appMode === 'easy' ? easyHistorySize.redo === 0 : appMode === 'oto' ? true : activeTabHistory.redo.length === 0} title={text.redo} className="p-1.5 text-slate-500 hover:bg-white hover:text-indigo-600 rounded-md transition-all disabled:opacity-30">
                            <Redo2 size={16} />
                        </button>
                    </div>
                    <div className="flex items-center gap-1 bg-slate-100 rounded-lg p-0.5 border border-slate-200">
                        <button disabled={isProjectBusy} onClick={handleProjectExport} title={text.exportProject} className="p-1.5 text-slate-500 hover:bg-white hover:dynamic-primary-text rounded-md transition-all disabled:opacity-40">
                            {isProjectBusy ? <Loader2 size={16} className="animate-spin text-indigo-500" /> : <Download size={16} />}
                        </button>
                        <button disabled={isProjectBusy} onClick={() => fileInputRef.current?.click()} title={text.importProject} className="p-1.5 text-slate-500 hover:bg-white hover:dynamic-primary-text rounded-md transition-all disabled:opacity-40">
                            <Upload size={16} />
                        </button>
                        <input ref={fileInputRef} type="file" accept=".otz,.json,application/zip,application/octet-stream,application/json" className="hidden" onChange={handleProjectImport} />
                    </div>
                    {autosaveState !== 'idle' && (
                        <span
                            data-testid="autosave-status"
                            className={`hidden xl:inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold whitespace-nowrap ${
                                autosaveState === 'saving'
                                    ? 'border-indigo-200 bg-indigo-50 text-indigo-600'
                                    : autosaveState === 'saved'
                                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                        : 'border-slate-200 bg-slate-100 text-slate-500'
                            }`}
                        >
                            {autosaveState === 'saving' ? (
                                <><Loader2 size={11} className="animate-spin" /> {text.autosaveSaving}</>
                            ) : autosaveState === 'saved' && lastAutosavedAt ? (
                                <><Check size={11} /> {text.autosaveSaved(new Date(lastAutosavedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</>
                            ) : (
                                text.autosavePending
                            )}
                        </span>
                    )}
                    <button onClick={() => setShowHelp(true)} title={text.help} aria-label={text.help} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition-colors">
                        <HelpCircle size={20} />
                    </button>
                </div>
            </header>
            )}
            <main className="flex-1 flex overflow-hidden relative">
                {isMobile ? (
                    isRackDrawerOpen && (
                        <div className="fixed inset-0 z-[55] flex" data-testid="mobile-rack-drawer">
                            <div className="flex h-full w-[85vw] max-w-[340px] flex-col bg-white shadow-2xl" style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}>
                                <FileRack
                                    files={files}
                                    activeFileId={activeFileId}
                                    setActiveFileId={id => { setActiveFileId(id); setIsRackDrawerOpen(false); }}
                                    handleFileUpload={e => e.target.files && handleFileUpload(e.target.files)}
                                    handleFilesDrop={handleFileUpload}
                                    removeFile={removeFile}
                                    removeFiles={removeFiles}
                                    referencedFileIds={referencedFileIds}
                                    renameFile={renameFile}
                                    isOpen
                                    toggleOpen={() => setIsRackDrawerOpen(false)}
                                    width={0}
                                    audioContext={audioContext}
                                    monitorGainValue={monitorGainValue}
                                    variant="drawer"
                                />
                            </div>
                            <div className="flex-1 bg-slate-900/40" onClick={() => setIsRackDrawerOpen(false)} />
                        </div>
                    )
                ) : (
                <FileRack
                    files={files}
                    activeFileId={activeFileId}
                    setActiveFileId={setActiveFileId}
                    handleFileUpload={e => e.target.files && handleFileUpload(e.target.files)}
                    handleFilesDrop={handleFileUpload}
                    removeFile={removeFile}
                    removeFiles={removeFiles}
                    referencedFileIds={referencedFileIds}
                    renameFile={renameFile}
                    isOpen={isRackOpen}
                    toggleOpen={() => setIsRackOpen(!isRackOpen)}
                    width={isRackOpen ? uiConfig.sidebarWidth : 48}
                    audioContext={audioContext}
                    monitorGainValue={monitorGainValue}
                />
                )}

                {!isMobile && isRackOpen && (
                    <div
                        onMouseDown={() => setIsResizing(true)}
                        className={`absolute top-0 bottom-0 z-50 w-1.5 cursor-col-resize hover:bg-blue-400/30 transition-colors ${isResizing ? 'bg-blue-500/50' : ''}`}
                        style={{ left: `${uiConfig.sidebarWidth}px` }}
                    />
                )}

                <div className="flex-1 flex flex-col min-w-0 overflow-hidden relative">
                    <div className="absolute inset-0 flex flex-col" style={{ display: appMode === 'easy' ? 'flex' : 'none' }}>
                        {(tractCellRequest || consonantEditRequest) && (
                            // An edit opened from easy mode is still open in an advanced tab: say so, with a way back or out.
                            <div data-testid="easy-open-edit-bar" className="relative z-10 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-orange-200 bg-orange-50 px-4 py-2">
                                <span className="text-xs font-black text-orange-800">
                                    {(() => {
                                        const name = tractCellRequest ? (tractCellRequest.label ?? tractCellRequest.alias) : (consonantEditRequest!.label ?? consonantEditRequest!.alias);
                                        const where = tractCellRequest
                                            ? (language === 'ko' ? '성도 탭' : language === 'ja' ? '声道タブ' : 'the tract tab')
                                            : (language === 'ko' ? '자음 생성기' : language === 'ja' ? '子音ジェネレーター' : 'the consonant generator');
                                        return language === 'ko' ? `${where}에서 「${name}」 편집이 열려 있습니다.` : language === 'ja' ? `${where}で「${name}」の編集が開いています。` : `An edit of 「${name}」 is open in ${where}.`;
                                    })()}
                                </span>
                                <span className="flex gap-2">
                                    <button
                                        data-testid="easy-open-edit-cancel"
                                        onClick={() => { setTractCellRequest(null); setConsonantEditRequest(null); }}
                                        className="rounded-lg border border-orange-200 bg-white px-3 py-1 text-xs font-black text-orange-700"
                                    >
                                        {language === 'ko' ? '편집 취소' : language === 'ja' ? '編集をキャンセル' : 'Cancel the edit'}
                                    </button>
                                    <button
                                        data-testid="easy-open-edit-go"
                                        onClick={() => { setActiveTab(tractCellRequest ? 'sim' : 'generator'); setAppMode('advanced'); }}
                                        className="rounded-lg bg-orange-600 px-3 py-1 text-xs font-black text-white"
                                    >
                                        {language === 'ko' ? '편집으로 돌아가기' : language === 'ja' ? '編集に戻る' : 'Back to the edit'}
                                    </button>
                                </span>
                            </div>
                        )}
                        <ErrorBoundary scopeLabel="Easy Mode" resetKey={appMode}>
                        <EasyModeScreen
                            audioContext={audioContext}
                            files={files}
                            recipe={easyRecipe}
                            onRecipeChange={setEasyRecipe}
                            onUploadFiles={uploaded => handleFileUpload(uploaded)}
                            onRegisterAudioBuffers={(items, replacedFileIds) => {
                                const created: AudioFile[] = items.map(item => {
                                    const buffer = audioContext.createBuffer(1, Math.max(1, item.samples.length), item.sampleRate);
                                    buffer.copyToChannel(item.samples, 0);
                                    return { id: Math.random().toString(36).substr(2, 9), name: item.name, buffer };
                                });

                                // Safely prune orphaned WAVs from a previous UTAU import while preserving any
                                // manually uploaded user files or files still referenced by advanced tabs.
                                const pruneIds = new Set<string>();
                                if (replacedFileIds && replacedFileIds.length > 0) {
                                    const advSnapshot = collectAdvancedTabsState();
                                    const advJson = advSnapshot ? JSON.stringify(advSnapshot) : '';
                                    const fileById = new Map<string, AudioFile>(files.map(f => [f.id, f]));
                                    for (const oldId of replacedFileIds) {
                                        const oldFile = fileById.get(oldId);
                                        if (!oldFile) continue;
                                        const isImportedName = /_(?:v|c|cv)_.+\.wav$/i.test(oldFile.name);
                                        const wasAutoImported = importedVoicebankIdsRef.current.has(oldId) || isImportedName;
                                        if (!wasAutoImported) continue;
                                        if (advJson && advJson.includes(oldId)) continue;
                                        if (bakeRequest?.fileId === oldId) continue;
                                        pruneIds.add(oldId);
                                        importedVoicebankIdsRef.current.delete(oldId);
                                    }
                                }
                                for (const f of created) importedVoicebankIdsRef.current.add(f.id);

                                setFiles(prev => {
                                    const kept = pruneIds.size > 0 ? prev.filter(f => !pruneIds.has(f.id)) : prev;
                                    return [...kept, ...created];
                                });
                                if (activeFileId && pruneIds.has(activeFileId)) {
                                    setActiveFileId(created[0]?.id ?? null);
                                }
                                setFileCounter(prev => prev + created.length);
                                return created.map(f => f.id);
                            }}
                            onOpenInStudio={cell => {
                                const buffer = audioContext.createBuffer(1, cell.samples.length, UTAU_SAMPLE_RATE);
                                buffer.copyToChannel(cell.samples, 0);
                                const fileId = addToRackNamed(buffer, `easy_${cell.alias}`);
                                setBakeRequest({ alias: cell.alias, fileId, gain: cell.gain, original: cell.original, phonemes: cell.phonemes });
                                setActiveTab('editor');
                                setAppMode('advanced');
                            }}
                            onOpenInAdvanced={request => {
                                setConsonantEditRequest({ ...request, token: Date.now() });
                                setActiveTab('generator');
                                setAppMode('advanced');
                            }}
                            onOpenInTract={request => {
                                setTractCellRequest({ ...request, token: Date.now() });
                                setActiveTab('sim');
                                setAppMode('advanced');
                            }}
                            onOpenTimbreEditor={() => {
                                setActiveTab('timbre');
                                setAppMode('advanced');
                            }}
                            otoOverrides={otoOverrides}
                            onOtoOverrideChange={(key, entry) => setOtoOverrides(prev => ({ ...prev, [key]: entry }))}
                            onClearOtoOverrides={() => setOtoOverrides({})}
                            bankIcon={bankIcon}
                            onBankIconChange={setBankIcon}
                            includeSampleWav={includeSampleWav}
                            onIncludeSampleWavChange={setIncludeSampleWav}
                            onOpenOtoEditor={session => {
                                setOtoSession(session);
                                setAppMode('oto');
                            }}
                            otoImportRef={easyOtoImporterRef}
                            isActive={appMode === 'easy'}
                            monitorGainValue={monitorGainValue}
                        />
                        </ErrorBoundary>
                    </div>
                    <div className="absolute inset-0 flex flex-col" style={{ display: appMode === 'advanced' ? 'flex' : 'none' }}>
                    {bakeRequest && (
                        <div data-testid="bake-bar" className="relative z-10 flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-orange-200 bg-orange-50 px-6 py-2.5">
                            <span className="text-xs font-black text-orange-800">
                                {language === 'ko'
                                    ? `간편 모드의 「${bakeRequest.alias}」 칸을 편집하고 있습니다. 보관함에서 선택한 파일이 이 칸에 구워집니다.`
                                    : language === 'ja'
                                        ? `簡単モードの「${bakeRequest.alias}」マスを編集しています。ラックで選択したファイルがこのマスに焼き込まれます。`
                                        : `Editing easy-mode cell 「${bakeRequest.alias}」. The file selected in the rack is baked into it.`}
                            </span>
                            <span className="flex gap-2">
                                <button onClick={() => { setBakeRequest(null); setAppMode('easy'); }} className="rounded-lg border border-orange-200 bg-white px-3 py-1.5 text-xs font-black text-orange-700">
                                    {language === 'ko' ? '취소' : language === 'ja' ? 'キャンセル' : 'Cancel'}
                                </button>
                                <button data-testid="bake-apply" onClick={bakeSelectedFile} className="rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-black text-white">
                                    {language === 'ko' ? '간편 모드로 굽기' : language === 'ja' ? '簡単モードに焼き込む' : 'Bake into easy mode'}
                                </button>
                            </span>
                        </div>
                    )}
                    <div className="relative min-h-0 flex-1">
                    <Suspense fallback={
                        <div className="absolute inset-0 flex items-center justify-center text-xs font-black text-slate-400">
                            {language === 'ko' ? '탭 불러오는 중...' : language === 'ja' ? 'タブを読み込み中...' : 'Loading tab...'}
                        </div>
                    }>
                    {mountedTabs.editor && (
                    <div className="absolute inset-0 flex flex-col transition-opacity" style={{ display: activeTab === 'editor' ? 'flex' : 'none' }}>
                        <ErrorBoundary scopeLabel="Studio" resetKey={activeTab}>
                        <StudioTab
                            audioContext={audioContext}
                            activeFile={activeFile}
                            files={files}
                            onUpdateFile={updateFile}
                            onAddToRack={addToRack}
                            setActiveFileId={setActiveFileId}
                            isActive={appMode === 'advanced' && activeTab === 'editor'}
                            monitorGainValue={monitorGainValue}
                            projectHandleRef={studioHandleRef.current}
                            onProjectStateChange={notifyAdvancedStateChange}
                            canGlobalUndo={tabHistories.editor.undo.length > 0}
                            canGlobalRedo={tabHistories.editor.redo.length > 0}
                            onGlobalUndo={handleGlobalUndo}
                            onGlobalRedo={handleGlobalRedo}
                            onCommitCustomHistory={(undo, redo) => commitCustomHistory(undo, redo, 'editor')}
                        />
                        </ErrorBoundary>
                    </div>
                    )}
                    {mountedTabs.generator && (
                    <div className="absolute inset-0 flex flex-col transition-opacity" style={{ display: activeTab === 'generator' ? 'flex' : 'none' }}>
                        <ErrorBoundary scopeLabel="Consonant Generator" resetKey={activeTab}>
                        <ConsonantGeneratorTab
                            audioContext={audioContext}
                            files={files}
                            onAddToRack={addToRack}
                            isActive={appMode === 'advanced' && activeTab === 'generator'}
                            monitorGainValue={monitorGainValue}
                            projectHandleRef={generatorHandleRef.current}
                            onProjectStateChange={notifyAdvancedStateChange}
                            editRequest={consonantEditRequest}
                            onEditReturn={(spec: ConsonantSpec) => {
                                const request = consonantEditRequest;
                                if (request) {
                                    setEasyRecipe(prev => {
                                        // The returned spec already includes the cell's length/strength edits; the
                                        // bank's own length and level were shown too and come back out here.
                                        const { consonantScale: _s, consonantGainDb: _g, ...rest } = prev.settings.overrides[request.alias] ?? {};
                                        const own = withoutBankConsonant(spec, request.bankLengthFactor, request.bankLevelDb);
                                        return { ...prev, settings: { ...prev.settings, overrides: { ...prev.settings.overrides, [request.alias]: { ...rest, consonant: own } } } };
                                    });
                                }
                                setConsonantEditRequest(null);
                                setAppMode('easy');
                            }}
                            onEditCancel={() => { setConsonantEditRequest(null); setAppMode('easy'); }}
                        />
                        </ErrorBoundary>
                    </div>
                    )}
                    {mountedTabs.consonant && (
                    <div className="absolute inset-0 flex flex-col transition-opacity" style={{ display: activeTab === 'consonant' ? 'flex' : 'none' }}>
                        <ErrorBoundary scopeLabel="Consonant" resetKey={activeTab}>
                        <ConsonantTab audioContext={audioContext} files={files} onAddToRack={addToRack} isActive={appMode === 'advanced' && activeTab === 'consonant'} monitorGainValue={monitorGainValue} projectHandleRef={consonantHandleRef.current} onProjectStateChange={notifyAdvancedStateChange} />
                        </ErrorBoundary>
                    </div>
                    )}
                    {mountedTabs.sim && (
                    <div className="absolute inset-0 flex flex-col transition-opacity" style={{ display: activeTab === 'sim' ? 'flex' : 'none' }}>
                        <ErrorBoundary scopeLabel="Vocal Tract" resetKey={activeTab}>
                        <AdvancedTractTab
                            audioContext={audioContext}
                            files={files}
                            onAddToRack={addToRack}
                            isActive={appMode === 'advanced' && activeTab === 'sim'}
                            monitorGainValue={monitorGainValue}
                            projectHandleRef={simHandleRef.current}
                            onProjectStateChange={notifyAdvancedStateChange}
                            onSendToStudio={sendSimToStudio}
                            onSendToVocoder={sendSimToVocoder}
                            cellEdit={tractCellRequest}
                            onCellEditReturn={(tract, level) => {
                                const request = tractCellRequest;
                                if (request) {
                                    // A return equal to what is used anyway (the bank's shape for a cell, the
                                    // preset for a bank vowel) keeps nothing; a strength left as opened is not pinned.
                                    const unchanged = sameCellTract(tract, request.base);
                                    setEasyRecipe(prev => {
                                        if (request.target === 'vowel') {
                                            const key = request.vowelSet === 'ko' ? 'koreanVowelTracts' : request.vowelSet === 'en' ? 'englishVowelTracts' : 'vowelTracts';
                                            const shapes: Record<string, typeof tract> = { ...prev.settings[key] };
                                            if (unchanged) delete shapes[request.vowel]; else shapes[request.vowel] = tract;
                                            return { ...prev, settings: { ...prev.settings, [key]: Object.keys(shapes).length ? shapes : undefined } };
                                        }
                                        const own = prev.settings.overrides[request.alias] ?? {};
                                        const next = { ...own };
                                        if (unchanged) delete next.tract; else next.tract = tract;
                                        if (level !== request.level) next.level = level;
                                        return { ...prev, settings: { ...prev.settings, overrides: { ...prev.settings.overrides, [request.alias]: next } } };
                                    });
                                }
                                setTractCellRequest(null);
                                setAppMode('easy');
                            }}
                            onCellEditCancel={() => { setTractCellRequest(null); setAppMode('easy'); }}
                        />
                        </ErrorBoundary>
                    </div>
                    )}
                    {mountedTabs.vocoder && (
                    <div className="absolute inset-0 flex flex-col transition-opacity" style={{ display: activeTab === 'vocoder' ? 'flex' : 'none' }}>
                        <ErrorBoundary scopeLabel="Vocoder" resetKey={activeTab}>
                        <VocoderTab audioContext={audioContext} files={files} onAddToRack={addToRack} isActive={appMode === 'advanced' && activeTab === 'vocoder'} monitorGainValue={monitorGainValue} projectHandleRef={vocoderHandleRef.current} onProjectStateChange={notifyAdvancedStateChange} />
                        </ErrorBoundary>
                    </div>
                    )}
                    {mountedTabs.timbre && (
                    <div className="absolute inset-0 flex flex-col transition-opacity" style={{ display: activeTab === 'timbre' ? 'flex' : 'none' }}>
                        <ErrorBoundary scopeLabel="Timbre" resetKey={activeTab}>
                        <TimbrePresetTab
                            audioContext={audioContext}
                            files={files}
                            recipe={easyRecipe}
                            customPresets={easyRecipe.timbreSet?.customPresets ?? loadCustomTimbrePresets()}
                            onCustomPresetsChange={(nextPresets: TimbrePreset[]) => {
                                saveCustomTimbrePresets(nextPresets);
                                const validIds = new Set(['power', 'soft', 'falsetto', ...nextPresets.map(p => p.id)]);
                                setEasyRecipe(prev => {
                                    const cur = prev.timbreSet ?? { ...DEFAULT_TIMBRE_SET };
                                    return {
                                        ...prev,
                                        timbreSet: {
                                            ...cur,
                                            customPresets: nextPresets,
                                            selectedPresetIds: cur.selectedPresetIds.filter(id => validIds.has(id)),
                                            activePresetId: cur.activePresetId && validIds.has(cur.activePresetId) ? cur.activePresetId : null,
                                        },
                                    };
                                });
                            }}
                            onReturnToEasy={() => setAppMode('easy')}
                            isActive={appMode === 'advanced' && activeTab === 'timbre'}
                            monitorGainValue={monitorGainValue}
                        />
                        </ErrorBoundary>
                    </div>
                    )}
                    </Suspense>
                    </div>
                    </div>
                    {otoMounted && (
                    <div className="absolute inset-0 flex flex-col" style={{ display: appMode === 'oto' ? 'flex' : 'none' }}>
                        <ErrorBoundary scopeLabel={language === 'ko' ? '원음설정' : language === 'ja' ? '原音設定' : 'Otoing'} resetKey={appMode}>
                        <Suspense fallback={
                            <div className="flex flex-1 items-center justify-center text-xs font-black text-slate-400">
                                {language === 'ko' ? '원음설정 불러오는 중...' : language === 'ja' ? '原音設定を読み込み中...' : 'Loading Otoing...'}
                            </div>
                        }>
                            <OtoEditorTab
                                audioContext={audioContext}
                                files={files}
                                session={otoSession}
                                otoOverrides={otoOverrides}
                                onOtoOverrideChange={(key, entry) => setOtoOverrides(prev => ({ ...prev, [key]: entry }))}
                                onClearOtoOverrides={() => setOtoOverrides({})}
                                onReturnToEasy={() => setAppMode('easy')}
                                onImportFromEasy={async () => (easyOtoImporterRef.current ? easyOtoImporterRef.current() : null)}
                                isActive={appMode === 'oto'}
                                resetKey={projectImportSeq}
                            />
                        </Suspense>
                        </ErrorBoundary>
                    </div>
                    )}
                </div>
            </main>
            {isMobile && appMode === 'advanced' && (
                <nav data-testid="mobile-tab-bar" className="z-20 flex shrink-0 overflow-x-auto snap-x border-t border-slate-300 bg-white px-1 custom-scrollbar" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
                    {tabConfig.map(({ id, label, Icon }) => (
                        <button
                            key={id}
                            onClick={() => { ensureAudioContext(); setActiveTab(id); }}
                            aria-current={activeTab === id ? 'page' : undefined}
                            className={`flex min-w-[76px] shrink-0 snap-start flex-col items-center gap-0.5 px-2 pb-1.5 pt-2 text-[10px] font-black leading-tight whitespace-nowrap transition-colors ${activeTab === id ? 'dynamic-primary-text' : 'text-slate-400'}`}
                        >
                            <Icon size={20} />
                            <span>{label}</span>
                        </button>
                    ))}
                </nav>
            )}
            {showHelp &&<HelpModal onClose={handleCloseHelp} />}
            {showAudioStatus && (() => {
                const pickExisting = (id: string | null | undefined): string | null =>
                    id && files.some((f) => f.id === id) ? id : null;
                const easyVowelId =
                    pickExisting(easyRecipe.vowelSourceId) ??
                    Object.values(easyRecipe.vowelSources ?? {}).map(pickExisting).find(Boolean) ??
                    null;
                const easyConsonantId =
                    pickExisting(easyRecipe.consonantSourceId) ??
                    Object.values(easyRecipe.consonantSources ?? {}).map(pickExisting).find(Boolean) ??
                    null;
                const preferredId = appMode === 'easy'
                    ? (easyVowelId ?? easyConsonantId ?? pickExisting(activeFileId))
                    : (pickExisting(activeFileId) ?? easyVowelId ?? easyConsonantId);
                const preferredSourceTag =
                    preferredId && preferredId === easyVowelId
                        ? 'easy-vowel'
                        : preferredId && preferredId === easyConsonantId
                            ? 'easy-consonant'
                            : null;
                return (
                    <Suspense fallback={null}>
                        <AudioStatusModal
                            files={files}
                            activeFileId={preferredId}
                            preferredSourceTag={preferredSourceTag}
                            audioContext={audioContext}
                            onClose={() => setShowAudioStatus(false)}
                        />
                    </Suspense>
                );
            })()}
            {pendingRecoveryTs !== null && (
                <div role="dialog" aria-modal="true" className="fixed inset-0 z-[60] bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-2xl p-5 space-y-4">
                        <h3 className="text-base font-black text-slate-800">
                            {language === 'ko' ? '자동 저장된 작업을 발견했습니다' : language === 'ja' ? '自動保存された作業が見つかりました' : 'Autosaved session found'}
                        </h3>
                        <p className="text-xs font-bold text-slate-500 leading-relaxed">
                            {language === 'ko'
                                ? `저장 시각: ${new Date(pendingRecoveryTs).toLocaleString()}`
                                : language === 'ja'
                                    ? `保存時刻: ${new Date(pendingRecoveryTs).toLocaleString()}`
                                    : `Saved at: ${new Date(pendingRecoveryTs).toLocaleString()}`}
                        </p>
                        <div className="flex items-center justify-end gap-2 pt-2">
                            <button
                                onClick={handleDiscardAutosave}
                                disabled={isRecovering}
                                className="px-3 py-2 rounded-lg border border-slate-300 text-slate-600 text-xs font-black hover:bg-slate-50 disabled:opacity-40"
                            >
                                {language === 'ko' ? '폐기' : language === 'ja' ? '破棄' : 'Discard'}
                            </button>
                            <button
                                onClick={handleRecoverAutosave}
                                disabled={isRecovering}
                                className="px-3 py-2 rounded-lg bg-indigo-500 hover:bg-indigo-600 disabled:bg-slate-300 text-white text-xs font-black"
                            >
                                {isRecovering
                                    ? (language === 'ko' ? '복구 중...' : language === 'ja' ? '復元中...' : 'Recovering...')
                                    : (language === 'ko' ? '복구' : language === 'ja' ? '復元' : 'Recover')}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

const App: React.FC = () => (
    <ErrorBoundary fullScreen>
        <LanguageProvider>
            <AppFeedbackProvider>
                <AppContent />
            </AppFeedbackProvider>
        </LanguageProvider>
    </ErrorBoundary>
);

export default App;
