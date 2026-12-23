import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Download, Play, Radar, Square, Upload, X } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import type { AudioFile } from '../types';
import {
  ARCHETYPE_THEMES,
  analyzeAudioStatus,
  type AudioStatusArchetypeKey,
  type AudioStatusStatKey,
} from '../utils/audioStatusAnalyzer';
import { downloadAudioStatusCardPng } from '../utils/audioStatusCard';

interface AudioStatusModalProps {
  files: AudioFile[];
  activeFileId: string | null;
  preferredSourceTag?: 'easy-vowel' | 'easy-consonant' | null;
  audioContext: AudioContext;
  onClose: () => void;
}

const STAT_ORDER: AudioStatusStatKey[] = ['power', 'brightness', 'harmonics', 'dynamics', 'grit'];

const MODAL_TEXT = {
  ko: {
    badge: 'HIDDEN',
    title: '음원 스테이터스 표시기',
    subtitle: '음원 파일을 넣으면 소리의 성질을 분석해 오각형 그래프로 보여줍니다.',
    dropHint: '음원 드래그 또는 클릭해 선택',
    uploadBtn: '파일 불러오기',
    saveCard: '카드 저장',
    savingCard: '저장 중...',
    rackLabel: '보관함 음원',
    rackEmpty: '보관함에 불러온 음원이 없습니다.',
    easyVowelTag: '간편 모드 모음',
    easyConsonantTag: '간편 모드 자음',
    play: '미리듣기',
    stop: '정지',
    noFile: '분석할 음원 파일을 선택하거나 업로드해 주세요.',
    decodeError: '오디오 파일을 읽지 못했습니다. WAV / MP3 / OGG / M4A 등의 파일을 사용해 주세요.',
    stats: {
      power: { label: '파워', desc: 'RMS 음량과 피크 에너지 기반의 전반적인 크기와 힘' },
      brightness: { label: '밝기', desc: '스펙트럼 무게중심(Centroid) 기반의 고역 선명도' },
      harmonics: { label: '배음', desc: '기본음(F0) 대비 정수배 고조파의 밀도와 풍부함' },
      dynamics: { label: '기복', desc: 'Crest Factor와 구간별 RMS 편차로 본 강약 대비' },
      grit: { label: '질감', desc: '스펙트럼 평탄도와 영교차율 기반의 숨결·허스키·거칠기' },
    } as Record<AudioStatusStatKey, { label: string; desc: string }>,
    meta: {
      duration: '길이',
      sampleRate: '샘플레이트',
      rms: 'RMS',
      peak: 'Peak',
      pitch: '추정 음정',
      centroid: '중심 주파수',
      unvoiced: '감지 안 됨',
    },
    archetypes: {
      silent: '고요한 무음 상태',
      powerhouse: '에너지가 넘치는 파워형',
      harmonicRich: '배음이 풍성한 공명형',
      brightSpark: '선명하게 뻗는 하이톤형',
      expressive: '강약 대비가 뚜렷한 표현형',
      grittyTexture: '개성 있는 질감·숨결형',
      pureTone: '단정하고 깔끔한 톤형',
      balanced: '고르게 정돈된 밸런스형',
    } as Record<AudioStatusArchetypeKey, string>,
    close: '닫기',
  },
  en: {
    badge: 'HIDDEN',
    title: 'Audio Status Meter',
    subtitle: 'Drop an audio file to visualize its sound profile on a pentagon chart.',
    dropHint: 'Drop audio here or click to browse',
    uploadBtn: 'Load file',
    saveCard: 'Save card',
    savingCard: 'Saving...',
    rackLabel: 'Library audio',
    rackEmpty: 'No audio files loaded in the rack yet.',
    easyVowelTag: 'Easy Mode vowel',
    easyConsonantTag: 'Easy Mode consonant',
    play: 'Preview',
    stop: 'Stop',
    noFile: 'Select or upload an audio file to analyze.',
    decodeError: 'Could not decode this audio file. Try WAV, MP3, OGG, or M4A.',
    stats: {
      power: { label: 'Power', desc: 'Overall loudness and energy from RMS and peak levels' },
      brightness: { label: 'Bright', desc: 'High-frequency clarity from spectral centroid' },
      harmonics: { label: 'Harmonics', desc: 'Richness of integer overtones relative to F0' },
      dynamics: { label: 'Dynamic', desc: 'Loud-to-soft contrast from crest factor and frame RMS spread' },
      grit: { label: 'Grit', desc: 'Breathiness, huskiness, or noise texture via flatness & ZCR' },
    } as Record<AudioStatusStatKey, { label: string; desc: string }>,
    meta: {
      duration: 'Duration',
      sampleRate: 'Sample Rate',
      rms: 'RMS',
      peak: 'Peak',
      pitch: 'Est. Pitch',
      centroid: 'Centroid',
      unvoiced: 'Unvoiced',
    },
    archetypes: {
      silent: 'Completely silent',
      powerhouse: 'Bold Powerhouse',
      harmonicRich: 'Harmonic-Rich Resonance',
      brightSpark: 'Crisp & Bright',
      expressive: 'Dynamic & Expressive',
      grittyTexture: 'Textured & Gritty',
      pureTone: 'Clean & Pure Tone',
      balanced: 'Well-Balanced Profile',
    } as Record<AudioStatusArchetypeKey, string>,
    close: 'Close',
  },
  ja: {
    badge: 'HIDDEN',
    title: '音源ステータス表示器',
    subtitle: '音源ファイルを入れると音の傾向を五角形グラフで表示します。',
    dropHint: 'ドロップまたはクリックして選択',
    uploadBtn: 'ファイル読込',
    saveCard: 'カード保存',
    savingCard: '保存中...',
    rackLabel: 'ラック内音源',
    rackEmpty: 'ラックに読み込まれた音源がありません。',
    easyVowelTag: 'かんたんモード母音',
    easyConsonantTag: 'かんたんモード子音',
    play: '試聴',
    stop: '停止',
    noFile: '解析する音源を選択またはアップロードしてください。',
    decodeError: '音声ファイルを読み込めませんでした。WAV / MP3 / OGG / M4A などを試してください。',
    stats: {
      power: { label: 'パワー', desc: 'RMS音量とピークから見た全体のエネルギー' },
      brightness: { label: '明るさ', desc: 'スペクトル重心に基づく高域の鮮やかさ' },
      harmonics: { label: '倍音', desc: '基音(F0)に対する整数倍の倍音の豊かさ' },
      dynamics: { label: '抑揚', desc: 'クレストファクターと区間RMS偏差による強弱差' },
      grit: { label: '質感', desc: 'スペクトル平坦度とゼロ交差率による息・ザラつき' },
    } as Record<AudioStatusStatKey, { label: string; desc: string }>,
    meta: {
      duration: '長さ',
      sampleRate: 'サンプルレート',
      rms: 'RMS',
      peak: 'Peak',
      pitch: '推定音程',
      centroid: '重心周波数',
      unvoiced: '未検出',
    },
    archetypes: {
      silent: '静かな無音状態',
      powerhouse: 'エネルギー溢れるパワー型',
      harmonicRich: '倍音が豊かな共鳴型',
      brightSpark: '抜けるようなブライト型',
      expressive: '抑揚が際立つ表現型',
      grittyTexture: '個性的な質感・ブレス型',
      pureTone: '整ったピュアトーン型',
      balanced: '均衡の取れたバランス型',
    } as Record<AudioStatusArchetypeKey, string>,
    close: '閉じる',
  },
};

const CX = 170;
const CY = 156;
const MAX_R = 98;
const RINGS = [0.2, 0.4, 0.6, 0.8, 1];

function vertexPoint(index: number, ratio: number): [number, number] {
  const angle = -Math.PI / 2 + (index * 2 * Math.PI) / 5;
  return [CX + Math.cos(angle) * MAX_R * ratio, CY + Math.sin(angle) * MAX_R * ratio];
}

function pentagonPoints(ratios: number[]): string {
  return ratios.map((r, i) => vertexPoint(i, r).map((n) => n.toFixed(2)).join(',')).join(' ');
}

const AudioStatusModal: React.FC<AudioStatusModalProps> = ({
  files,
  activeFileId,
  preferredSourceTag = null,
  audioContext,
  onClose,
}) => {
  const { language } = useLanguage();
  const text = MODAL_TEXT[language] || MODAL_TEXT.en;

  const [selectedRackId, setSelectedRackId] = useState<string>(() => {
    if (activeFileId && files.some((f) => f.id === activeFileId)) return activeFileId;
    return files[0]?.id ?? '';
  });
  const [uploadedEntry, setUploadedEntry] = useState<{ name: string; buffer: AudioBuffer } | null>(null);
  const [sourceMode, setSourceMode] = useState<'rack' | 'upload'>('rack');
  const [hoveredStat, setHoveredStat] = useState<AudioStatusStatKey | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isSavingCard, setIsSavingCard] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const playbackRef = useRef<AudioBufferSourceNode | null>(null);

  const currentTarget = useMemo(() => {
    if (sourceMode === 'upload' && uploadedEntry) return uploadedEntry;
    const rackFile = files.find((f) => f.id === selectedRackId);
    if (rackFile) return { name: rackFile.name, buffer: rackFile.buffer };
    if (uploadedEntry) return uploadedEntry;
    return null;
  }, [sourceMode, uploadedEntry, files, selectedRackId]);

  const result = useMemo(() => {
    if (!currentTarget) return null;
    return analyzeAudioStatus(currentTarget.buffer);
  }, [currentTarget]);

  const stopPreview = () => {
    if (playbackRef.current) {
      try {
        playbackRef.current.stop();
        playbackRef.current.disconnect();
      } catch {
        // Ignore already-stopped nodes.
      }
      playbackRef.current = null;
    }
    setIsPlaying(false);
  };

  useEffect(() => {
    return () => stopPreview();
  }, []);

  useEffect(() => {
    stopPreview();
  }, [currentTarget?.buffer]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleTogglePlay = async () => {
    if (isPlaying) {
      stopPreview();
      return;
    }
    if (!currentTarget) return;
    if (audioContext.state === 'suspended') {
      await audioContext.resume().catch(() => {});
    }
    const src = audioContext.createBufferSource();
    src.buffer = currentTarget.buffer;
    src.connect(audioContext.destination);
    src.onended = () => {
      if (playbackRef.current === src) {
        playbackRef.current = null;
        setIsPlaying(false);
      }
    };
    playbackRef.current = src;
    setIsPlaying(true);
    src.start();
  };

  const decodeFile = async (file: File) => {
    setErrorMsg(null);
    try {
      const arrayBuffer = await file.arrayBuffer();
      const buffer = await audioContext.decodeAudioData(arrayBuffer);
      setUploadedEntry({ name: file.name, buffer });
      setSourceMode('upload');
    } catch {
      setErrorMsg(text.decodeError);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void decodeFile(file);
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void decodeFile(file);
  };

  const handleSaveCard = async () => {
    if (!currentTarget || !result || isSavingCard) return;
    setIsSavingCard(true);
    try {
      const sourceTag =
        sourceMode === 'rack' && preferredSourceTag && selectedRackId === activeFileId
          ? (preferredSourceTag === 'easy-vowel' ? text.easyVowelTag : text.easyConsonantTag)
          : null;
      await downloadAudioStatusCardPng({
        fileName: currentTarget.name,
        title: text.title,
        archetypeLabel: text.archetypes[result.archetype],
        sourceTag,
        statLabels: {
          power: text.stats.power.label,
          brightness: text.stats.brightness.label,
          harmonics: text.stats.harmonics.label,
          dynamics: text.stats.dynamics.label,
          grit: text.stats.grit.label,
        },
        metaItems: [
          { label: text.meta.duration, value: `${result.raw.duration.toFixed(2)}s` },
          { label: text.meta.sampleRate, value: `${Math.round(result.raw.sampleRate / 100) / 10}kHz` },
          {
            label: text.meta.pitch,
            value:
              result.raw.pitchHz !== null && result.raw.noteName
                ? `${result.raw.noteName} (${Math.round(result.raw.pitchHz)}Hz)`
                : text.meta.unvoiced,
          },
          {
            label: text.meta.rms,
            value: result.raw.rmsDb <= -119 ? '-∞' : `${result.raw.rmsDb.toFixed(1)}dB`,
          },
          {
            label: text.meta.peak,
            value: result.raw.peakDb <= -119 ? '-∞' : `${result.raw.peakDb.toFixed(1)}dB`,
          },
          {
            label: text.meta.centroid,
            value: result.raw.centroidHz > 0 ? `${Math.round(result.raw.centroidHz)}Hz` : '-',
          },
        ],
        result,
      });
    } finally {
      setIsSavingCard(false);
    }
  };

  const ratios = result
    ? STAT_ORDER.map((k) => Math.max(0.04, result.scores[k] / 100))
    : [0, 0, 0, 0, 0];

  const theme = ARCHETYPE_THEMES[result?.archetype ?? 'balanced'];
  const activeDesc = hoveredStat ? text.stats[hoveredStat] : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={text.title}
      className="fixed inset-0 z-[70] bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3 bg-gradient-to-r from-indigo-50/70 via-white to-violet-50/70">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-indigo-500 text-white flex items-center justify-center shrink-0 shadow-sm">
              <Radar size={18} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-black text-slate-800 truncate">{text.title}</h2>
                <span className="px-1.5 py-0.5 rounded-md bg-indigo-100 text-indigo-600 text-[9px] font-black tracking-wider uppercase">
                  {text.badge}
                </span>
              </div>
              <p className="text-[11px] font-bold text-slate-500 leading-snug">{text.subtitle}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label={text.close}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          {/* Source picker */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              className={`cursor-pointer rounded-xl border-2 border-dashed px-3 py-2.5 flex items-center gap-2.5 transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-300 ${
                isDragging
                  ? 'border-indigo-500 bg-indigo-50'
                  : 'border-slate-200 hover:border-indigo-300 hover:bg-slate-50'
              }`}
            >
              <Upload size={16} className="text-indigo-500 shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-black text-slate-700">{text.uploadBtn}</div>
                <div className="text-[10px] font-bold text-slate-500 leading-snug">{text.dropHint}</div>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept="audio/*"
                className="hidden"
                onChange={handleFileChange}
              />
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 flex flex-col justify-center gap-1">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[10px] font-black text-slate-400 uppercase tracking-wider">
                  {text.rackLabel}
                </label>
                {sourceMode === 'rack' && preferredSourceTag && selectedRackId === activeFileId && (
                  <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-600 text-[9px] font-black">
                    {preferredSourceTag === 'easy-vowel' ? text.easyVowelTag : text.easyConsonantTag}
                  </span>
                )}
              </div>
              {files.length > 0 ? (
                <select
                  value={sourceMode === 'rack' ? selectedRackId : ''}
                  onChange={(e) => {
                    setSelectedRackId(e.target.value);
                    setSourceMode('rack');
                    setErrorMsg(null);
                  }}
                  className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-bold text-slate-700 outline-none focus:border-indigo-400"
                >
                  {sourceMode === 'upload' && <option value="" disabled>—</option>}
                  {files.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-[11px] font-bold text-slate-400">{text.rackEmpty}</span>
              )}
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-600">
              {errorMsg}
            </div>
          )}

          {/* Chart & Stats */}
          {currentTarget && result ? (
            <div className="grid grid-cols-1 md:grid-cols-[340px_1fr] gap-4 items-center">
              {/* Pentagon Radar */}
              <div className="rounded-2xl border border-slate-100 bg-slate-50/60 p-2 flex flex-col items-center">
                <svg viewBox="0 0 340 310" className="w-full max-w-[330px] h-auto select-none">
                  {/* Concentric grids */}
                  {RINGS.map((r) => (
                    <polygon
                      key={r}
                      points={pentagonPoints([r, r, r, r, r])}
                      fill={r === 1 ? '#ffffff' : 'none'}
                      stroke={r === 1 ? '#cbd5e1' : '#e2e8f0'}
                      strokeWidth={r === 1 ? 1.5 : 1}
                    />
                  ))}

                  {/* Axis lines */}
                  {STAT_ORDER.map((k, i) => {
                    const [x, y] = vertexPoint(i, 1);
                    return (
                      <line
                        key={k}
                        x1={CX}
                        y1={CY}
                        x2={x}
                        y2={y}
                        stroke="#e2e8f0"
                        strokeWidth={1}
                      />
                    );
                  })}

                  {/* Data polygon */}
                  <polygon
                    points={pentagonPoints(ratios)}
                    fill={theme.fill}
                    stroke={theme.stroke}
                    strokeWidth={2.5}
                    strokeLinejoin="round"
                    style={{ transition: 'all 260ms cubic-bezier(0.22, 1, 0.36, 1)' }}
                  />

                  {/* Data points */}
                  {STAT_ORDER.map((k, i) => {
                    const [x, y] = vertexPoint(i, ratios[i]);
                    const isHovered = hoveredStat === k;
                    return (
                      <circle
                        key={k}
                        cx={x}
                        cy={y}
                        r={isHovered ? 6 : 4.2}
                        fill={isHovered ? theme.strokeDark : theme.stroke}
                        stroke="#ffffff"
                        strokeWidth={2}
                        className="cursor-pointer"
                        style={{ transition: 'all 220ms ease' }}
                        onMouseEnter={() => setHoveredStat(k)}
                        onMouseLeave={() => setHoveredStat(null)}
                      />
                    );
                  })}

                  {/* Vertex labels */}
                  {STAT_ORDER.map((k, i) => {
                    const [lx, ly] = vertexPoint(i, 1.24);
                    const score = result.scores[k];
                    const isHovered = hoveredStat === k;
                    return (
                      <g
                        key={k}
                        className="cursor-pointer"
                        onMouseEnter={() => setHoveredStat(k)}
                        onMouseLeave={() => setHoveredStat(null)}
                      >
                        <text
                          x={lx}
                          y={ly - 4}
                          textAnchor="middle"
                          dominantBaseline="middle"
                          fontSize="12"
                          fontWeight="800"
                          fill={isHovered ? theme.text : '#334155'}
                        >
                          {text.stats[k].label}
                        </text>
                        <text
                          x={lx}
                          y={ly + 12}
                          textAnchor="middle"
                          dominantBaseline="middle"
                          fontSize="11"
                          fontWeight="900"
                          fill={theme.stroke}
                        >
                          {score}
                        </text>
                      </g>
                    );
                  })}
                </svg>

                <div className="w-full px-3 pb-1 text-center min-h-[34px] flex items-center justify-center">
                  {activeDesc ? (
                    <span className="text-[11px] font-bold leading-snug" style={{ color: theme.text }}>
                      {activeDesc.label}: {activeDesc.desc}
                    </span>
                  ) : (
                    <span
                      className="text-[11px] font-black px-2.5 py-0.5 rounded-full"
                      style={{ backgroundColor: theme.softBg, color: theme.text }}
                    >
                      {text.archetypes[result.archetype]}
                    </span>
                  )}
                </div>
              </div>

              {/* Right Column: File + Stat Bars + Meta */}
              <div className="space-y-3.5 min-w-0">
                <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2 bg-white">
                  <div className="flex items-center gap-2 min-w-0">
                    <AudioLines size={15} className="text-indigo-500 shrink-0" />
                    <span className="text-xs font-black text-slate-700 truncate">{currentTarget.name}</span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={handleSaveCard}
                      disabled={isSavingCard}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-black flex items-center gap-1 border border-slate-200 bg-slate-50 text-slate-700 hover:bg-indigo-50 hover:border-indigo-200 hover:text-indigo-600 disabled:opacity-50 transition-colors"
                    >
                      <Download size={11} />
                      {isSavingCard ? text.savingCard : text.saveCard}
                    </button>
                    <button
                      onClick={handleTogglePlay}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-black flex items-center gap-1 shrink-0 transition-colors ${
                        isPlaying
                          ? 'bg-rose-500 text-white hover:bg-rose-600'
                          : 'bg-indigo-500 text-white hover:bg-indigo-600'
                      }`}
                    >
                      {isPlaying ? <Square size={11} /> : <Play size={11} />}
                      {isPlaying ? text.stop : text.play}
                    </button>
                  </div>
                </div>

                {/* Stat bars */}
                <div className="space-y-2">
                  {STAT_ORDER.map((k) => {
                    const value = result.scores[k];
                    const isHovered = hoveredStat === k;
                    return (
                      <div
                        key={k}
                        onMouseEnter={() => setHoveredStat(k)}
                        onMouseLeave={() => setHoveredStat(null)}
                        className="rounded-lg px-2 py-1 transition-colors cursor-default"
                        style={isHovered ? { backgroundColor: theme.softBg } : undefined}
                      >
                        <div className="flex items-center justify-between text-xs mb-1">
                          <span className="font-black text-slate-700">{text.stats[k].label}</span>
                          <span className="font-black tabular-nums" style={{ color: theme.stroke }}>{value}</span>
                        </div>
                        <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${value}%`,
                              backgroundImage: `linear-gradient(to right, ${theme.barStart}, ${theme.barEnd})`,
                              transition: 'width 280ms cubic-bezier(0.22, 1, 0.36, 1), background-image 260ms ease',
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Metadata grid */}
                <div className="grid grid-cols-3 gap-2 pt-1">
                  {[
                    { label: text.meta.duration, value: `${result.raw.duration.toFixed(2)}s` },
                    { label: text.meta.sampleRate, value: `${Math.round(result.raw.sampleRate / 100) / 10}kHz` },
                    {
                      label: text.meta.pitch,
                      value:
                        result.raw.pitchHz !== null && result.raw.noteName
                          ? `${result.raw.noteName} (${Math.round(result.raw.pitchHz)}Hz)`
                          : text.meta.unvoiced,
                    },
                    {
                      label: text.meta.rms,
                      value: result.raw.rmsDb <= -119 ? '-∞' : `${result.raw.rmsDb.toFixed(1)}dB`,
                    },
                    {
                      label: text.meta.peak,
                      value: result.raw.peakDb <= -119 ? '-∞' : `${result.raw.peakDb.toFixed(1)}dB`,
                    },
                    {
                      label: text.meta.centroid,
                      value: result.raw.centroidHz > 0 ? `${Math.round(result.raw.centroidHz)}Hz` : '-',
                    },
                  ].map((item) => (
                    <div key={item.label} className="rounded-lg bg-slate-50 border border-slate-100 px-2 py-1.5">
                      <div className="text-[9px] font-black text-slate-400 uppercase">{item.label}</div>
                      <div className="text-[11px] font-black text-slate-700 truncate tabular-nums">{item.value}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50/50 py-14 text-center">
              <Radar size={32} className="mx-auto text-slate-300 mb-2" />
              <p className="text-xs font-bold text-slate-400">{text.noFile}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default AudioStatusModal;
