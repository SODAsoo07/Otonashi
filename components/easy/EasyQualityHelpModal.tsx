import React, { useEffect } from 'react';
import { CheckCircle2, HelpCircle, Music, Sliders, Sparkles, Volume2, X } from 'lucide-react';
import { useLanguage } from '../../contexts/LanguageContext';

interface EasyQualityHelpModalProps {
  onClose: () => void;
}

interface GuideStep {
  title: string;
  body: string[];
  icon: 'music' | 'sliders' | 'sparkles' | 'check' | 'volume';
}

const GUIDE_TEXT: Record<'ko' | 'en' | 'ja', {
  title: string;
  subtitle: string;
  close: string;
  footerTip: string;
  steps: GuideStep[];
}> = {
  ko: {
    title: '음원 품질 확인 가이드',
    subtitle: '새로 만들거나 기존 음원에서 확장한 보이스뱅크를 내보내기 전에 아래 5가지를 차례대로 확인해 보세요.',
    close: '확인',
    footerTip: '간편 모드 안에서 언제든 ? 아이콘을 눌러 이 안내를 다시 볼 수 있습니다.',
    steps: [
      {
        icon: 'music',
        title: '1. 테스트 노래로 전체 분위기와 음량 균형 듣기',
        body: [
          '낱글자만 눌러 들을 때는 괜찮아 보여도, 실제 멜로디로 이어 부르면 이음새나 음색 변화가 어색하게 드러날 수 있습니다.',
          '화면 가운데의 「테스트 노래 미리부르기」(반짝반짝 작은 별)를 눌러 음높이 변화, 글자 연결, 소리 크기가 자연스러운지 먼저 들어보세요.',
        ],
      },
      {
        icon: 'sliders',
        title: '2. 0~5단계 밸런스 슬라이더로 개성과 발음 맞추기',
        body: [
          '오른쪽의 「개성 ↔ 발음 명료도 밸런스」 슬라이더로 모음·소재·자음 설정을 한 번에 조절할 수 있습니다.',
          '0단계(원본 직통)는 인공 성대 펄스·Klatt 합성을 완전히 끄고 원본 음원 파형을 그대로 살려 기존 UTAU 음원 확장에 가장 추천합니다. 1~2단계는 원래 소재 질감 우선, 3단계는 기본 균형, 4~5단계는 또렷한 가사 명료도 우선입니다.',
          '원하는 단계를 고른 뒤 아래 개별 슬라이더로 미세 조정하거나, 특정 모음만 성도 탭에서 혀·입술 그래픽을 끌어 다듬을 수 있습니다.',
        ],
      },
      {
        icon: 'sparkles',
        title: '3. 기존 음원 확장 시 자음 방식·원본 CV 보존 비교하기',
        body: [
          '오른쪽 자음 설정 카드(또는 「자음별 개별 소스」)에서 파일을 다시 불러오지 않고도 「질감 재사용」(깔끔한 재합성)과 「원본 클립 접합」(원본 자음 파형 직접 연결)을 언제든 바꿔 가며 테스트 노래로 비교할 수 있습니다.',
          '불러오기 시 「원본 CV 보존 모드」를 켜 두면, 같은 언어 확장에서는 기존 단독음을 그대로 유지하고, 다른 언어로 확장할 때도 겹치는 CV 음절(예: 일본어 か → 영어 k aa / 한국어 가)의 원본 발음을 통째로 재사용해 원음 정체성이 더 잘 살아납니다.',
        ],
      },
      {
        icon: 'check',
        title: '4. 음고·루프·구간 다듬기와 음원 점검 확인하기',
        body: [
          '오른쪽 위 「음원 점검」에 「문제 없음」이 뜨면 내보낼 준비가 끝난 것입니다. 경고나 오류가 있으면 항목을 눌러 해당 글자를 확인하거나, 「녹음 줄」에서 「문제 있는 줄만」을 켜고 주사위 버튼(다시 뽑기)으로 그 줄만 다시 생성해 보세요.',
          '모음에서 반복 울림이나 끊김이 느껴지면 「모음 늘리는 방식」(반복 루프 ↔ 통째로 늘리기)을 바꿔 보거나, 각 소스 옆 가위 아이콘(구간 수동 선택)으로 안정된 구간을 길게 지정해 보세요.',
          '여러 모음의 음높이가 한꺼번에 어긋난다면 「모음별 개별 소스」의 「원본 음고 일괄 설정」으로 한 번에 맞출 수 있습니다.',
        ],
      },
      {
        icon: 'volume',
        title: '5. ZIP 내보내기 후 OpenUtau에서 최종 확인하기',
        body: [
          'ZIP을 OpenUtau에 불러와 짧은 멜로디를 재생해 보면 실제 가창 시의 발음과 이음새를 확실히 확인할 수 있습니다.',
          '언어별 추천 포네마이저: 일본어(JA CVVC / JA VCV) · 한국어(KO CV / KO CVVC / KO C+V) · 영어(EN ARPAsing / EN C+V).',
        ],
      },
    ],
  },
  en: {
    title: 'Voicebank Quality Guide',
    subtitle: 'Before exporting a new or expanded voicebank, run through these 5 quick checks.',
    close: 'Got it',
    footerTip: 'Click the ? icon in Easy Mode anytime to reopen this guide.',
    steps: [
      {
        icon: 'music',
        title: '1. Listen to overall tone and loudness with the test song',
        body: [
          'Single syllables can sound fine on their own while still revealing uneven joins or timbre shifts in a real melody.',
          'Press "Sing test phrase" (Twinkle, Twinkle, Little Star) at the top of the grid to check pitch motion, transitions, and level balance right away.',
        ],
      },
      {
        icon: 'sliders',
        title: '2. Dial in Character vs. Clarity with the 0-5 slider',
        body: [
          'Use "Character <-> Clarity balance" on the right to adjust vowel strength, material strength, consonant length, and consonant strength together.',
          'Step 0 (Raw direct) turns off synthetic glottal pulses and Klatt cascades completely to preserve raw original WAVs — ideal for expanding existing UTAU banks. Steps 1-2 favor raw texture, step 3 is balanced, and steps 4-5 maximize pronunciation clarity.',
          'After picking a step, fine-tune individual sliders below or drag the tongue and lips in the Vocal Tract tab to reshape specific vowels.',
        ],
      },
      {
        icon: 'sparkles',
        title: '3. Compare consonant mode & original CV preservation (for imports)',
        body: [
          'In the right-hand consonant panel (or "Per-consonant sources"), switch anytime without re-importing between "Texture (Klatt)" (clean resynthesis) and "Direct clip" (splicing the original consonant audio directly), and compare both on the test song.',
          'Enabling "Preserve original CV mode" on import keeps standalone CVs verbatim for same-language expansions, and also reuses overlapping CV syllable onsets/transitions across languages (e.g. Japanese か -> English k aa / Korean 가).',
        ],
      },
      {
        icon: 'check',
        title: '4. Refine pitch, loop/range, and resolve Voicebank Check items',
        body: [
          'When "Voicebank check" on the top right says "No problems", your bank is ready to export. If warnings or errors appear, click an issue to jump to that syllable, or enable "Problem lines only" under Recording lines and re-roll just those lines.',
          'If a vowel sounds buzzy or choppy, switch "Vowel length from" (Loop <-> Stretch whole sound) or click the scissors icon next to any source to manually pick a longer steady range on the waveform.',
          'If multiple per-vowel sources are off-pitch, use "Set pitch for all vowels" inside "Per-vowel sources" to align them all at once.',
        ],
      },
      {
        icon: 'volume',
        title: '5. Final playback check in OpenUtau',
        body: [
          'Export the ZIP and test a short melody in OpenUtau to verify pronunciation and transitions in real singing.',
          'Recommended phonemizers: Japanese (JA CVVC / JA VCV), Korean (KO CV / KO CVVC / KO C+V), English (EN ARPAsing / EN C+V).',
        ],
      },
    ],
  },
  ja: {
    title: '音源の品質チェックガイド',
    subtitle: '作成・拡張した音源を書き出す前に、次の 5 つを順番に確認してみてください。',
    close: '閉じる',
    footerTip: '簡単モード上部の ? アイコンからいつでもこのガイドを開けます。',
    steps: [
      {
        icon: 'music',
        title: '1. まずテスト歌唱で全体の雰囲気と音量バランスを聴く',
        body: [
          '1音ずつ試聴すると問題なくても、実際にメロディで歌わせるとつなぎ目や音色変化の違和感が出ることがあります。',
          '中央上部の「テスト歌唱を試聴」(きらきら星) を押して、音程の動き・つながり・音量のそろい具合を最初に確認しましょう。',
        ],
      },
      {
        icon: 'sliders',
        title: '2. 0〜5段階スライダーで個性と発音のバランスを調整する',
        body: [
          '右側の「個性 ↔ 発音明瞭度バランス」で、母音・素材・子音の4項目をまとめて調整できます。',
          '0 (原音直通) は人工声帯パルスと Klatt 合成を完全にオフにして原音波形をそのまま活かすため、既存 UTAU 音源の拡張に最適です。1〜2は素材の質感優先、3は標準バランス、4〜5は歌詞の明瞭さ優先です。',
          '好みの段階を選んだあと、下の個別スライダーで微調整したり、声道タブで舌・唇のグラフィックをドラッグして母音を整えたりできます。',
        ],
      },
      {
        icon: 'sparkles',
        title: '3. 既存音源の拡張時は子音方式・元 CV 保持を聴き比べる',
        body: [
          '右側の子音パネル (または「子音別ソース」) から、再読み込みせずにいつでも「質感再利用」(自然な再合成) と「元クリップ接合」(元子音波形の直接接続) を切り替えてテスト歌唱で比較できます。',
          '読み込み時に「元 CV 保持モード」をオンにすると、同言語拡張では既存単独音をそのまま保持し、他言語拡張でも重なる CV 音節 (例: 日本語 か → 英語 k aa / 韓国語 가) の元発音をそのまま再利用できます。',
        ],
      },
      {
        icon: 'check',
        title: '4. 音高・ループ・区間の調整と音源チェックを確認する',
        body: [
          '右上の「音源チェック」が「問題なし」になっていれば書き出し準備完了です。警告やエラーがある場合は項目をクリックして確認するか、「録音行」で「問題のある行のみ」にチェックを入れてサイコロボタン(引き直し)でその行だけ作り直してみてください。',
          '母音に繰り返しの響きや途切れを感じるときは、「母音の伸ばし方」(ループ ↔ 丸ごと伸ばす) を切り替えるか、各ソース横のハサミアイコン (区間を手動選択) で安定した区間を長めに指定してください。',
          '複数の母音で音高がまとめてずれるときは、「母音別ソース」内の「母音音高を一括設定」で一度にそろえられます。',
        ],
      },
      {
        icon: 'volume',
        title: '5. ZIP 書き出し後に OpenUtau で最終確認する',
        body: [
          '書き出した ZIP を OpenUtau に読み込み、短いメロディを再生して実際の歌い心地とつなぎ目を確認しましょう。',
          '推奨フォネマイザー: 日本語 (JA CVVC / JA VCV) ・ 韓国語 (KO CV / KO CVVC / KO C+V) ・ 英語 (EN ARPAsing / EN C+V)。',
        ],
      },
    ],
  },
};

function StepIcon({ kind }: { kind: GuideStep['icon'] }) {
  switch (kind) {
    case 'music':
      return <Music size={15} className="text-indigo-600" />;
    case 'sliders':
      return <Sliders size={15} className="text-sky-600" />;
    case 'sparkles':
      return <Sparkles size={15} className="text-violet-600" />;
    case 'check':
      return <CheckCircle2 size={15} className="text-emerald-600" />;
    case 'volume':
      return <Volume2 size={15} className="text-amber-600" />;
  }
}

const EasyQualityHelpModal: React.FC<EasyQualityHelpModalProps> = ({ onClose }) => {
  const { language } = useLanguage();
  const t = GUIDE_TEXT[language];

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      data-testid="easy-quality-help-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-4">
          <div className="space-y-1">
            <h3 className="flex items-center gap-2 text-base font-black text-slate-800">
              <HelpCircle size={18} className="text-indigo-500" />
              {t.title}
            </h3>
            <p className="text-xs font-bold leading-relaxed text-slate-500">{t.subtitle}</p>
          </div>
          <button
            type="button"
            data-testid="easy-quality-help-close-x"
            onClick={onClose}
            aria-label={t.close}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4 custom-scrollbar">
          {t.steps.map((step, idx) => (
            <div key={idx} className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
              <div className="flex items-center gap-2 text-xs font-black text-slate-800">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-white shadow-sm">
                  <StepIcon kind={step.icon} />
                </span>
                <span>{step.title}</span>
              </div>
              <div className="mt-2 space-y-1.5 pl-8">
                {step.body.map((line, k) => (
                  <p key={k} className="text-[11px] font-bold leading-relaxed text-slate-600">{line}</p>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <p className="text-[10px] font-bold text-slate-400">{t.footerTip}</p>
          <button
            type="button"
            data-testid="easy-quality-help-close"
            onClick={onClose}
            className="shrink-0 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-black text-white shadow-sm hover:bg-indigo-700"
          >
            {t.close}
          </button>
        </div>
      </div>
    </div>
  );
};

export default EasyQualityHelpModal;
