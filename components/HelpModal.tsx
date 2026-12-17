import React, { useEffect } from 'react';
import { Activity, AudioLines, Combine, Download, Grid, Info, Layers, Mic2, MonitorCheck, MousePointer2, PencilLine, Play, Save, Sparkles, Spline, Undo2, Wand2, X, Zap } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';

interface HelpModalProps {
  onClose: () => void;
}

const HELP_TEXT = {
  ko: {
    title: 'OTONASHI 사용 가이드',
    introNote: '이 앱의 소스코드는 AI 보조로 작성되었습니다.',
    introTitle: 'OTONASHI는 웹 기반 보컬 신디사이저이자 성도 시뮬레이터입니다.',
    introBody: '사람 목소리, 신디사이저, 노이즈 같은 다양한 소스에 발음과 공명을 부여해 새로운 음색을 만드는 도구입니다.',
    sections: {
      easy: {
        title: '간편 모드',
        items: [
          '소리 하나로 바로 음원 만들기: 모음 소스(필수)와 자음 소스(선택)를 넣으면 일본어(단독음·CVVC·연속음), 한국어(단독음·CVVC), 영어(ARPAsing) UTAU 음원 ZIP을 자동으로 생성합니다.',
          '모음·자음별 개별 소스 & 구간 지정: 「모음별 개별 소스」와 「자음별 개별 소스」에서 음소마다 다른 WAV를 지정할 수 있습니다. 파일명 일괄 매핑, OTO + WAV 자·모음 자동 분할, 가위 아이콘의 파형 구간 수동 선택, 모음 원본 음고 일괄 설정을 지원합니다.',
          '기존 UTAU 음원 불러와 확장: 완성된 UTAU 음원(ZIP 또는 폴더)을 불러와 다른 형식이나 다른 언어(예: 일본어 CV → 한국어 CVVC / 영어 ARPAsing)로 확장할 수 있습니다. 없는 자·모음은 원본 음색을 살려 자동 변형하고, 「원본 CV 보존 모드」를 켜면 같은 언어는 물론 다른 언어에서도 겹치는 CV 음절의 원본 어택과 전이를 그대로 재사용합니다.',
          '개성 ↔ 발음 명료도 밸런스 (0~5단계): 0단계(원본 직통)는 인공 성대 펄스·Klatt 합성 없이 원본 음원 파형을 그대로 출력하며, 1~5단계로 갈수록 무타우 개성에서 또렷한 발음 명료도 쪽으로 조절됩니다. 자음 적용 방식(「질감 재사용」 / 「원본 클립 접합」)도 언제든 바꿔 비교할 수 있습니다.',
          '세부 편집 & 미리듣기: 「테스트 노래 미리부르기」(반짝반짝 작은 별)로 멜로디 연결을 바로 확인할 수 있습니다. 특정 칸이나 음원 전체 모음을 성도 탭(그래픽 드래그 지원)·고급 자음 편집기·스튜디오(굽기)로 열어 수정한 뒤 「저장하고 간편 모드로 돌아가기」로 반영합니다.',
        ],
      },
      studio: {
        title: '스튜디오',
        items: [
          '파형 구간을 골라 잘라내기, 복사, 페이드, 묵음 삽입을 하고, 게인 그래프(Shift+클릭 추가, 드래그 이동, 우클릭 삭제)와 파라메트릭 EQ로 다듬습니다.',
          '복사한 오디오는 붙여넣기(현재 위치에 섞기)나 텍스처 입히기(선택 구간에 질감 입히기)로 다시 쓸 수 있습니다.',
          '오른쪽 패널의 효과·포먼트 필터·포먼트 탭에서 딜레이, 리버브, 컴프레서, 포먼트 패드, F1~F4, 싱어즈 포먼트를 조절합니다. 자동 레벨은 효과로 바뀐 크기를 원래대로 맞춥니다.',
          '피치 탭에서 파일을 목표 음고로 튜닝하고(여러 파일 일괄 가능), FRQ 탭에서 UTAU .frq를 저장합니다.',
        ],
      },
      generator: {
        title: '자음 생성기',
        items: [
          '구조 모드: 자음을 세그먼트(폐쇄·버스트·마찰·기식·유성)로 만듭니다. 간편 모드와 같은 엔진입니다. 자음과 뒤 모음을 고르고 세그먼트마다 길이·레벨·필터·포먼트를 정하며, 파형 위 경계선을 끌어 타이밍을 바꿀 수 있습니다.',
          '녹음에서 맞추기: 단독음 녹음(か.wav 등)을 측정해 자음 값을 맞춥니다. 원래 녹음과 생성한 자음을 들어 비교한 뒤 적용하며, 보관함의 녹음으로 모든 자음을 한 번에 맞출 수도 있습니다. 수정한 자음은 프리셋 팩으로 내보내고 불러옵니다.',
          '간편 모드에서 칸의 자음 편집을 누르면 이 화면이 열리고, "저장하고 간편 모드로 돌아가기"로 그 칸에 반영합니다.',
          '클래식 모드: 노이즈, 필터, ADSR, 버스트 트랜지언트를 조합해 S, Sh, T, K, P 같은 자음을 합성합니다. 파일 소스도 섞을 수 있습니다.',
        ],
      },
      consonant: {
        title: '자모음 합성기',
        items: [
          '엔진 합성: 모음 파일과 자음(생성기 프리셋·커스텀 자음, 또는 아무 녹음 파일)을 간편 모드 엔진으로 이어 붙입니다. 모음은 일본어 5개, 한국어 17개(이중모음 포함), 직접 만든 커스텀 모음(F1–F2 판과 F1–F3 슬라이더) 중에서 고릅니다.',
          '엔진 합성에서 모음을 "파일 그대로"로 두면 모음 파일을 무음만 잘라 녹음된 그대로 쓰고, 녹음 자음과 함께 쓰면 두 파일을 원래 크기 비율대로 이음새 겹침만큼 겹쳐 잇습니다.',
          '수동 믹스: 모음 파일 하나와 자음 파일 여러 개를 시간축에 겹쳐 CV 소리 하나로 합칩니다.',
          '이동 모드에서는 파형을 끌어 시작 위치(오프셋)를 맞추고, 볼륨 모드에서는 트랙마다 볼륨 곡선을 그립니다. 늘이기로 길이를 바꿉니다.',
          '무성/유성 자음 프리셋으로 오프셋과 볼륨 곡선을 한 번에 넣고, 마스터 EQ로 톤을 정리합니다.',
        ],
      },
      simulator: {
        title: '성도',
        items: [
          '오른쪽 위에서 시뮬레이터 화면과 자음·모음 생성 화면을 전환합니다. 두 화면은 같은 성도 상태를 공유합니다.',
          '혀·입술을 직접 끌거나 모음 프리셋을 누르고, 타임라인 키프레임(혀, 입술, 목, 비강, 피치, 성별, 볼륨, 숨소리, 자음)으로 발음 동작을 설계합니다. Tab으로 편집 모드를 바꾸고 Space로 재생합니다.',
          '포먼트 분석은 녹음의 발음 동작을 키프레임으로 만들고(기존 키프레임은 덮어씀), 피치 분석은 피치 트랙을 채웁니다. 스펙트로그램 표시와 스튜디오/보코더 전송도 지원합니다.',
          '성문 소스(합성 파형 또는 파일)와 노이즈 소스(숨소리)를 따로 고릅니다. 자음·모음 생성 화면에서는 F1/F2 그래프와 한글 텍스트 읽기로 키프레임을 기록합니다.',
          '간편 모드에서 칸 모음이나 음원 전체 모음 모양을 열어 편집할 수 있습니다. 끄는 동안 실제 음원에 들어갈 소리가 나고, "저장하고 간편 모드로 돌아가기"로 반영합니다.',
        ],
      },
      vocoder: {
        title: '보코더',
        items: [
          '음성 모듈레이터와 신스 또는 파일 캐리어를 채널 보코더 방식으로 결합합니다.',
          '포먼트 이동, 치찰음 통과, 스펙트럼 드로잉(현재 위치 캡처 가능), 스펙트럴 프리즈로 특수 음색이나 길게 이어지는 모음 질감을 만듭니다.',
          '추천 조합(로봇 보이스, 리듬 텍스처, 속삭임)으로 시작해 볼 수 있습니다.',
        ],
      },
      icons: {
        title: '주요 아이콘',
        items: [
          '재생/정지: 현재 탭의 결과를 미리 듣습니다.',
          '보관함 저장: 렌더된 오디오를 파일 랙에 추가합니다.',
          '다운로드: 현재 결과를 WAV 파일로 저장합니다.',
          '실행 취소: 직전 편집 상태로 되돌립니다.',
          '편집 모드: 타임라인에서 포인트를 추가/이동합니다.',
          '보간 모드: 곡선/직선 보간을 전환합니다.',
        ],
      },
    },
    projectTitle: '프로젝트 관리',
    projectBody: '상단 헤더의 저장/열기 버튼(또는 Ctrl+S)으로 현재 작업 파일과 간편·고급 모드 상태를 OTONASHI 프로젝트(.otz)로 내보내거나 다시 불러올 수 있습니다. 이전 JSON 프로젝트도 계속 열 수 있습니다.',
    systemTitle: '권장 환경',
    minimum: '최소: i3 / Ryzen 3 급 CPU, 4GB RAM',
    recommended: '권장: i5 / Ryzen 5 이상 CPU, 16GB RAM',
    systemNote: '보코더와 분석 기능은 CPU 사용량이 높습니다.',
    confirm: '확인',
  },
  en: {
    title: 'OTONASHI Guide',
    introNote: 'This app was built with AI assistance.',
    introTitle: 'OTONASHI is a web-based vocal synthesizer and tract simulator.',
    introBody: 'It lets you add articulation and resonance to voices, synths, and noise sources to build new timbres.',
    sections: {
      easy: {
        title: 'Easy Mode',
        items: [
          'Build a voicebank from any sound: drop in a default vowel source (required) and optional consonant source to generate Japanese (CV/CVVC/VCV), Korean (CV/CVVC), or English (ARPAsing) UTAU voicebank ZIPs automatically.',
          'Per-vowel & per-consonant sources and range tools: assign individual WAVs per vowel or consonant, auto-map by filename, auto-split consonants and vowels via oto.ini + WAV, manually trim regions on the waveform (scissors icon), and set all per-vowel source pitches at once.',
          'Import & expand existing UTAU voicebanks: load a finished UTAU ZIP or folder and expand it to another format or language (e.g. Japanese CV -> Korean CVVC / English ARPAsing). Missing phonemes are derived from the closest original WAVs, and "Preserve original CV mode" reuses overlapping CV syllable onsets/transitions across both same- and cross-language expansions.',
          'Character <-> Clarity balance (0-5): step 0 (Raw direct) bypasses synthetic glottal pulses and Klatt cascades to output raw original WAVs directly, while steps 1-5 shift from inanimate character toward crisp pronunciation. Switch consonant mode ("Texture" / "Direct clip") anytime to compare.',
          'Fine editing & singing preview: use "Sing test phrase" (Twinkle, Twinkle, Little Star) to preview pitch and syllable flow. Open any cell or bank-wide vowel in the Vocal Tract tab (with live graphic dragging), Consonant Generator, or Studio (bake), then click "Save & return to easy mode" to apply.',
        ],
      },
      studio: {
        title: 'Studio',
        items: [
          'Select waveform regions to cut, copy, fade, or insert silence, then shape them with the gain graph (Shift+click add, drag move, right-click delete) and the parametric EQ.',
          'Reuse copied audio with Paste (mixed in at the playhead) or Imprint (its texture applied to the selection).',
          'The Effects, Formant Filter and Formant tabs of the side panel hold delay, reverb, compressor, the formant pad, F1–F4 and Singer’s Formant. Auto Level keeps the loudness where it was before the effects.',
          'The Pitch tab tunes files to a target pitch (one or many at once) and the FRQ tab saves UTAU .frq files.',
        ],
      },
      generator: {
        title: 'Consonant Generator',
        items: [
          'Structured mode: consonants built from segments (closure, burst, frication, aspiration, voicing), with the same engine as easy mode. Pick a consonant and the following vowel, set each segment’s length, level, filters and formants, and drag the boundaries on the waveform to change the timing.',
          'Fit from recordings: standalone recordings (か.wav and so on) are measured to fit the consonant. Compare the recording with the generated consonant before applying, or fit every consonant at once from the rack. Edited consonants can be exported and imported as a preset pack.',
          'Editing a cell’s consonant in easy mode opens this screen; "Save & return to easy mode" applies it to that cell.',
          'Classic mode: combine noise, filters, ADSR and burst transients to synthesize sounds like S, Sh, T, K and P, with file sources mixed in if you like.',
        ],
      },
      consonant: {
        title: 'C-V Mixer',
        items: [
          'Engine mode: joins a vowel file and a consonant (a generator preset or custom consonant, or any recording) with the easy-mode engine. The vowel is one of 5 Japanese, 17 Korean (diphthongs included) or your own custom vowels (an F1-F2 chart and F1-F3 sliders).',
          'With the vowel set to "File as is", the vowel file is only trimmed of silence and used as recorded; with a recorded consonant, the two files keep their level ratio and overlap by the join length.',
          'Manual mix: layers one vowel file and several consonant files on a timeline into one CV sound.',
          'In move mode, drag a waveform to set its offset; in volume mode, draw a volume curve per track. Stretch changes the length.',
          'Voiced/unvoiced presets set offsets and volume curves in one go, and the master EQ shapes the tone.',
        ],
      },
      simulator: {
        title: 'Vocal Tract',
        items: [
          'Switch between the Simulator and Consonant & Vowel views at the top right. Both views share the same tract state.',
          'Drag the tongue and lips or press a vowel preset, and design the motion with timeline keyframes (tongue, lips, throat, nasal, pitch, gender, volume, breath, consonants). Tab switches the edit mode, Space plays.',
          'Formant analysis turns a recording’s articulation into keyframes (replacing the existing ones), and pitch analysis fills the pitch track. Spectrogram display and send-to-Studio/Vocoder are supported.',
          'The glottal source (a synth waveform or a file) and the noise source (breath) are chosen separately. In the Consonant & Vowel view, the F1/F2 graph and Korean text reading record keyframes.',
          'A cell’s vowel or a bank-wide vowel shape can be opened here from easy mode. Dragging plays the sound the bank will get, and "Save & return to easy mode" applies it.',
        ],
      },
      vocoder: {
        title: 'Vocoder',
        items: [
          'Combine a voice modulator with a synth or file carrier using a channel vocoder.',
          'Formant shift, sibilance passthrough, spectrum drawing (with capture at the cursor) and spectral freeze make special timbres and sustained vowel-like textures.',
          'The recommended setups (robot voice, rhythmic texture, whisper) are a good starting point.',
        ],
      },
      icons: {
        title: 'Key Icons',
        items: [
          'Play/Stop: preview the current tab output.',
          'Save to Rack: add rendered audio to the file rack.',
          'Download: export the current result as WAV.',
          'Undo: revert the last edit.',
          'Edit Mode: add or move points on the timeline.',
          'Curve Mode: switch interpolation between straight and curved motion.',
        ],
      },
    },
    projectTitle: 'Project Management',
    projectBody: 'Use the save/open buttons in the header (or Ctrl+S) to export the current audio files and Easy/Advanced mode state as an OTONASHI project (.otz) and reopen it later. Legacy JSON projects are still supported.',
    systemTitle: 'Recommended Environment',
    minimum: 'Minimum: i3 / Ryzen 3 class CPU, 4GB RAM',
    recommended: 'Recommended: i5 / Ryzen 5 or better CPU, 16GB RAM',
    systemNote: 'The vocoder and analysis tools are CPU intensive.',
    confirm: 'Close',
  },
  ja: {
    title: 'OTONASHI ガイド',
    introNote: 'このアプリは AI 補助で作成されています。',
    introTitle: 'OTONASHI は Web ベースのボーカルシンセサイザー兼声道シミュレーターです。',
    introBody: '声、シンセ、ノイズなどのソースに発音と共鳴を与えて新しい音色を作れます。',
    sections: {
      easy: {
        title: '簡単モード',
        items: [
          '音素材からすぐ音源作成: 基本母音ソース (必須) と子音ソース (任意) を入れるだけで、日本語 (単独音・CVVC・連続音)・韓国語 (単独音・CVVC)・英語 (ARPAsing) の UTAU 音源 ZIP を自動生成します。',
          '母音・子音別ソースと区間指定: 「母音別ソース」「子音別ソース」で音素ごとに別 WAV を割り当てできます。ファイル名一括割当、oto.ini + WAV による子音・母音の自動分割、ハサミボタンの波形区間手動選択、母音音高の一括設定に対応します。',
          '既存 UTAU 音源の読み込み・拡張: 完成済みの UTAU 音源 (ZIP / フォルダ) を読み込み、別形式や他言語 (例: 日本語 CV → 韓国語 CVVC / 英語 ARPAsing) へ拡張できます。不足音素は元音源の音色を活かして自動変形し、「元 CV 保持モード」をオンにすると同言語だけでなく他言語でも重なる CV 音節の元アタック・渡りをそのまま再利用します。',
          '個性 ↔ 発音明瞭度バランス (0〜5段階): 0 (原音直通) は人工声帯パルス・Klatt 合成を使わず原音波形をそのまま出力し、1〜5 で素材の個性から明瞭な発音へ調整します。子音の適用方式 (「質感再利用」 / 「元クリップ接合」) もいつでも切り替えて聴き比べられます。',
          '詳細編集とテスト歌唱: 「テスト歌唱を試聴」(きらきら星) でメロディ上のつながりを確認できます。特定のマスや音源全体の母音を声道タブ (グラフィックドラッグ対応)・子音生成・スタジオ (焼き込み) で編集し、「保存して簡単モードに戻る」で反映します。',
        ],
      },
      studio: {
        title: 'スタジオ',
        items: [
          '波形の範囲を選んでカット、コピー、フェード、無音挿入を行い、ゲイングラフ (Shift+クリックで追加、ドラッグで移動、右クリックで削除) とパラメトリック EQ で整えます。',
          'コピーした音声はミックス貼り付け (再生位置に重ねる) やインプリント (選択範囲に質感を適用) で再利用できます。',
          '右パネルのエフェクト・フォルマントフィルター・フォルマントタブで、ディレイ、リバーブ、コンプレッサー、フォルマントパッド、F1〜F4、シンガーズフォルマントを調整します。自動レベルはエフェクトで変わった音量を元に戻します。',
          'ピッチタブでファイルを目標の音高にチューニングし (複数一括も可)、FRQ タブで UTAU .frq を保存します。',
        ],
      },
      generator: {
        title: '子音生成',
        items: [
          '構造モード: 子音をセグメント (閉鎖・バースト・摩擦・気息・有声) で作ります。簡単モードと同じエンジンです。子音と後続母音を選び、セグメントごとに長さ・レベル・フィルター・フォルマントを決め、波形上の境界線をドラッグしてタイミングを変えられます。',
          '録音から合わせる: 単独音の録音 (か.wav など) を測定して子音の値を合わせます。元の録音と生成子音を聴き比べてから適用し、ラックの録音で全子音を一度に合わせることもできます。編集した子音はプリセットパックとして書き出し・読み込みできます。',
          '簡単モードでマスの子音を編集するとこの画面が開き、「保存して簡単モードに戻る」でそのマスに反映します。',
          'クラシックモード: ノイズ、フィルター、ADSR、バーストトランジェントを組み合わせて S、Sh、T、K、P などを合成します。ファイルソースも混ぜられます。',
        ],
      },
      consonant: {
        title: 'C-V ミキサー',
        items: [
          'エンジン合成: 母音ファイルと子音 (生成器のプリセット・カスタム子音、または任意の録音ファイル) を簡単モードのエンジンでつなぎます。母音は日本語5つ、韓国語17個 (二重母音を含む)、自作のカスタム母音 (F1-F2 図と F1-F3 スライダー) から選びます。',
          '母音を「ファイルそのまま」にすると、母音ファイルは無音を切るだけで録音のまま使い、録音の子音と合わせると2つのファイルを元の音量比のまま、つなぎ目の重なりの長さだけ重ねてつなぎます。',
          '手動ミックス: 母音ファイル1つと子音ファイル複数をタイムラインに重ね、1つの CV の音にまとめます。',
          '移動モードでは波形をドラッグして開始位置 (オフセット) を合わせ、音量モードではトラックごとに音量カーブを描きます。伸縮で長さを変えます。',
          '無声/有声プリセットでオフセットと音量カーブを一度に入れ、マスター EQ でトーンを整えます。',
        ],
      },
      simulator: {
        title: '声道',
        items: [
          '右上でシミュレーター画面と子音・母音生成画面を切り替えます。両画面は同じ声道の状態を共有します。',
          '舌・唇を直接ドラッグするか母音プリセットを押し、タイムラインのキーフレーム (舌、唇、喉、鼻腔、ピッチ、性別、音量、息、子音) で発音の動きを設計します。Tab で編集モード切替、Space で再生します。',
          'フォルマント分析は録音の発音の動きをキーフレームにし (既存のキーフレームは上書き)、ピッチ分析はピッチトラックを埋めます。スペクトログラム表示とスタジオ/ボコーダー送信にも対応します。',
          '声門ソース (合成波形またはファイル) とノイズソース (息) を別々に選びます。子音・母音生成画面では F1/F2 グラフとハングルのテキスト読み上げでキーフレームを記録します。',
          '簡単モードからマスの母音や音源全体の母音の形を開いて編集できます。ドラッグ中は音源に入る音が鳴り、「保存して簡単モードに戻る」で反映します。',
        ],
      },
      vocoder: {
        title: 'ボコーダー',
        items: [
          '音声モジュレーターとシンセまたはファイルキャリアをチャンネルボコーダー方式で結合します。',
          'フォルマント移動、歯擦音パススルー、スペクトラム描画 (カーソル位置の取得も可)、スペクトラルフリーズで特殊な音色や持続する母音的な質感を作れます。',
          'おすすめ設定 (ロボットボイス、リズムテクスチャ、ささやき) から始められます。',
        ],
      },
      icons: {
        title: '主なアイコン',
        items: [
          '再生/停止: 現在のタブの結果を試聴します。',
          'ラック保存: レンダリングした音声をファイルラックに追加します。',
          'ダウンロード: 現在の結果を WAV として保存します。',
          '取り消し: 直前の編集を戻します。',
          '編集モード: タイムラインでポイントを追加または移動します。',
          'カーブモード: 直線補間と曲線補間を切り替えます。',
        ],
      },
    },
    projectTitle: 'プロジェクト管理',
    projectBody: 'ヘッダーの保存/読み込みボタン (または Ctrl+S) で現在の音声ファイルと簡単・詳細モードの状態を OTONASHI プロジェクト (.otz) として書き出し、後で再読み込みできます。従来の JSON プロジェクトにも対応しています。',
    systemTitle: '推奨環境',
    minimum: '最低: i3 / Ryzen 3 クラス CPU、4GB RAM',
    recommended: '推奨: i5 / Ryzen 5 以上の CPU、16GB RAM',
    systemNote: 'ボコーダーと解析機能は CPU 使用量が高めです。',
    confirm: '閉じる',
  },
} as const;

const SECTION_ICONS = {
  easy: Layers,
  studio: Activity,
  generator: Wand2,
  consonant: Combine,
  simulator: Grid,
  vocoder: Sparkles,
  icons: MousePointer2,
} as const;

const ICON_GUIDE = [Play, Save, Download, Undo2, PencilLine, Spline];

const HelpModal: React.FC<HelpModalProps> = ({ onClose }) => {
  const { language } = useLanguage();
  const text = HELP_TEXT[language];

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

  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 z-[130] flex items-center justify-center bg-black/50 backdrop-blur-sm animate-in fade-in font-sans" onClick={onClose}>
      <div className="bg-white w-[680px] max-h-[90vh] rounded-2xl shadow-2xl flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="p-4 border-b flex justify-between items-center bg-slate-50">
          <div className="flex items-center gap-2 text-[#209ad6] font-black">
            <Info size={20} /> <span>{text.title}</span>
          </div>
          <button onClick={onClose} className="p-1 hover:bg-slate-200 rounded-full transition-colors">
            <X size={20} className="text-slate-400 hover:text-slate-600" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto custom-scrollbar text-slate-600 text-sm space-y-8">
          <div className="flex flex-col gap-1 border-b border-slate-100 pb-4">
            <p className="text-[10px] text-slate-400 italic">{text.introNote}</p>
            <p className="text-xs text-slate-500 font-medium">{text.introTitle}</p>
            <p className="text-[11px] text-slate-400 mt-1">{text.introBody}</p>
          </div>

          {(['easy', 'studio', 'generator', 'consonant', 'simulator', 'vocoder'] as const).map(sectionKey => {
            const section = text.sections[sectionKey];
            const Icon = SECTION_ICONS[sectionKey];
            return (
              <section key={sectionKey} className="space-y-3">
                <h3 className="text-base font-black text-slate-800 flex items-center gap-2 border-l-4 border-blue-400 pl-2">
                  <Icon size={18} className="text-blue-500" /> {section.title}
                </h3>
                <div className="grid grid-cols-1 gap-2 pl-3">
                  {section.items.map(item => (
                    <div key={item} className="flex gap-2 items-start">
                      <Zap size={14} className="mt-1 text-amber-500 shrink-0" />
                      <span>{item}</span>
                    </div>
                  ))}
                </div>
              </section>
            );
          })}

          <section className="space-y-3">
            <h3 className="text-base font-black text-slate-800 flex items-center gap-2 border-l-4 border-slate-400 pl-2">
              <MousePointer2 size={18} className="text-slate-500" /> {text.sections.icons.title}
            </h3>
            <div className="grid grid-cols-2 gap-2 pl-3 text-xs text-slate-600 bg-slate-50/50 p-2 rounded-lg border border-slate-100">
              {text.sections.icons.items.map((item, index) => {
                const Icon = ICON_GUIDE[index];
                return (
                  <div key={item} className="flex items-center gap-2">
                    <Icon size={14} className="text-slate-800" />
                    <span>{item}</span>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="bg-slate-50 p-4 rounded-xl space-y-2 border border-slate-100">
            <h4 className="text-xs font-bold text-slate-700 flex items-center gap-2">
              <Download size={14} /> {text.projectTitle}
            </h4>
            <p className="text-[11px] text-slate-500">{text.projectBody}</p>
          </section>

          <section className="bg-slate-800 text-slate-300 p-4 rounded-xl space-y-2 border border-slate-700">
            <h4 className="text-xs font-bold text-white flex items-center gap-2">
              <MonitorCheck size={14} className="text-emerald-400" /> {text.systemTitle}
            </h4>
            <div className="grid grid-cols-1 gap-2 text-[11px]">
              <div className="flex items-center gap-2">
                <Mic2 size={12} className="text-slate-400" />
                <span>{text.minimum}</span>
              </div>
              <div className="flex items-center gap-2 text-white">
                <AudioLines size={12} className="text-emerald-400" />
                <span>{text.recommended}</span>
              </div>
            </div>
            <p className="text-[10px] text-slate-500 pt-1 border-t border-slate-700 mt-2">{text.systemNote}</p>
          </section>
        </div>

        <div className="p-4 border-t bg-slate-50 text-center">
          <button onClick={onClose} className="px-10 py-2.5 bg-[#209ad6] hover:bg-[#1a85b9] text-white rounded-xl font-bold transition-all shadow-md shadow-blue-100 active:scale-95">
            {text.confirm}
          </button>
        </div>
      </div>
    </div>
  );
};

export default HelpModal;
