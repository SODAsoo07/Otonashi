import React, { useEffect, useRef, useState } from 'react';
import { Image as ImageIcon, Music2, Trash2, Upload } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';

export interface VoicebankIconAsset {
  filename: string;
  bytes: Uint8Array;
  previewUrl: string;
}

interface EasyVoicebankPackageCardProps {
  icon: VoicebankIconAsset | null;
  onIconChange: (icon: VoicebankIconAsset | null) => void;
  includeSampleWav: boolean;
  onIncludeSampleWavChange: (include: boolean) => void;
  otoOverrideCount: number;
  onClearOtoOverrides: () => void;
}

const TEXT = {
  ko: {
    title: '배포 패키징 (아이콘 · 샘플 음성)',
    iconLabel: '캐릭터 아이콘 (100×100 PNG)',
    iconPick: '이미지 선택',
    iconRemove: '제거',
    iconHint: '업로드한 이미지를 정사각형 100×100 icon.png로 자동 변환해 character.txt / .yaml에 연결합니다.',
    sampleLabel: 'sample.wav 자동 포함',
    sampleHint: '테스트 노래 미리부르기 구문을 44.1kHz WAV로 자동 렌더해 character.txt / .yaml에 연결합니다.',
    otoOverrides: (n: number) => `oto.ini 미세 조정 ${n}건 적용 중`,
    clearOtoOverrides: '초기화',
  },
  en: {
    title: 'Release Package (Icon · Sample)',
    iconLabel: 'Singer Icon (100×100 PNG)',
    iconPick: 'Choose image',
    iconRemove: 'Remove',
    iconHint: 'Center-crops and resizes to 100×100 icon.png and links it in character.txt / .yaml.',
    sampleLabel: 'Auto-include sample.wav',
    sampleHint: 'Renders the active test phrase as 44.1 kHz sample.wav and links it in character.txt / .yaml.',
    otoOverrides: (n: number) => `${n} oto.ini fine-tune edit(s) pending`,
    clearOtoOverrides: 'Reset',
  },
  ja: {
    title: '配布パッケージ (アイコン・サンプル)',
    iconLabel: 'キャラクターアイコン (100×100 PNG)',
    iconPick: '画像を選択',
    iconRemove: '削除',
    iconHint: '画像を中央トリミングして 100×100 の icon.png に変換し、character.txt / .yaml に自動登録します。',
    sampleLabel: 'sample.wav を自動同梱',
    sampleHint: '試聴フレーズを 44.1kHz WAV で書き出し、character.txt / .yaml に自動登録します。',
    otoOverrides: (n: number) => `oto.ini 微調整 ${n} 件を適用中`,
    clearOtoOverrides: 'リセット',
  },
} as const;

async function convertImageToIconPng(file: File): Promise<VoicebankIconAsset> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to load image'));
      el.src = objectUrl;
    });

    const size = 100;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');

    const minSide = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
    const sx = Math.max(0, ((img.naturalWidth || img.width) - minSide) / 2);
    const sy = Math.max(0, ((img.naturalHeight || img.height) - minSide) / 2);
    ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('Failed to encode icon.png');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const previewUrl = URL.createObjectURL(blob);
    return { filename: 'icon.png', bytes, previewUrl };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export const EasyVoicebankPackageCard: React.FC<EasyVoicebankPackageCardProps> = ({
  icon,
  onIconChange,
  includeSampleWav,
  onIncludeSampleWavChange,
  otoOverrideCount,
  onClearOtoOverrides,
}) => {
  const { language } = useLanguage();
  const t = TEXT[language];
  const fileRef = useRef<HTMLInputElement>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const prevUrlRef = useRef<string | null>(null);
  useEffect(() => {
    if (prevUrlRef.current && prevUrlRef.current !== icon?.previewUrl) {
      URL.revokeObjectURL(prevUrlRef.current);
    }
    prevUrlRef.current = icon?.previewUrl ?? null;
  }, [icon?.previewUrl]);

  useEffect(() => {
    return () => {
      if (prevUrlRef.current) URL.revokeObjectURL(prevUrlRef.current);
    };
  }, []);

  const handleFile = async (file: File) => {
    setErrorMsg(null);
    try {
      const converted = await convertImageToIconPng(file);
      onIconChange(converted);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div data-testid="easy-package-card" className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex items-center gap-1.5 text-[11px] font-black text-slate-600">
        <ImageIcon size={13} className="text-indigo-500" />
        <span>{t.title}</span>
      </div>

      <div className="flex items-center gap-2.5">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
          {icon ? (
            <img src={icon.previewUrl} alt="Voicebank icon" className="h-full w-full object-cover" />
          ) : (
            <ImageIcon size={18} className="text-slate-300" />
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="easy-package-icon-pick"
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[10px] font-black text-indigo-700 hover:bg-indigo-100"
            >
              <Upload size={11} /> {t.iconPick}
            </button>
            {icon && (
              <button
                type="button"
                data-testid="easy-package-icon-remove"
                onClick={() => onIconChange(null)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[10px] font-black text-slate-500 hover:bg-rose-50 hover:text-rose-600"
              >
                <Trash2 size={11} /> {t.iconRemove}
              </button>
            )}
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={e => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void handleFile(f);
              }}
            />
          </div>
          <p className="text-[10px] font-bold leading-snug text-slate-400">{t.iconHint}</p>
        </div>
      </div>

      {errorMsg && <p className="text-[10px] font-bold text-rose-600">{errorMsg}</p>}

      <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-100 bg-slate-50/70 px-2.5 py-2">
        <input
          type="checkbox"
          data-testid="easy-package-sample-toggle"
          checked={includeSampleWav}
          onChange={e => onIncludeSampleWavChange(e.target.checked)}
          className="mt-0.5 accent-indigo-600"
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1 text-[11px] font-black text-slate-700">
            <Music2 size={12} className="text-indigo-500" /> {t.sampleLabel}
          </span>
          <span className="block text-[10px] font-bold leading-snug text-slate-400">{t.sampleHint}</span>
        </span>
      </label>

      {otoOverrideCount > 0 && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[10px] font-bold text-amber-800">
          <span>{t.otoOverrides(otoOverrideCount)}</span>
          <button
            type="button"
            onClick={onClearOtoOverrides}
            className="rounded border border-amber-300 bg-white px-2 py-0.5 text-[10px] font-black text-amber-700 hover:bg-amber-100"
          >
            {t.clearOtoOverrides}
          </button>
        </div>
      )}
    </div>
  );
};

export default EasyVoicebankPackageCard;
