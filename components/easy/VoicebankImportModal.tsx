import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FolderOpen, Loader2, Upload, X } from 'lucide-react';
import JSZip from 'jszip';
import { useLanguage } from '../../contexts/LanguageContext';
import { planVoicebankExpansion } from '../../packages/engine-renderer/src/voicebank/crossLanguageMapper';
import { getLanguageAdapter, VOICEBANK_LANGUAGE_IDS, type EasyFormatId, type VoicebankLanguageId } from '../../packages/engine-renderer/src/voicebank/languageAdapter';
import { decodeOtoText, parseCharacterYamlEncoding, parseOtoIni, parsePrefixMap, type ParsedOtoEntry } from '../../packages/engine-renderer/src/voicebank/otoParser';
import type { MonoAudioSource } from '../../packages/engine-renderer/src/voicebank/sourceManager';
import { selectClosestPitchFolder, selectNeededWavPaths, type ExtractedVoicebank } from '../../packages/engine-renderer/src/voicebank/voicebankExtractor';
import { UTAU_SAMPLE_RATE } from '../../packages/engine-renderer/src/utauPcm';
import { extractVoicebankAsync } from '../../utils/easySynthAsync';
import type { EasyRecipe } from './recipe';

export interface RegisteredAudioInput {
  name: string;
  samples: Float32Array;
  sampleRate: number;
}

interface VoicebankImportModalProps {
  audioContext: AudioContext;
  recipe: EasyRecipe;
  onRegisterAudioBuffers: (items: RegisteredAudioInput[], replacedFileIds?: string[]) => string[];
  onApply: (nextRecipe: EasyRecipe) => void;
  onClose: () => void;
}

const MODAL_TEXT = {
  ko: {
    title: '기존 UTAU 음원 불러와 확장',
    subtitle: '완성된 UTAU 음원(ZIP 또는 폴더)의 oto.ini와 WAV에서 모음·자음 소스를 추출해 다른 형식이나 언어로 확장합니다.',
    pickZip: 'UTAU 음원 ZIP 선택',
    pickFolder: 'UTAU 음원 폴더 선택',
    dropHint: 'ZIP 파일이나 음원 파일(WAV + oto.ini)을 여기로 끌어다 놓을 수도 있습니다.',
    loading: '음원 분석 및 디코딩 중...',
    noOto: 'oto.ini 파일을 찾지 못했습니다. UTAU 음원 ZIP 또는 폴더를 선택해 주세요.',
    detected: '감지된 원본 음원',
    languages: { ja: '일본어', ko: '한국어', en: '영어' } as Record<VoicebankLanguageId, string>,
    formats: { tandoku: '단독음', cvvc: 'CVVC', vcv: '연속음', 'ko-cvvc': 'CVVC', 'ko-vcv': '연속음', 'ko-cpv': 'C+V', arpasing: 'ARPAsing', 'en-cpv': 'C+V' } as Record<EasyFormatId, string>,
    subbank: '기준 음계 / 폴더',
    rootFolder: '(루트 폴더)',
    sourceOptions: '추출할 소스',
    importVowels: '모음 소스 가져오기',
    importConsonants: '자음 소스 가져오기',
    consonantMode: '자음 적용 방식',
    modeTexture: '질감 재사용 (안정적)',
    modeClip: '원본 클립 직접 접합',
    modeHint: '질감 재사용은 Klatt 필터로 성형해 타 언어·이음새가 안정적이며, 원본 클립은 추출된 자음 파형을 그대로 붙입니다.',
    targetSection: '확장할 목표 언어 및 형식',
    targetLang: '목표 언어',
    targetFormat: '목표 형식',
    preserveCv: '원본 CV 보존 모드 (Bake)',
    preserveCvHint: '같은 언어의 기존 단독음은 그대로 유지하고, 다른 언어(예: 일본어→영어/한국어)에서도 자·모음이 겹치는 음절(か→k aa/가 등)의 원본 어택·전이 구간을 통째로 재사용합니다.',
    matchPitch: '목표 음고를 원본 평균 음고에 맞추기',
    summary: (vCount: number, cCount: number, synCount: number) => `모음 ${vCount}개 · 자음 ${cCount}개 매핑 (나머지 자음 ${synCount}개는 엔진 합성 보완)`,
    apply: '간편 모드에 적용',
    cancel: '취소',
  },
  en: {
    title: 'Import & Expand Existing UTAU Voicebank',
    subtitle: 'Extracts vowel and consonant sources from an existing UTAU voicebank (ZIP or folder with oto.ini) to expand it to other formats or languages.',
    pickZip: 'Choose UTAU ZIP',
    pickFolder: 'Choose UTAU Folder',
    dropHint: 'Or drag and drop a .zip archive or voicebank files (WAV + oto.ini) here.',
    loading: 'Decoding and analyzing voicebank...',
    noOto: 'No oto.ini found. Please select a valid UTAU voicebank ZIP or folder.',
    detected: 'Detected source voicebank',
    languages: { ja: 'Japanese', ko: 'Korean', en: 'English' } as Record<VoicebankLanguageId, string>,
    formats: { tandoku: 'Standalone CV', cvvc: 'CVVC', vcv: 'VCV', 'ko-cvvc': 'CVVC', 'ko-vcv': 'VCV', 'ko-cpv': 'C+V', arpasing: 'ARPAsing', 'en-cpv': 'C+V' } as Record<EasyFormatId, string>,
    subbank: 'Subbank / pitch folder',
    rootFolder: '(Root folder)',
    sourceOptions: 'Sources to import',
    importVowels: 'Import vowel sources',
    importConsonants: 'Import consonant sources',
    consonantMode: 'Consonant source mode',
    modeTexture: 'Texture (Klatt shaped)',
    modeClip: 'Direct clip splice',
    modeHint: 'Texture mode shapes the extracted consonant through Klatt filters (best across languages); Clip mode splices the original consonant waveform directly.',
    targetSection: 'Target language & format',
    targetLang: 'Target language',
    targetFormat: 'Target format',
    preserveCv: 'Preserve original CV mode (Bake)',
    preserveCvHint: 'Keeps existing standalone CV WAVs verbatim for the same language, and reuses overlapping CV syllable onsets/transitions (e.g. か -> k aa / 가) across languages too.',
    matchPitch: 'Set target pitch to source median pitch',
    summary: (vCount: number, cCount: number, synCount: number) => `Maps ${vCount} vowels & ${cCount} consonants (${synCount} remaining consonants synthesized)`,
    apply: 'Apply to Easy Mode',
    cancel: 'Cancel',
  },
  ja: {
    title: '既存 UTAU 音源を読み込んで拡張',
    subtitle: '完成済みの UTAU 音源 (ZIP またはフォルダ) の oto.ini と WAV から母音・子音ソースを抽出し、別形式や他言語へ拡張します。',
    pickZip: 'UTAU 音源 ZIP を選択',
    pickFolder: 'UTAU 音源フォルダを選択',
    dropHint: 'ZIP ファイルまたは音源ファイル (WAV + oto.ini) をここにドラッグ＆ドロップできます。',
    loading: '音源を解析・デコード中...',
    noOto: 'oto.ini が見つかりませんでした。UTAU 音源の ZIP またはフォルダを選択してください。',
    detected: '検出された元音源',
    languages: { ja: '日本語', ko: '韓国語', en: '英語' } as Record<VoicebankLanguageId, string>,
    formats: { tandoku: '単独音', cvvc: 'CVVC', vcv: '連続音', 'ko-cvvc': 'CVVC', 'ko-vcv': '連続音', 'ko-cpv': 'C+V', arpasing: 'ARPAsing', 'en-cpv': 'C+V' } as Record<EasyFormatId, string>,
    subbank: '基準音階 / フォルダ',
    rootFolder: '(ルートフォルダ)',
    sourceOptions: '抽出するソース',
    importVowels: '母音ソースを取り込む',
    importConsonants: '子音ソースを取り込む',
    consonantMode: '子音の適用方式',
    modeTexture: '質感再利用 (安定)',
    modeClip: '元クリップ直接接合',
    modeHint: '質感再利用は Klatt フィルタで整形するため他言語・つなぎ目が安定し、元クリップは抽出した子音波形をそのまま接合します。',
    targetSection: '拡張先の言語と形式',
    targetLang: '出力言語',
    targetFormat: '出力形式',
    preserveCv: '元 CV 保持モード (焼き込み)',
    preserveCvHint: '同言語の既存単独音はそのまま保持し、他言語 (例: 日本語→英語/韓国語) でも子音・母音が重なる音節 (か→k aa/가 等) の元アタック・渡り区間をそのまま再利用します。',
    matchPitch: '目標の音高を元音源の平均音高に合わせる',
    summary: (vCount: number, cCount: number, synCount: number) => `母音 ${vCount} 個・子音 ${cCount} 個を割り当て (残り子音 ${synCount} 個は自動合成)`,
    apply: '簡単モードに適用',
    cancel: 'キャンセル',
  },
} as const;

interface RawArchive {
  name: string;
  otoEntries: ParsedOtoEntry[];
  /** Lazy byte readers for every WAV in the archive, keyed by lowercase relative path. */
  wavReaders: Map<string, () => Promise<Uint8Array>>;
  prefixes: string[];
  suffixes: string[];
}

const monoOfBuffer = (buffer: AudioBuffer): MonoAudioSource => {
  const out = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i] += d[i] / buffer.numberOfChannels;
  }
  return { samples: out, sampleRate: buffer.sampleRate };
};

/**
 * Fast direct RIFF/WAVE PCM parser (8/16/24/32-bit int & 32-bit float).
 * Keeps native sampleRate (typically 44.1 kHz for UTAU) without WebAudio IPC or 48k->44.1k round-trip.
 * Returns null for non-PCM / compressed formats so the caller can fall back to `decodeAudioData`.
 */
function decodeWavPcmFast(bytes: Uint8Array): MonoAudioSource | null {
  if (bytes.byteLength < 44) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // 'RIFF' and 'WAVE'
  if (view.getUint32(0, false) !== 0x52494646 || view.getUint32(8, false) !== 0x57415645) return null;

  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  let pos = 12;
  while (pos + 8 <= bytes.byteLength) {
    const chunkId = view.getUint32(pos, false);
    const chunkSize = view.getUint32(pos + 4, true);
    const chunkStart = pos + 8;
    if (chunkStart > bytes.byteLength) break;

    if (chunkId === 0x666d7420 && chunkSize >= 16 && chunkStart + 16 <= bytes.byteLength) {
      // 'fmt '
      audioFormat = view.getUint16(chunkStart, true);
      numChannels = view.getUint16(chunkStart + 2, true);
      sampleRate = view.getUint32(chunkStart + 4, true);
      bitsPerSample = view.getUint16(chunkStart + 14, true);
    } else if (chunkId === 0x64617461) {
      // 'data'
      dataOffset = chunkStart;
      dataSize = Math.min(chunkSize, bytes.byteLength - chunkStart);
      if (sampleRate > 0) break;
    }
    pos = chunkStart + chunkSize + (chunkSize & 1);
  }

  if (dataOffset < 0 || dataSize <= 0 || numChannels < 1 || numChannels > 8 || sampleRate < 8000 || sampleRate > 192000) {
    return null;
  }
  const bytesPerSample = bitsPerSample >> 3;
  const isIntPcm = audioFormat === 1 && (bitsPerSample === 8 || bitsPerSample === 16 || bitsPerSample === 24 || bitsPerSample === 32);
  const isFloat32 = audioFormat === 3 && bitsPerSample === 32;
  if (!isIntPcm && !isFloat32) return null;

  const frameBytes = bytesPerSample * numChannels;
  const frameCount = Math.floor(dataSize / frameBytes);
  if (frameCount <= 0) return null;

  const out = new Float32Array(frameCount);
  const invCh = 1 / numChannels;
  let offset = dataOffset;

  if (audioFormat === 1 && bitsPerSample === 16) {
    if (numChannels === 1) {
      for (let i = 0; i < frameCount; i++, offset += 2) {
        out[i] = view.getInt16(offset, true) / 32768;
      }
    } else {
      const scale = invCh / 32768;
      for (let i = 0; i < frameCount; i++) {
        let sum = 0;
        for (let c = 0; c < numChannels; c++, offset += 2) sum += view.getInt16(offset, true);
        out[i] = sum * scale;
      }
    }
  } else if (audioFormat === 1 && bitsPerSample === 24) {
    const scale = invCh / 8388608;
    for (let i = 0; i < frameCount; i++) {
      let sum = 0;
      for (let c = 0; c < numChannels; c++, offset += 3) {
        let v = bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
        if (v & 0x800000) v |= ~0xffffff;
        sum += v;
      }
      out[i] = sum * scale;
    }
  } else if (audioFormat === 1 && bitsPerSample === 8) {
    const scale = invCh / 128;
    for (let i = 0; i < frameCount; i++) {
      let sum = 0;
      for (let c = 0; c < numChannels; c++, offset += 1) sum += bytes[offset] - 128;
      out[i] = sum * scale;
    }
  } else if (audioFormat === 1 && bitsPerSample === 32) {
    const scale = invCh / 2147483648;
    for (let i = 0; i < frameCount; i++) {
      let sum = 0;
      for (let c = 0; c < numChannels; c++, offset += 4) sum += view.getInt32(offset, true);
      out[i] = sum * scale;
    }
  } else {
    // IEEE Float32
    for (let i = 0; i < frameCount; i++) {
      let sum = 0;
      for (let c = 0; c < numChannels; c++, offset += 4) sum += view.getFloat32(offset, true);
      out[i] = sum * invCh;
    }
  }

  return { samples: out, sampleRate };
}

const VoicebankImportModal: React.FC<VoicebankImportModalProps> = ({
  audioContext,
  recipe,
  onRegisterAudioBuffers,
  onApply,
  onClose,
}) => {
  const { language } = useLanguage();
  const t = MODAL_TEXT[language];
  const zipInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const [loading, setLoading] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [decodeProgress, setDecodeProgress] = useState<[number, number] | null>(null);
  const [extracted, setExtracted] = useState<ExtractedVoicebank | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [archive, setArchive] = useState<RawArchive | null>(null);
  const decodedCacheRef = useRef<Map<string, MonoAudioSource>>(new Map());
  const [selectedFolder, setSelectedFolder] = useState<string>('');
  const [importVowels, setImportVowels] = useState(true);
  const [importConsonants, setImportConsonants] = useState(true);
  const [consonantMode, setConsonantMode] = useState<'texture' | 'clip'>(recipe.settings.consonantSourceMode ?? 'texture');
  const [targetLanguage, setTargetLanguage] = useState<VoicebankLanguageId>(recipe.language ?? 'ja');
  const [targetFormat, setTargetFormat] = useState<EasyFormatId>(recipe.format ?? 'tandoku');
  const [preserveOriginalCv, setPreserveOriginalCv] = useState(false);
  const [matchPitch, setMatchPitch] = useState(true);

  useEffect(() => {
    if (!archive) {
      setExtracted(null);
      setExtracting(false);
      setDecodeProgress(null);
      return;
    }
    const signal = { cancelled: false };
    setExtracting(true);
    setError(null);

    const run = async () => {
      // 1. Metadata-only pre-filter: decode ONLY the WAVs needed for this folder & bake mode (~15-35 files instead of 500-1500!).
      const neededPaths = selectNeededWavPaths({
        otoEntries: archive.otoEntries,
        availablePaths: archive.wavReaders.keys(),
        folder: selectedFolder || undefined,
        stripPrefixes: archive.prefixes,
        stripSuffixes: archive.suffixes,
        includeBakedCv: preserveOriginalCv,
      });

      const toDecode: string[] = [];
      for (const path of neededPaths) {
        if (!decodedCacheRef.current.has(path) && archive.wavReaders.has(path)) {
          toDecode.push(path);
        }
      }

      if (toDecode.length > 0) {
        setDecodeProgress([0, toDecode.length]);
        let lastYield = performance.now();
        for (let i = 0; i < toDecode.length; i++) {
          if (signal.cancelled) return;
          const path = toDecode[i];
          const reader = archive.wavReaders.get(path);
          if (reader) {
            try {
              const bytes = await reader();
              if (signal.cancelled) return;
              let mono = decodeWavPcmFast(bytes);
              if (!mono) {
                const bufCopy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
                const audioBuf = await audioContext.decodeAudioData(bufCopy);
                mono = monoOfBuffer(audioBuf);
              }
              decodedCacheRef.current.set(path, mono);
            } catch {
              // Skip unreadable WAVs gracefully
            }
          }
          const now = performance.now();
          if (now - lastYield >= 16 || i === toDecode.length - 1) {
            setDecodeProgress([i + 1, toDecode.length]);
            lastYield = now;
            await new Promise(r => setTimeout(r, 0));
          }
        }
      }
      if (signal.cancelled) return;
      setDecodeProgress(null);

      // 2. Pass ONLY the needed decoded WAVs to the background extraction worker.
      const wavs: Record<string, MonoAudioSource> = {};
      for (const path of neededPaths) {
        const mono = decodedCacheRef.current.get(path);
        if (mono) wavs[path] = mono;
      }

      const result = await extractVoicebankAsync(
        {
          otoEntries: archive.otoEntries,
          wavs,
          folder: selectedFolder || undefined,
          stripPrefixes: archive.prefixes,
          stripSuffixes: archive.suffixes,
          vowelRmsDb: recipe.settings.vowelRmsDb,
          includeBakedCv: preserveOriginalCv,
          totalArchiveWavCount: archive.wavReaders.size,
        },
        signal,
      );
      if (signal.cancelled) return;
      setExtracted(result);
      setExtracting(false);
    };

    void run().catch(err => {
      if (signal.cancelled) return;
      setError(err instanceof Error ? err.message : t.noOto);
      setExtracting(false);
      setDecodeProgress(null);
    });
    return () => { signal.cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [archive, selectedFolder, preserveOriginalCv, recipe.settings.vowelRmsDb]);

  const plan = useMemo(() => {
    if (!extracted) return null;
    return planVoicebankExpansion(extracted, targetLanguage, targetFormat);
  }, [extracted, targetLanguage, targetFormat]);

  const loadFromBinaryEntries = async (
    archiveName: string,
    items: Array<{ path: string; readBytes: () => Promise<Uint8Array> }>,
  ) => {
    setLoading(true);
    setError(null);
    try {
      // Strip common top-level wrapper folder when ZIP contains a single root folder.
      const normalized = items
        .map(it => ({ ...it, path: it.path.replace(/\\/g, '/').replace(/^\/+/, '') }))
        .filter(it => it.path && !it.path.startsWith('__MACOSX/'));
      const firstSegments = new Set(normalized.map(it => it.path.split('/')[0]));
      const hasSingleRoot = firstSegments.size === 1 && normalized.every(it => it.path.includes('/'));
      const stripRoot = (p: string) => (hasSingleRoot ? p.slice(p.indexOf('/') + 1) : p);
      const cleanItems = normalized.map(it => ({ ...it, relPath: stripRoot(it.path) }));

      let encoding: 'utf-8' | 'shift_jis' | undefined;
      const yamlItem = cleanItems.find(it => it.relPath.toLowerCase().endsWith('character.yaml'));
      if (yamlItem) {
        encoding = parseCharacterYamlEncoding(decodeOtoText(await yamlItem.readBytes(), 'utf-8'));
      }

      const prefixes: string[] = [];
      const suffixes: string[] = [];
      const prefixItem = cleanItems.find(it => it.relPath.toLowerCase().endsWith('prefix.map'));
      if (prefixItem) {
        for (const p of parsePrefixMap(decodeOtoText(await prefixItem.readBytes(), encoding))) {
          if (p.prefix && !prefixes.includes(p.prefix)) prefixes.push(p.prefix);
          if (p.suffix && !suffixes.includes(p.suffix)) suffixes.push(p.suffix);
        }
      }

      const otoItems = cleanItems.filter(it => it.relPath.toLowerCase() === 'oto.ini' || it.relPath.toLowerCase().endsWith('/oto.ini'));
      if (otoItems.length === 0) {
        setError(t.noOto);
        return;
      }

      const otoEntries: ParsedOtoEntry[] = [];
      for (const otoItem of otoItems) {
        const folder = otoItem.relPath.includes('/') ? otoItem.relPath.slice(0, otoItem.relPath.lastIndexOf('/')) : '';
        const text = decodeOtoText(await otoItem.readBytes(), encoding);
        otoEntries.push(...parseOtoIni(text, folder));
      }
      if (otoEntries.length === 0) {
        setError(t.noOto);
        return;
      }

      // Index WAV readers lazily without decoding upfront (decoded on-demand per selected folder & bake option).
      const referencedNames = new Set(otoEntries.map(e => e.filename.toLowerCase()));
      const wavReaders = new Map<string, () => Promise<Uint8Array>>();
      for (const it of cleanItems) {
        const low = it.relPath.toLowerCase();
        if (!low.endsWith('.wav')) continue;
        const base = low.slice(low.lastIndexOf('/') + 1);
        if (referencedNames.has(base)) {
          wavReaders.set(low, it.readBytes);
        }
      }

      decodedCacheRef.current = new Map();
      const firstFolders = [...new Set(otoEntries.map(e => e.folder))].sort();
      setSelectedFolder(selectClosestPitchFolder(firstFolders, recipe.settings.targetHz));
      setArchive({ name: archiveName, otoEntries, wavReaders, prefixes, suffixes });
    } catch (err) {
      setError(err instanceof Error ? err.message : t.noOto);
    } finally {
      setLoading(false);
    }
  };

  const handleZipPick = async (file: File) => {
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    const entries = Object.values(zip.files)
      .filter(f => !f.dir)
      .map(f => ({ path: f.name, readBytes: () => f.async('uint8array') }));
    await loadFromBinaryEntries(file.name.replace(/\.zip$/i, ''), entries);
  };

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

  const handleFolderPick = async (fileList: FileList | File[]) => {
    const list = Array.from(fileList);
    if (list.length === 0) return;
    const firstPath = (list[0] as File & { webkitRelativePath?: string }).webkitRelativePath || list[0].name;
    const rootName = firstPath.includes('/') ? firstPath.split('/')[0] : 'imported-voicebank';
    const entries = list.map(f => ({
      path: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name,
      readBytes: async () => new Uint8Array(await f.arrayBuffer()),
    }));
    await loadFromBinaryEntries(rootName, entries);
  };

  const handleDropFiles = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (loading) return;
    const dropped: File[] = e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
    if (dropped.length === 0) return;
    const zipFile = dropped.find(f => f.name.toLowerCase().endsWith('.zip'));
    if (zipFile) {
      await handleZipPick(zipFile);
    } else {
      await handleFolderPick(dropped);
    }
  };

  const handleApply = () => {
    if (!extracted || !plan) return;
    const bankPrefix = (archive?.name || 'import').replace(/[^\w가-힣ぁ-んァ-ヶ-]/g, '_').slice(0, 20);
    const toRegister: RegisteredAudioInput[] = [];
    const registerDedup = new Map<Float32Array, number>();
    const addBuf = (name: string, samples: Float32Array, sampleRate: number): number => {
      const existing = registerDedup.get(samples);
      if (existing !== undefined) return existing;
      const idx = toRegister.length;
      toRegister.push({ name, samples, sampleRate });
      registerDedup.set(samples, idx);
      return idx;
    };

    const defaultVowelIdx = importVowels && plan.defaultVowel
      ? addBuf(`${bankPrefix}_v_${plan.defaultVowel.key}.wav`, plan.defaultVowel.samples, plan.defaultVowel.sampleRate)
      : -1;

    const vowelIdxMap: Record<string, number> = {};
    if (importVowels) {
      for (const targetKey of Object.keys(plan.mappedVowels)) {
        const mapped = plan.mappedVowels[targetKey];
        const label = mapped.derived ? `${targetKey}_from_${mapped.sourceKey}` : mapped.sourceKey;
        vowelIdxMap[targetKey] = addBuf(
          `${bankPrefix}_v_${label}.wav`,
          mapped.segment.samples,
          mapped.segment.sampleRate,
        );
      }
    }

    const consIdxMap: Record<string, number> = {};
    if (importConsonants) {
      for (const targetKey of Object.keys(plan.mappedConsonants)) {
        const mapped = plan.mappedConsonants[targetKey];
        const label = mapped.derived ? `${targetKey}_from_${mapped.sourceKey}` : mapped.sourceKey;
        consIdxMap[targetKey] = addBuf(
          `${bankPrefix}_c_${label}.wav`,
          mapped.segment.samples,
          mapped.segment.sampleRate,
        );
      }
    }

    const bakedIdxMap: Record<string, { idx: number; phonemes: ExtractedVoicebank['bakedCv'][string]['phonemes'] }> = {};
    if (preserveOriginalCv && plan.canPreserveOriginalCv) {
      for (const alias of Object.keys(plan.bakedCv)) {
        const baked = plan.bakedCv[alias];
        const idx = addBuf(`${bankPrefix}_cv_${baked.filename}`, baked.samples, UTAU_SAMPLE_RATE);
        bakedIdxMap[alias] = { idx, phonemes: baked.phonemes };
      }
    }

    // Collect file IDs from the previous recipe that this import is replacing so orphaned imported WAVs don't pile up.
    const replacedSet = new Set<string>();
    if (importVowels) {
      if (recipe.vowelSourceId) replacedSet.add(recipe.vowelSourceId);
      for (const id of Object.values(recipe.vowelSources ?? {}) as Array<string | null>) {
        if (id) replacedSet.add(id);
      }
    }
    if (importConsonants) {
      for (const id of Object.values(recipe.consonantSources ?? {}) as Array<string | null>) {
        if (id) replacedSet.add(id);
      }
    }
    for (const alias of Object.keys(recipe.settings.overrides)) {
      const ov = recipe.settings.overrides[alias];
      if (ov?.baked?.fileId) replacedSet.add(ov.baked.fileId);
    }

    const ids = toRegister.length > 0
      ? onRegisterAudioBuffers(toRegister, replacedSet.size > 0 ? [...replacedSet] : undefined)
      : [];

    const nextVowelSources: Record<string, string | null> = importVowels
      ? Object.fromEntries(Object.entries(vowelIdxMap).map(([k, i]) => [k, ids[i]]))
      : { ...(recipe.vowelSources ?? {}) };
    const nextConsonantSources: Record<string, string | null> = importConsonants
      ? Object.fromEntries(Object.entries(consIdxMap).map(([k, i]) => [k, ids[i]]))
      : { ...(recipe.consonantSources ?? {}) };

    // Clear any stale baked CV overrides from a previous bank before applying the newly imported bank.
    const nextOverrides: typeof recipe.settings.overrides = {};
    for (const alias of Object.keys(recipe.settings.overrides)) {
      const ov = recipe.settings.overrides[alias];
      if (!ov) continue;
      const { baked: _prevBaked, ...rest } = ov;
      if (Object.keys(rest).length > 0) nextOverrides[alias] = rest;
    }
    if (preserveOriginalCv && plan.canPreserveOriginalCv) {
      for (const [alias, b] of Object.entries(bakedIdxMap)) {
        nextOverrides[alias] = {
          ...nextOverrides[alias],
          baked: { fileId: ids[b.idx], gain: 1, phonemes: b.phonemes },
        };
      }
    }

    const nextTargetAdapter = getLanguageAdapter(plan.targetLanguage);
    const nextName = `${archive?.name || nextTargetAdapter.defaultBankName(plan.targetFormat)}-${plan.targetFormat}`;

    const directVowelKeys = importVowels
      ? Object.values(plan.mappedVowels as Record<string, { direct: boolean; targetKey: string }>).filter(m => m.direct).map(m => m.targetKey)
      : undefined;

    onApply({
      ...recipe,
      language: plan.targetLanguage,
      format: plan.targetFormat,
      vowelSourceId: defaultVowelIdx >= 0 ? ids[defaultVowelIdx] : recipe.vowelSourceId,
      vowelSources: nextVowelSources,
      consonantSources: nextConsonantSources,
      settings: {
        ...recipe.settings,
        name: nextName,
        targetHz: matchPitch && plan.suggestedTargetHz ? plan.suggestedTargetHz : recipe.settings.targetHz,
        consonantSourceMode: importConsonants ? consonantMode : recipe.settings.consonantSourceMode,
        consonantPreserveLevel: importConsonants ? true : undefined,
        directVowelKeys: directVowelKeys && directVowelKeys.length > 0 ? directVowelKeys : undefined,
        // Preserve-CV mode works cleanest when synthesized VC/VV stay close to the raw material timbre.
        level: preserveOriginalCv && plan.canPreserveOriginalCv ? Math.min(recipe.settings.level, 2) : recipe.settings.level,
        overrides: nextOverrides,
      },
    });
    onClose();
  };

  const targetAdapter = getLanguageAdapter(targetLanguage);

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-testid="easy-import-modal"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-sm"
    >
      <div
        onDragOver={e => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={e => void handleDropFiles(e)}
        className={`flex max-h-[90vh] w-full max-w-xl flex-col rounded-2xl border bg-white shadow-2xl transition-colors ${dragOver ? 'border-indigo-400 ring-2 ring-indigo-300' : 'border-slate-200'}`}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h3 className="text-base font-black text-slate-800">{t.title}</h3>
            <p className="mt-1 text-xs font-bold text-slate-500">{t.subtitle}</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600">
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 custom-scrollbar">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              data-testid="easy-import-pick-zip"
              onClick={() => zipInputRef.current?.click()}
              disabled={loading}
              className="flex items-center justify-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2.5 text-xs font-black text-indigo-700 hover:bg-indigo-100 disabled:opacity-40"
            >
              <Upload size={15} /> {t.pickZip}
            </button>
            <button
              type="button"
              data-testid="easy-import-pick-folder"
              onClick={() => folderInputRef.current?.click()}
              disabled={loading}
              className="flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-xs font-black text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              <FolderOpen size={15} /> {t.pickFolder}
            </button>
            <input
              ref={zipInputRef}
              type="file"
              accept=".zip"
              className="hidden"
              onChange={e => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void handleZipPick(f);
              }}
            />
            <input
              ref={folderInputRef}
              type="file"
              multiple
              {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
              className="hidden"
              onChange={e => {
                if (e.target.files) void handleFolderPick(e.target.files);
                e.target.value = '';
              }}
            />
          </div>
          <p className={`rounded-xl border border-dashed px-3 py-2 text-center text-[11px] font-bold transition-colors ${dragOver ? 'border-indigo-400 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-slate-50/70 text-slate-400'}`}>
            {t.dropHint}
          </p>

          {(loading || extracting) && (
            <div className="flex items-center justify-center gap-2 rounded-xl bg-slate-50 py-6 text-xs font-bold text-slate-500">
              <Loader2 size={16} className="animate-spin" /> {t.loading}
              {decodeProgress && <span className="font-mono text-[11px] text-indigo-600">({decodeProgress[0]}/{decodeProgress[1]})</span>}
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700">
              {error}
            </div>
          )}

          {extracted && plan && !loading && (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-black text-slate-700">
                    {t.detected}: {archive?.name} ({t.languages[extracted.sourceLanguage]})
                  </span>
                  <span className="font-mono text-[11px] font-bold text-slate-500">
                    WAV {extracted.totalWavCount} · oto {extracted.totalOtoCount}
                    {extracted.medianF0 ? ` · ~${extracted.medianF0.toFixed(0)} Hz` : ''}
                  </span>
                </div>
                {extracted.folders.length > 1 && (
                  <label className="mt-2 flex items-center gap-2">
                    <span className="text-[11px] font-black text-slate-500">{t.subbank}</span>
                    <select
                      value={selectedFolder}
                      onChange={e => setSelectedFolder(e.target.value)}
                      className="flex-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-bold text-slate-700"
                    >
                      {extracted.folders.map(f => <option key={f} value={f}>{f || t.rootFolder}</option>)}
                    </select>
                  </label>
                )}
              </div>

              <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
                <span className="text-[11px] font-black text-slate-500">{t.sourceOptions}</span>
                <label className="flex items-center gap-2 text-xs font-bold text-slate-700">
                  <input type="checkbox" checked={importVowels} onChange={e => setImportVowels(e.target.checked)} />
                  {t.importVowels} ({Object.keys(extracted.vowels).length})
                </label>
                <label className="flex items-center gap-2 text-xs font-bold text-slate-700">
                  <input type="checkbox" checked={importConsonants} onChange={e => setImportConsonants(e.target.checked)} />
                  {t.importConsonants} ({Object.keys(extracted.consonants).length})
                </label>
                {importConsonants && (
                  <div className="space-y-1 pt-1">
                    <span className="text-[10px] font-black text-slate-500">{t.consonantMode}</span>
                    <div className="grid grid-cols-2 rounded-lg border border-slate-200 bg-slate-100 p-1">
                      {(['texture', 'clip'] as const).map(m => (
                        <button
                          key={m}
                          type="button"
                          data-testid={`easy-import-cons-mode-${m}`}
                          aria-pressed={consonantMode === m}
                          onClick={() => setConsonantMode(m)}
                          className={`rounded-md py-1 text-[11px] font-black ${consonantMode === m ? 'bg-white text-sky-700 shadow-sm' : 'text-slate-500'}`}
                        >
                          {m === 'texture' ? t.modeTexture : t.modeClip}
                        </button>
                      ))}
                    </div>
                    <p className="text-[10px] font-bold leading-snug text-slate-400">{t.modeHint}</p>
                  </div>
                )}
              </div>

              <div className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3">
                <span className="text-[11px] font-black text-slate-500">{t.targetSection}</span>
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-[10px] font-black text-slate-500">{t.targetLang}</span>
                    <select
                      data-testid="easy-import-target-lang"
                      value={targetLanguage}
                      onChange={e => {
                        const l = e.target.value as VoicebankLanguageId;
                        setTargetLanguage(l);
                        setTargetFormat(getLanguageAdapter(l).resolveFormat(targetFormat));
                      }}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-bold text-slate-800"
                    >
                      {VOICEBANK_LANGUAGE_IDS.map(l => <option key={l} value={l}>{t.languages[l]}</option>)}
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] font-black text-slate-500">{t.targetFormat}</span>
                    <select
                      data-testid="easy-import-target-format"
                      value={targetAdapter.resolveFormat(targetFormat)}
                      onChange={e => setTargetFormat(e.target.value as EasyFormatId)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-bold text-slate-800"
                    >
                      {targetAdapter.supportedFormats.map(f => <option key={f} value={f}>{t.formats[f]}</option>)}
                    </select>
                  </label>
                </div>

                <p className="text-[11px] font-bold text-indigo-700">
                  {t.summary(
                    importVowels ? Object.keys(plan.mappedVowels).length : 0,
                    importConsonants ? Object.keys(plan.mappedConsonants).length : 0,
                    importConsonants ? plan.synthesizedConsonants.length : targetAdapter.consonants.length,
                  )}
                </p>

                {plan.canPreserveOriginalCv && (
                  <label className="block space-y-1 rounded-lg border border-orange-200 bg-orange-50 p-2.5">
                    <span className="flex items-center gap-2 text-xs font-black text-orange-800">
                      <input
                        data-testid="easy-import-preserve-cv"
                        type="checkbox"
                        checked={preserveOriginalCv}
                        onChange={e => setPreserveOriginalCv(e.target.checked)}
                      />
                      {t.preserveCv}{Object.keys(plan.bakedCv).length > 0 ? ` (${Object.keys(plan.bakedCv).length})` : ''}
                    </span>
                    <span className="block pl-5 text-[10px] font-bold leading-snug text-orange-700">{t.preserveCvHint}</span>
                  </label>
                )}

                {plan.suggestedTargetHz && (
                  <label className="flex items-center gap-2 text-xs font-bold text-slate-700">
                    <input type="checkbox" checked={matchPitch} onChange={e => setMatchPitch(e.target.checked)} />
                    {t.matchPitch} ({plan.suggestedTargetHz.toFixed(1)} Hz)
                  </label>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">
          <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-black text-slate-600 hover:bg-slate-50">
            {t.cancel}
          </button>
          <button
            type="button"
            data-testid="easy-import-apply"
            disabled={loading || extracting || !plan || (!importVowels && !importConsonants)}
            onClick={handleApply}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-black text-white shadow-sm hover:bg-indigo-700 disabled:bg-slate-300"
          >
            {t.apply}
          </button>
        </div>
      </div>
    </div>
  );
};

export default VoicebankImportModal;
