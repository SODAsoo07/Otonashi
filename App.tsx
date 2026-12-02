import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { Activity, AudioLines, Combine, Cpu, Download, FolderOpen, Globe, HelpCircle, Mic2, MoreVertical, Redo2, Undo2, Upload, User, Volume2, Wand2, X } from 'lucide-react';
import JSZip from 'jszip';
import FileRack from './components/FileRack';
import HelpModal from './components/HelpModal';
import StudioTab from './components/StudioTab';
import ConsonantTab from './components/ConsonantTab';
import AdvancedTractTab from './components/AdvancedTractTab';
import ConsonantGeneratorTab from './components/ConsonantGeneratorTab';
import VocoderTab from './components/VocoderTab';
import EasyModeScreen from './components/easy/EasyModeScreen';
import { createDefaultEasyRecipe, sanitizeEasyRecipe, type BakeRequest, type ConsonantEditRequest, type EasyRecipe, type TractCellEditRequest } from './components/easy/recipe';
import { sameCellTract } from './packages/engine-renderer/src/voicebank/tractVowel';
import { alignBakedPhonemes } from './packages/engine-renderer/src/voicebank/bake';
import { resamplePcm, UTAU_SAMPLE_RATE } from './packages/engine-renderer/src/utauPcm';
import type { ConsonantSpec } from './packages/engine-renderer/src/consonant/types';
import { withoutBankConsonant } from './packages/engine-renderer/src/voicebank/build';
import { LanguageProvider, useLanguage } from './contexts/LanguageContext';
import { AudioFile, UIConfig } from './types';
import { AudioUtils } from './utils/audioUtils';
import { LANGUAGE_LABELS } from './utils/translations';
import { useIsMobile } from './utils/useIsMobile';

type TabId = 'editor' | 'generator' | 'consonant' | 'sim' | 'vocoder';
type HistoryState = {
    files: AudioFile[];
    activeFileId: string | null;
};
type TabHistory = {
    undo: HistoryState[];
    redo: HistoryState[];
};
type LegacyProjectFileData = {
    id: string;
    name: string;
    data: string;
};
type LegacySerializedProjectData = {
    version: string;
    timestamp?: number;
    files: LegacyProjectFileData[];
    ui: UIConfig;
    activeFileId?: string | null;
    activeTab?: TabId;
    fileCounter?: number;
    appMode?: AppMode;
    easyRecipe?: EasyRecipe;
};
type PackedProjectFileData = {
    id: string;
    name: string;
    path: string;
};
type PackedSerializedProjectData = {
    version: string;
    format: 'otz';
    timestamp?: number;
    files: PackedProjectFileData[];
    ui: UIConfig;
    activeFileId?: string | null;
    activeTab?: TabId;
    fileCounter?: number;
    appMode?: AppMode;
    easyRecipe?: EasyRecipe;
};

/** Easy mode (M2) is the first screen; the five tool tabs live under "advanced". */
type AppMode = 'easy' | 'advanced';
const APP_MODE_KEY = 'otonashi.appMode';
const readAppMode = (): AppMode => {
    try { return localStorage.getItem(APP_MODE_KEY) === 'advanced' ? 'advanced' : 'easy'; } catch { return 'easy'; }
};

const AUTOSAVE_KEY = 'otonashi_autosave_v1';
const AUTOSAVE_DB = 'otonashi_autosave_db';
const AUTOSAVE_STORE = 'sessions';
const AUTOSAVE_RECORD_ID = 'latest';
const AUTOSAVE_INTERVAL_MS = 10000;
/** WAV bytes per rack buffer: a buffer is never edited in place (an edit makes a new one), so autosaves reuse them. */
const wavBytesCache = new WeakMap<AudioBuffer, ArrayBuffer>();
const AUTOSAVE_OTZ_PREFIX = 'OTZB64:';
const MAX_UPLOAD_FILES = 50;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_TOTAL_UPLOAD_BYTES = 500 * 1024 * 1024;
const MAX_PROJECT_BYTES = 500 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 200;
const MAX_ZIP_ENTRY_BYTES = 150 * 1024 * 1024;
const MAX_ZIP_TOTAL_BYTES = 700 * 1024 * 1024;
type AutosavePayload = string | Blob | ArrayBuffer;

const createEmptyTabHistories = (): Record<TabId, TabHistory> => ({
    editor: { undo: [], redo: [] },
    generator: { undo: [], redo: [] },
    consonant: { undo: [], redo: [] },
    sim: { undo: [], redo: [] },
    vocoder: { undo: [], redo: [] },
});

const normalizeTabId = (value: unknown): TabId => {
    // Tabs merged in M0: 'vowel' is now a view of 'sim'; 'misc' (pitch tuning) and 'frq' moved into the studio side panel.
    if (value === 'vowel') return 'sim';
    if (value === 'misc' || value === 'frq') return 'editor';
    const tabIds: TabId[] = ['editor', 'generator', 'consonant', 'sim', 'vocoder'];
    return tabIds.includes(value as TabId) ? value as TabId : 'editor';
};

const openAutosaveDb = (): Promise<IDBDatabase> => {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(AUTOSAVE_DB, 1);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(AUTOSAVE_STORE)) {
                db.createObjectStore(AUTOSAVE_STORE);
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
};

const arrayBufferToBase64 = (buffer: ArrayBuffer): string => {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        const chunk = bytes.subarray(i, i + chunkSize);
        let piece = '';
        for (let j = 0; j < chunk.length; j++) piece += String.fromCharCode(chunk[j]);
        binary += piece;
    }
    return btoa(binary);
};

const base64ToArrayBuffer = (base64: string): ArrayBuffer => {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
};

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const isHexColor = (value: string) => /^#(?:[0-9a-fA-F]{3}){1,2}$/.test(value);
const isLengthUnit = (value: string, min: number, max: number) => {
    const matched = value.match(/^(\d+(?:\.\d+)?)rem$/);
    if (!matched) return false;
    const parsed = Number(matched[1]);
    return Number.isFinite(parsed) && parsed >= min && parsed <= max;
};

const sanitizeUiConfig = (ui?: UIConfig): UIConfig | undefined => {
    if (!ui) return undefined;
    return {
        primaryColor: isHexColor(ui.primaryColor) ? ui.primaryColor : '#209ad6',
        accentColor: isHexColor(ui.accentColor) ? ui.accentColor : '#ec4899',
        bgColor: isHexColor(ui.bgColor) ? ui.bgColor : '#f8f8f6',
        panelRadius: isLengthUnit(ui.panelRadius, 0.25, 4) ? ui.panelRadius : '1.5rem',
        headerHeight: isLengthUnit(ui.headerHeight, 2.5, 6) ? ui.headerHeight : '3.5rem',
        sidebarWidth: clamp(Math.round(ui.sidebarWidth), 200, 600),
    };
};

const readAutosavePayload = async (): Promise<AutosavePayload | null> => {
    try {
        const db = await openAutosaveDb();
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(AUTOSAVE_STORE, 'readonly');
            const store = tx.objectStore(AUTOSAVE_STORE);
            const req = store.get(AUTOSAVE_RECORD_ID);
            req.onsuccess = () => resolve((req.result as AutosavePayload | undefined) ?? null);
            req.onerror = () => reject(req.error);
        });
    } catch {
        return localStorage.getItem(AUTOSAVE_KEY);
    }
};

const writeAutosavePayload = async (payload: AutosavePayload): Promise<void> => {
    try {
        const db = await openAutosaveDb();
        await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(AUTOSAVE_STORE, 'readwrite');
            tx.objectStore(AUTOSAVE_STORE).put(payload, AUTOSAVE_RECORD_ID);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    } catch {
        if (typeof payload === 'string') {
            localStorage.setItem(AUTOSAVE_KEY, payload);
            return;
        }
        const arr = payload instanceof Blob ? await payload.arrayBuffer() : payload;
        localStorage.setItem(AUTOSAVE_KEY, `${AUTOSAVE_OTZ_PREFIX}${arrayBufferToBase64(arr)}`);
    }
};

const clearAutosavePayload = async (): Promise<void> => {
    try {
        const db = await openAutosaveDb();
        await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(AUTOSAVE_STORE, 'readwrite');
            tx.objectStore(AUTOSAVE_STORE).delete(AUTOSAVE_RECORD_ID);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    } finally {
        localStorage.removeItem(AUTOSAVE_KEY);
    }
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
        },
        undo: '현재 탭 작업 되돌리기',
        redo: '현재 탭 작업 다시 실행',
        exportProject: '프로젝트 저장',
        importProject: '프로젝트 열기',
        projectLoadError: '프로젝트를 불러오는 중 오류가 발생했습니다.',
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
        },
        undo: 'Undo current tab',
        redo: 'Redo current tab',
        exportProject: 'Save project',
        importProject: 'Open project',
        projectLoadError: 'An error occurred while loading the project.',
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
        },
        undo: '現在のタブを元に戻す',
        redo: '現在のタブをやり直す',
        exportProject: 'プロジェクトを保存',
        importProject: 'プロジェクトを開く',
        projectLoadError: 'プロジェクトの読み込み中にエラーが発生しました。',
    },
} as const;

const AppContent: React.FC = () => {
    const { language, cycleLanguage } = useLanguage();
    const text = APP_TEXT[language];
    const [audioContext] = useState(() => new (window.AudioContext || (window as any).webkitAudioContext)());
    const [files, setFiles] = useState<AudioFile[]>([]);
    const [activeFileId, setActiveFileId] = useState<string | null>(null);
    const [activeTab, setActiveTab] = useState<TabId>('editor');
    const [showHelp, setShowHelp] = useState(false);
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
    const autosaveTimerRef = useRef<number | null>(null);
    const autosaveInFlightRef = useRef(false);
    const lastAutosaveSignatureRef = useRef('');

    const monitorGainValue = monitorVolume / 100;
    const activeFile = useMemo(() => files.find(f => f.id === activeFileId), [files, activeFileId]);
    const tabConfig: Array<{ id: TabId; label: string; Icon: typeof AudioLines }> = [
        { id: 'editor', label: text.tabs.editor, Icon: AudioLines },
        { id: 'generator', label: text.tabs.generator, Icon: Wand2 },
        { id: 'consonant', label: text.tabs.consonant, Icon: Combine },
        { id: 'sim', label: text.tabs.sim, Icon: Mic2 },
        { id: 'vocoder', label: text.tabs.vocoder, Icon: Cpu },
    ];
    const activeTabHistory = tabHistories[activeTab];

    const commitHistory = useCallback((currentFiles: AudioFile[], currentActiveFileId: string | null, targetTab: TabId = activeTab) => {
        setTabHistories(prev => {
            const tabHistory = prev[targetTab];
            const nextUndo = [...tabHistory.undo.slice(-29), { files: [...currentFiles], activeFileId: currentActiveFileId }];
            return {
                ...prev,
                [targetTab]: {
                    undo: nextUndo,
                    redo: [],
                },
            };
        });
    }, [activeTab]);

    const handleGlobalUndo = useCallback(() => {
        // In easy mode, undo is easy mode's own (not the rack's: that removed the source file).
        if (appMode === 'easy') { stepEasyHistory('undo'); return; }
        const currentHistory = tabHistories[activeTab];
        if (!currentHistory || currentHistory.undo.length === 0) return;
        const prevState = currentHistory.undo[currentHistory.undo.length - 1];

        setTabHistories(prev => {
            const history = prev[activeTab];
            return {
                ...prev,
                [activeTab]: {
                    undo: history.undo.slice(0, -1),
                    redo: [...history.redo, { files: [...files], activeFileId }],
                },
            };
        });
        setFiles(prevState.files);
        setActiveFileId(prevState.activeFileId);
    }, [tabHistories, activeTab, files, activeFileId, appMode, stepEasyHistory]);

    const handleGlobalRedo = useCallback(() => {
        if (appMode === 'easy') { stepEasyHistory('redo'); return; }
        const currentHistory = tabHistories[activeTab];
        if (!currentHistory || currentHistory.redo.length === 0) return;
        const nextState = currentHistory.redo[currentHistory.redo.length - 1];

        setTabHistories(prev => {
            const history = prev[activeTab];
            return {
                ...prev,
                [activeTab]: {
                    undo: [...history.undo, { files: [...files], activeFileId }],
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

    const applyImportedProject = useCallback((importedFiles: AudioFile[], data: {
        ui?: UIConfig;
        activeFileId?: string | null;
        activeTab?: TabId;
        fileCounter?: number;
        appMode?: AppMode;
        easyRecipe?: unknown;
    }) => {
        const safeUi = sanitizeUiConfig(data.ui);
        if (safeUi) setUiConfig(safeUi);
        setFiles(importedFiles);
        setActiveFileId(data.activeFileId ?? importedFiles[0]?.id ?? null);
        setActiveTab(normalizeTabId(data.activeTab));
        setFileCounter(typeof data.fileCounter === 'number' ? data.fileCounter : Math.max(1, importedFiles.length + 1));
        setTabHistories(createEmptyTabHistories());
        resetEasyRecipe(sanitizeEasyRecipe(data.easyRecipe) ?? createDefaultEasyRecipe());
        if (data.appMode === 'easy' || data.appMode === 'advanced') setAppMode(data.appMode);
    }, [setAppMode]);

    const buildSerializableProject = useCallback(async (): Promise<LegacySerializedProjectData> => {
        const fileData: LegacyProjectFileData[] = [];
        for (const file of files) {
            const blob = AudioUtils.bufferToWavBlob(file.buffer);
            const base64 = await AudioUtils.blobToBase64(blob);
            fileData.push({ id: file.id, name: file.name, data: base64 });
        }
        return {
            version: '1.6',
            timestamp: Date.now(),
            files: fileData,
            ui: uiConfig,
            activeFileId,
            activeTab,
            fileCounter,
            appMode,
            easyRecipe,
        };
    }, [files, uiConfig, activeFileId, activeTab, fileCounter, appMode, easyRecipe]);

    const applyLegacyProjectData = useCallback(async (data: LegacySerializedProjectData) => {
        const importedFiles: AudioFile[] = [];
        for (const item of data.files || []) {
            if (!item?.data || !item.data.startsWith('data:audio/')) {
                throw new Error('invalid legacy audio payload');
            }
            const response = await fetch(item.data);
            const buffer = await decodeAudioBuffer(await response.arrayBuffer());
            importedFiles.push({ id: item.id, name: item.name, buffer });
        }
        applyImportedProject(importedFiles, data);
    }, [applyImportedProject, decodeAudioBuffer]);

    const buildPackedProjectManifest = useCallback((): PackedSerializedProjectData => {
        const packedFiles: PackedProjectFileData[] = files.map(file => ({
            id: file.id,
            name: file.name,
            path: `audio/${file.id}.wav`,
        }));
        return {
            version: '1.7',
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
    }, [files, uiConfig, activeFileId, activeTab, fileCounter, appMode, easyRecipe]);

    /** `store`: audio kept uncompressed (autosave: faster, size matters less than in a project file). */
    const buildPackedProjectBlob = useCallback(async (options: { store?: boolean } = {}): Promise<Blob> => {
        const manifest = buildPackedProjectManifest();
        const zip = new JSZip();
        zip.file('project.json', JSON.stringify(manifest));
        for (const item of manifest.files) {
            const src = files.find(f => f.id === item.id);
            if (!src) continue;
            let bytes = wavBytesCache.get(src.buffer);
            if (!bytes) {
                bytes = await AudioUtils.bufferToWavBlob(src.buffer).arrayBuffer();
                wavBytesCache.set(src.buffer, bytes);
            }
            zip.file(item.path, bytes, options.store ? { compression: 'STORE' } : undefined);
        }
        return await zip.generateAsync({
            type: 'blob',
            compression: 'DEFLATE',
            compressionOptions: { level: 6 },
        });
    }, [buildPackedProjectManifest, files]);

    const applyPackedProjectData = useCallback(async (manifest: PackedSerializedProjectData, zip: JSZip) => {
        const importedFiles: AudioFile[] = [];
        for (const item of manifest.files || []) {
            const entry = zip.file(item.path);
            if (!entry) continue;
            const arrayBuffer = await entry.async('arraybuffer');
            const buffer = await decodeAudioBuffer(arrayBuffer);
            importedFiles.push({ id: item.id, name: item.name, buffer });
        }
        applyImportedProject(importedFiles, manifest);
    }, [applyImportedProject, decodeAudioBuffer]);

    const readPackedManifestFromBinary = useCallback(async (binary: Blob | ArrayBuffer) => {
        const zip = await JSZip.loadAsync(binary);
        const entries = Object.values(zip.files).filter(entry => !entry.dir);
        if (entries.length > MAX_ZIP_ENTRIES) throw new Error('too many zip entries');
        let totalUncompressed = 0;
        for (const entry of entries) {
            const bytes = await entry.async('uint8array');
            if (bytes.byteLength > MAX_ZIP_ENTRY_BYTES) throw new Error('zip entry too large');
            totalUncompressed += bytes.byteLength;
            if (totalUncompressed > MAX_ZIP_TOTAL_BYTES) throw new Error('zip exceeds total limit');
        }
        const manifestEntry = zip.file('project.json');
        if (!manifestEntry) throw new Error('missing manifest');
        const manifest = JSON.parse(await manifestEntry.async('text')) as PackedSerializedProjectData;
        if (manifest?.format !== 'otz') throw new Error('invalid otz manifest');
        return { manifest, zip };
    }, []);

    const getAutosaveTimestamp = useCallback(async (raw: AutosavePayload): Promise<number> => {
        if (typeof raw === 'string') {
            if (raw.startsWith(AUTOSAVE_OTZ_PREFIX)) {
                const packed = raw.slice(AUTOSAVE_OTZ_PREFIX.length);
                const { manifest } = await readPackedManifestFromBinary(base64ToArrayBuffer(packed));
                return typeof manifest.timestamp === 'number' ? manifest.timestamp : Date.now();
            }
            const parsed = JSON.parse(raw) as LegacySerializedProjectData;
            return typeof parsed.timestamp === 'number' ? parsed.timestamp : Date.now();
        }
        const { manifest } = await readPackedManifestFromBinary(raw);
        return typeof manifest.timestamp === 'number' ? manifest.timestamp : Date.now();
    }, [readPackedManifestFromBinary]);

    const applyAutosavePayload = useCallback(async (raw: AutosavePayload) => {
        if (typeof raw === 'string') {
            if (raw.startsWith(AUTOSAVE_OTZ_PREFIX)) {
                const packed = raw.slice(AUTOSAVE_OTZ_PREFIX.length);
                const { manifest, zip } = await readPackedManifestFromBinary(base64ToArrayBuffer(packed));
                await applyPackedProjectData(manifest, zip);
                return;
            }
            const parsed = JSON.parse(raw) as LegacySerializedProjectData;
            await applyLegacyProjectData(parsed);
            return;
        }
        const { manifest, zip } = await readPackedManifestFromBinary(raw);
        await applyPackedProjectData(manifest, zip);
    }, [applyLegacyProjectData, applyPackedProjectData, readPackedManifestFromBinary]);

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (!(e.ctrlKey || e.metaKey)) return;
            const target = e.target as HTMLElement | null;
            const tagName = target?.tagName?.toLowerCase();
            const isTextInput = !!target && (target.isContentEditable || tagName === 'input' || tagName === 'textarea' || tagName === 'select');
            if (isTextInput) return;
            if (e.key.toLowerCase() !== 'z') return;
            e.preventDefault();
            if (e.shiftKey) handleGlobalRedo();
            else handleGlobalUndo();
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [handleGlobalUndo, handleGlobalRedo]);

    useEffect(() => {
        let mounted = true;
        const loadRecovery = async () => {
            try {
                const raw = await readAutosavePayload();
                if (!raw || !mounted) return;
                const ts = await getAutosaveTimestamp(raw);
                if (mounted) setPendingRecoveryTs(ts);
            } catch (err) {
                console.warn('Failed to read autosave', err);
            } finally {
                if (mounted) setRecoveryChecked(true);
            }
        };
        void loadRecovery();
        return () => { mounted = false; };
    }, [getAutosaveTimestamp]);

    // Easy-mode recipe and mode count too: changing only easy-mode settings must still be saved.
    const autosaveSignature = useMemo(() => {
        const fileSig = files.map(f => `${f.id}:${f.name}:${f.buffer.length}:${f.buffer.sampleRate}`).join('|');
        return `${activeTab}::${activeFileId ?? ''}::${fileCounter}::${JSON.stringify(uiConfig)}::${fileSig}::${appMode}::${JSON.stringify(easyRecipe)}`;
    }, [files, activeTab, activeFileId, fileCounter, uiConfig, appMode, easyRecipe]);

    const saveAutosaveNow = useCallback(async () => {
        if (autosaveInFlightRef.current) return;
        autosaveInFlightRef.current = true;
        try {
            const packed = await buildPackedProjectBlob({ store: true });
            await writeAutosavePayload(packed);
            lastAutosaveSignatureRef.current = autosaveSignature;
        } catch (err) {
            console.warn('Autosave failed', err);
        } finally {
            autosaveInFlightRef.current = false;
        }
    }, [buildPackedProjectBlob, autosaveSignature]);

    const autosaveBlocked = !recoveryChecked || pendingRecoveryTs !== null;
    useEffect(() => {
        if (autosaveBlocked) return;
        if (lastAutosaveSignatureRef.current === autosaveSignature) return;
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
    }, [autosaveSignature, saveAutosaveNow, autosaveBlocked]);

    useEffect(() => {
        const onBeforeUnload = () => {
            if (!autosaveBlocked && lastAutosaveSignatureRef.current !== autosaveSignature) {
                void saveAutosaveNow();
            }
        };
        window.addEventListener('beforeunload', onBeforeUnload);
        return () => window.removeEventListener('beforeunload', onBeforeUnload);
    }, [autosaveSignature, saveAutosaveNow, autosaveBlocked]);

    const handleRecoverAutosave = useCallback(async () => {
        try {
            setIsRecovering(true);
            const raw = await readAutosavePayload();
            if (!raw) return;
            await applyAutosavePayload(raw);
            await clearAutosavePayload();
            setPendingRecoveryTs(null);
        } catch (err) {
            alert(text.projectLoadError);
        } finally {
            setIsRecovering(false);
        }
    }, [applyAutosavePayload, text.projectLoadError]);

    const handleDiscardAutosave = useCallback(() => {
        void clearAutosavePayload();
        setPendingRecoveryTs(null);
    }, []);

    const handleFileUpload = async (filesToUpload: FileList | File[]) => {
        await ensureAudioContext();
        commitHistory(files, activeFileId);
        const nextFiles = [...files];
        const incoming = Array.from(filesToUpload);
        if (incoming.length > MAX_UPLOAD_FILES) {
            alert(`Too many files. Please upload up to ${MAX_UPLOAD_FILES} files at once.`);
            return;
        }

        const totalBytes = incoming.reduce((sum, f) => sum + (f?.size ?? 0), 0);
        if (totalBytes > MAX_TOTAL_UPLOAD_BYTES) {
            alert('Upload size is too large. Please reduce the total file size.');
            return;
        }

        for (const file of incoming) {
            if (file.size === 0) continue;
            if (file.size > MAX_FILE_BYTES) {
                console.warn('Skipping oversized file', file.name);
                continue;
            }
            try {
                const arrayBuffer = await file.arrayBuffer();
                const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);
                nextFiles.push({
                    id: Math.random().toString(36).substr(2, 9),
                    name: file.name,
                    buffer: audioBuffer,
                });
            } catch (err) {
                console.error('Decoding failed', err);
            }
        }

        setFiles(nextFiles);
        if (!activeFileId && nextFiles.length > 0) {
            setActiveFileId(nextFiles[0].id);
        }
    };

    const handleProjectExport = async () => {
        const blob = await buildPackedProjectBlob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `otonashi_project_${Date.now()}.otz`;
        link.click();
        URL.revokeObjectURL(url);
    };

    const handleProjectImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (file.size > MAX_PROJECT_BYTES) {
            alert('Project file is too large to import safely.');
            e.target.value = '';
            return;
        }

        try {
            if (file.name.toLowerCase().endsWith('.otz')) {
                const { manifest, zip } = await readPackedManifestFromBinary(await file.arrayBuffer());
                await applyPackedProjectData(manifest, zip);
            } else {
                const data = JSON.parse(await file.text()) as LegacySerializedProjectData;
                await applyLegacyProjectData(data);
            }
        } catch (err) {
            alert(text.projectLoadError);
        } finally {
            e.target.value = '';
        }
    };

    const addToRack = (buffer: AudioBuffer, name: string) => {
        commitHistory(files, activeFileId);
        const suggested = `${name}_${fileCounter.toString().padStart(3, '0')}`;
        const input = window.prompt(language === 'ko'
            ? '보관함에 저장할 파일 이름을 입력하세요.'
            : language === 'ja'
                ? 'ラックに保存するファイル名を入力してください。'
                : 'Enter a file name to save in the rack.', suggested);
        if (input === null) return null;
        const finalName = input.trim() || suggested;
        const newFile = {
            id: Math.random().toString(36).substr(2, 9),
            name: finalName,
            buffer,
        };
        setFiles(prev => [...prev, newFile]);
        setActiveFileId(newFile.id);
        setFileCounter(prev => prev + 1);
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

    const sendSimToStudio = (buffer: AudioBuffer, name: string) => {
        const id = addToRack(buffer, name);
        if (!id) return;
        setActiveFileId(id);
        setActiveTab('editor');
    };

    const sendSimToVocoder = (buffer: AudioBuffer, name: string) => {
        const id = addToRack(buffer, name);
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
                        {(['easy', 'advanced'] as const).map(mode => (
                            <button
                                key={mode}
                                data-testid={`app-mode-${mode}`}
                                role="tab"
                                aria-selected={appMode === mode}
                                onClick={() => { ensureAudioContext(); setAppMode(mode); }}
                                className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-black transition-all ${appMode === mode ? 'bg-white dynamic-primary-text shadow-sm border border-slate-200' : 'text-slate-500'}`}
                            >
                                {mode === 'easy'
                                    ? (language === 'ko' ? '간편' : language === 'ja' ? '簡単' : 'Easy')
                                    : (language === 'ko' ? '고급' : language === 'ja' ? '詳細' : 'Advanced')}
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
                    <button data-testid="global-undo" onClick={handleGlobalUndo} disabled={appMode === 'easy' ? easyHistorySize.undo === 0 : activeTabHistory.undo.length === 0} aria-label={text.undo} className="rounded-lg p-2 text-slate-500 active:bg-slate-100 disabled:opacity-30">
                        <Undo2 size={20} />
                    </button>
                    <button data-testid="global-redo" onClick={handleGlobalRedo} disabled={appMode === 'easy' ? easyHistorySize.redo === 0 : activeTabHistory.redo.length === 0} aria-label={text.redo} className="rounded-lg p-2 text-slate-500 active:bg-slate-100 disabled:opacity-30">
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
                                <button onClick={() => { setIsMobileMenuOpen(false); void handleProjectExport(); }} className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-xs font-black text-slate-600 active:bg-slate-100">
                                    <Download size={16} /> {text.exportProject}
                                </button>
                                <button onClick={() => { setIsMobileMenuOpen(false); fileInputRef.current?.click(); }} className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-xs font-black text-slate-600 active:bg-slate-100">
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
                <input ref={fileInputRef} type="file" accept=".json,.otz" className="hidden" onChange={handleProjectImport} />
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
                    {(['easy', 'advanced'] as const).map(mode => (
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
                                : (language === 'ko' ? '고급' : language === 'ja' ? '詳細' : 'Advanced')}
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
                        <button data-testid="global-undo" onClick={handleGlobalUndo} disabled={appMode === 'easy' ? easyHistorySize.undo === 0 : activeTabHistory.undo.length === 0} title={text.undo} className="p-1.5 text-slate-500 hover:bg-white hover:text-indigo-600 rounded-md transition-all disabled:opacity-30">
                            <Undo2 size={16} />
                        </button>
                        <button data-testid="global-redo" onClick={handleGlobalRedo} disabled={appMode === 'easy' ? easyHistorySize.redo === 0 : activeTabHistory.redo.length === 0} title={text.redo} className="p-1.5 text-slate-500 hover:bg-white hover:text-indigo-600 rounded-md transition-all disabled:opacity-30">
                            <Redo2 size={16} />
                        </button>
                    </div>
                    <div className="flex items-center gap-1 bg-slate-100 rounded-lg p-0.5 border border-slate-200">
                        <button onClick={handleProjectExport} title={text.exportProject} className="p-1.5 text-slate-500 hover:bg-white hover:dynamic-primary-text rounded-md transition-all">
                            <Download size={16} />
                        </button>
                        <button onClick={() => fileInputRef.current?.click()} title={text.importProject} className="p-1.5 text-slate-500 hover:bg-white hover:dynamic-primary-text rounded-md transition-all">
                            <Upload size={16} />
                        </button>
                        <input ref={fileInputRef} type="file" accept=".json,.otz" className="hidden" onChange={handleProjectImport} />
                    </div>
                    <button onClick={() => setShowHelp(true)} className="text-slate-400 hover:text-slate-600 transition-colors">
                        <HelpCircle size={20} />
                    </button>
                    <div className="w-8 h-8 rounded-full bg-slate-200 border border-slate-300 flex items-center justify-center">
                        <User size={20} className="text-slate-400" />
                    </div>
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
                                    renameFile={renameFile}
                                    isOpen
                                    toggleOpen={() => setIsRackDrawerOpen(false)}
                                    width={0}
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
                    renameFile={renameFile}
                    isOpen={isRackOpen}
                    toggleOpen={() => setIsRackOpen(!isRackOpen)}
                    width={isRackOpen ? uiConfig.sidebarWidth : 48}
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
                        <EasyModeScreen
                            audioContext={audioContext}
                            files={files}
                            recipe={easyRecipe}
                            onRecipeChange={setEasyRecipe}
                            onUploadFiles={uploaded => handleFileUpload(uploaded)}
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
                            isActive={appMode === 'easy'}
                            monitorGainValue={monitorGainValue}
                        />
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
                    <div className="absolute inset-0 flex flex-col transition-opacity" style={{ display: activeTab === 'editor' ? 'flex' : 'none' }}>
                        <StudioTab audioContext={audioContext} activeFile={activeFile} files={files} onUpdateFile={updateFile} onAddToRack={addToRack} setActiveFileId={setActiveFileId} isActive={appMode === 'advanced' && activeTab === 'editor'} monitorGainValue={monitorGainValue} />
                    </div>
                    <div className="absolute inset-0 flex flex-col transition-opacity" style={{ display: activeTab === 'generator' ? 'flex' : 'none' }}>
                        <ConsonantGeneratorTab
                            audioContext={audioContext}
                            files={files}
                            onAddToRack={addToRack}
                            isActive={appMode === 'advanced' && activeTab === 'generator'}
                            monitorGainValue={monitorGainValue}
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
                    </div>
                    <div className="absolute inset-0 flex flex-col transition-opacity" style={{ display: activeTab === 'consonant' ? 'flex' : 'none' }}>
                        <ConsonantTab audioContext={audioContext} files={files} onAddToRack={addToRack} isActive={appMode === 'advanced' && activeTab === 'consonant'} monitorGainValue={monitorGainValue} />
                    </div>
                    <div className="absolute inset-0 flex flex-col transition-opacity" style={{ display: activeTab === 'sim' ? 'flex' : 'none' }}>
                        <AdvancedTractTab
                            audioContext={audioContext}
                            files={files}
                            onAddToRack={addToRack}
                            isActive={appMode === 'advanced' && activeTab === 'sim'}
                            monitorGainValue={monitorGainValue}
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
                                            const key = request.vowelSet === 'ko' ? 'koreanVowelTracts' : 'vowelTracts';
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
                    </div>
                    <div className="absolute inset-0 flex flex-col transition-opacity" style={{ display: activeTab === 'vocoder' ? 'flex' : 'none' }}>
                        <VocoderTab audioContext={audioContext} files={files} onAddToRack={addToRack} isActive={appMode === 'advanced' && activeTab === 'vocoder'} monitorGainValue={monitorGainValue} />
                    </div>
                    </div>
                    </div>
                </div>
            </main>
            {isMobile && appMode === 'advanced' && (
                <nav data-testid="mobile-tab-bar" className="z-20 flex shrink-0 border-t border-slate-300 bg-white" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
                    {tabConfig.map(({ id, label, Icon }) => (
                        <button
                            key={id}
                            onClick={() => { ensureAudioContext(); setActiveTab(id); }}
                            aria-current={activeTab === id ? 'page' : undefined}
                            className={`flex min-w-0 flex-1 flex-col items-center gap-0.5 px-0.5 pb-1.5 pt-2 text-[10px] font-black leading-tight transition-colors ${activeTab === id ? 'dynamic-primary-text' : 'text-slate-400'}`}
                        >
                            <Icon size={20} />
                            <span className="w-full truncate text-center">{label}</span>
                        </button>
                    ))}
                </nav>
            )}
            {showHelp &&<HelpModal onClose={() => setShowHelp(false)} />}
            {pendingRecoveryTs !== null && (
                <div className="fixed inset-0 z-[60] bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4">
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
                                className="px-3 py-2 rounded-lg border border-slate-300 text-slate-600 text-xs font-black hover:bg-slate-50"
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
    <LanguageProvider>
        <AppContent />
    </LanguageProvider>
);

export default App;
