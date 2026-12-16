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
    subtitle: '새로 만들거나 기존 음원에서 확장한 보이스뱅크를 내보내기 전에 아래 5가지만 차례대로 확인해 보세요.',
    close: '확인',
    footerTip: '간편 모드 안에서 언제든 ? 아이콘을 눌러 이 안내를 다시 볼 수 있습니다.',
    steps: [
      {
        icon: 'music',
        title: '1. 테스트 노래로 먼저 전체 분위기 듣기',
        body: [
          '낱글자만 눌러 들을 때는 괜찮아 보여도, 실제로 멜로디를 이어 부르면 어색한 부분이 드러날 수 있습니다.',
          '화면 가운데의 「테스트 노래 미리부르기」(반짝반짝 작은 별)를 눌러 음높이 변화와 글자 연결이 자연스러운지 먼저 들어보세요.',
        ],
      },
      {
        icon: 'sliders',
        title: '2. 5단계 슬라이더로 개성과 발음 균형 맞추기',
        body: [
          '오른쪽의 「개성 ↔ 발음 명료도 밸런스」 슬라이더로 모음·소재·자음 설정을 한 번에 조절할 수 있습니다.',
          '1~2단계는 원래 소리(무타우 소재)의 독특한 질감을 최대한 살리고, 3단계는 기본 균형, 4~5단계는 가사가 또렷하게 들리도록 다듬습니다.',
          '마음에 드는 단계를 고른 뒤, 필요하면 아래 개별 슬라이더로 미세하게 손볼 수 있습니다.',
        ],
      },
      {
        icon: 'sparkles',
        title: '3. 기존 음원을 확장했다면 자음 방식·원본 보존 비교하기',
        body: [
          '오른쪽 자음 설정 카드(또는 「자음별 개별 소스」)의 자음 적용 방식은 두 가지입니다. 「질감 재사용」은 원래 소리 질감으로 새 자음을 깔끔하게 합성하고, 「원본 클립 접합」은 원본 음원의 자음 파형을 그대로 붙여 원음 느낌을 더 살립니다. 파일을 다시 불러오지 않고도 언제든 바꿔 가며 테스트 노래로 비교해 보세요.',
          '같은 언어의 단독음을 CVVC로 확장할 때 「원본 CV 보존」을 켜 두면, 기존 단독음은 건드리지 않고 부족한 연결음만 새로 만들어 붙입니다.',
        ],
      },
      {
        icon: 'check',
        title: '4. 음원 점검에서 문제 있는 부분만 골라 고치기',
        body: [
          '오른쪽 위 「음원 점검」에 「문제 없음」이 뜨면 내보낼 준비가 끝난 것입니다.',
          '경고나 오류가 있다면 항목을 눌러 해당 글자를 바로 들어보거나, 「녹음 줄」에서 「문제 있는 줄만」을 켜고 주사위 버튼(다시 뽑기)으로 그 줄만 다시 만들어 보세요.',
          '특정 모음만 음높이가 어긋난다면 「모음별 개별 소스」에서 감지된 음고를 확인하고 올바른 음을 직접 골라 줄 수 있습니다.',
        ],
      },
      {
        icon: 'volume',
        title: '5. ZIP 내보내기 후 OpenUtau에서 최종 확인하기',
        body: [
          'ZIP을 OpenUtau에 불러와 짧은 멜로디를 한 번 재생해 보면 실제 사용 시의 발음과 이음새를 확실히 확인할 수 있습니다.',
          '언어별 추천 포네마이저: 일본어(JA CVVC / JA VCV) · 한국어(KO CV / KO CVVC) · 영어(EN ARPAsing).',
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
        title: '1. Listen to the test song first',
        body: [
          'Single syllables can sound fine on their own while still sounding uneven in a real melody.',
          'Press "Sing test phrase" (Twinkle, Twinkle, Little Star) at the top of the grid to hear pitch movement and syllable flow right away.',
        ],
      },
      {
        icon: 'sliders',
        title: '2. Dial in Character vs. Clarity with the 5-step slider',
        body: [
          'Use "Character <-> Clarity balance" on the right to adjust vowel strength, material strength, consonant length, and consonant strength together.',
          'Steps 1-2 keep more of the raw inanimate texture, step 3 is balanced, and steps 4-5 make lyrics crisper and easier to understand.',
          'You can still fine-tune any individual slider below afterward.',
        ],
      },
      {
        icon: 'sparkles',
        title: '3. Compare consonant mode & original CV preservation (for imports)',
        body: [
          'In the right-hand consonant panel (or "Per-consonant sources"), you can switch anytime without re-importing: "Texture (Klatt)" reshapes clean consonants from your source texture, while "Direct clip" splices the original consonant audio directly. Compare both with the test song.',
          'When expanding a standalone CV bank to CVVC in the same language, enabling "Preserve original CV" keeps your original CV samples intact and only generates the missing transition lines.',
        ],
      },
      {
        icon: 'check',
        title: '4. Fix only the flagged items in Voicebank Check',
        body: [
          'When "Voicebank check" on the top right says "No problems", your bank is ready to export.',
          'If warnings or errors appear, click an issue to jump to that syllable, or check "Problem lines only" under Recording lines and re-roll just those lines.',
          'If a specific vowel sounds off-pitch, open "Per-vowel sources" and pick its true pitch manually.',
        ],
      },
      {
        icon: 'volume',
        title: '5. Final playback check in OpenUtau',
        body: [
          'Export the ZIP and test a short melody in OpenUtau to verify transitions in real singing.',
          'Recommended phonemizers: Japanese (JA CVVC / JA VCV), Korean (KO CV / KO CVVC), English (EN ARPAsing).',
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
        title: '1. まずテスト歌唱で全体の雰囲気を聴く',
        body: [
          '1音ずつ試聴すると問題なくても、実際にメロディで歌わせると違和感が出ることがあります。',
          '中央上部の「テスト歌唱を試聴」(きらきら星) を押して、音程の動きや音節のつながりを最初に確認しましょう。',
        ],
      },
      {
        icon: 'sliders',
        title: '2. 5段階スライダーで個性と発音のバランスを調整する',
        body: [
          '右側の「個性 ↔ 発音明瞭度バランス」で、母音・素材・子音の4項目をまとめて調整できます。',
          '1〜2は元の素材ならではの質感を優先、3は標準バランス、4〜5は歌詞がはっきり聴こえるように整えます。',
          '気に入った段階を選んだあと、下の個別スライダーで微調整することもできます。',
        ],
      },
      {
        icon: 'sparkles',
        title: '3. 既存音源を拡張した場合は子音方式・元CV保持を見比べる',
        body: [
          '右側の子音パネル (または「子音別ソース」) から、再読み込みせずにいつでも切り替えられます。「質感再利用」は素材の質感で自然な子音を新しく合成し、「元クリップ接合」は元音源の子音波形をそのままつなぎます。テスト歌唱で聴き比べて選んでください。',
          '同じ言語の単独音を CVVC に拡張するとき「元の単独音をそのまま保持」をオンにすると、既存の単独音を変えずに足りない接続音だけを追加できます。',
        ],
      },
      {
        icon: 'check',
        title: '4. 音源チェックで問題のある箇所だけ直す',
        body: [
          '右上の「音源チェック」が「問題なし」になっていれば書き出し準備完了です。',
          '警告やエラーが出ている場合は、項目をクリックして該当マスを確認するか、「録音行」で「問題のある行のみ」にチェックを入れてサイコロボタン(引き直し)でその行だけ作り直してみてください。',
          '特定の母音だけ音程がずれるときは「母音別ソース」で検出音高を確認し、手動で音の高さを選べます。',
        ],
      },
      {
        icon: 'volume',
        title: '5. ZIP 書き出し後に OpenUtau で最終確認する',
        body: [
          '書き出した ZIP を OpenUtau に読み込み、短いメロディを再生して実際の歌い心地を確認しましょう。',
          '推奨フォネマイザー: 日本語 (JA CVVC / JA VCV) ・ 韓国語 (KO CV / KO CVVC) ・ 英語 (EN ARPAsing)。',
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
