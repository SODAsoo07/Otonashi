import { JAPANESE_TANDOKU } from './japanese.js';
import { encodeShiftJis } from './sjis.js';

/**
 * Generates a standard Shift_JIS `presamp.ini` for classic UTAU / presamp / OpenUtau Japanese CVVC banks.
 * Covers `[VERSION]`, `[LOCALE]`, `[VOWEL]`, `[CONSONANT]`, `[PRIORITY]`, `[REPLACE]`, `[ALIAS]`,
 * `[NUM]`, `[APPEND]`, `[PITCH]`, and `[ENDTYPE]` so classic UTAU plugins can auto-convert lyrics.
 */
export function buildJapanesePresampIni(): string {
  const byVowel = (v: 'a' | 'i' | 'u' | 'e' | 'o' | null) =>
    JAPANESE_TANDOKU.filter(e => e.vowel === v).map(e => e.alias).join(',');

  const byConsonantClass = (cls: string) => {
    const special: Record<string, string> = {
      き: 'ky', ぎ: 'gy', に: 'ny', ひ: 'hy', み: 'my', り: 'ry', び: 'by', ぴ: 'py',
      し: 'sh', ち: 'ch', じ: 'j', ぢ: 'j', つ: 'ts', ふ: 'f', ず: 'z', づ: 'z',
    };
    return JAPANESE_TANDOKU
      .filter(e => {
        if (!e.consonant) return false;
        const c = e.vc ?? special[e.alias] ?? e.consonant;
        return c === cls;
      })
      .map(e => e.alias)
      .join(',');
  };

  const consonantLines: Array<[cls: string, flag: '0' | '1']> = [
    ['k', '1'], ['ky', '1'], ['g', '0'], ['gy', '0'],
    ['s', '1'], ['sh', '1'], ['z', '0'], ['j', '0'],
    ['t', '1'], ['ch', '1'], ['ts', '1'], ['d', '0'],
    ['n', '0'], ['ny', '0'], ['h', '1'], ['hy', '1'],
    ['f', '1'], ['b', '0'], ['by', '0'], ['p', '1'],
    ['py', '1'], ['m', '0'], ['my', '0'], ['r', '0'],
    ['ry', '0'], ['y', '0'], ['w', '0'], ['v', '0'],
  ];

  const lines: string[] = [
    '[VERSION]',
    '0.86',
    '',
    '[LOCALE]',
    'ja_JP',
    '',
    '[VOWEL]',
    `a=あ,${byVowel('a')},100`,
    `i=い,${byVowel('i')},100`,
    `u=う,${byVowel('u')},100`,
    `e=え,${byVowel('e')},100`,
    `o=お,${byVowel('o')},100`,
    `n=ん,${byVowel(null)},100`,
    '',
    '[CONSONANT]',
    ...consonantLines
      .map(([cls, flag]) => {
        const list = byConsonantClass(cls);
        return list ? `${cls}=${list},${flag}` : '';
      })
      .filter(Boolean),
    '',
    '[PRIORITY]',
    'k,ky,g,gy,s,sh,z,j,t,ch,ts,d,n,ny,h,hy,f,b,by,p,py,m,my,r,ry,y,w,v',
    '',
    '[REPLACE]',
    'ぢ=じ',
    'づ=ず',
    'を=お',
    '',
    '[ALIAS]',
    'VCV=%v% %CV%',
    'BEGINING_CV=- %CV%',
    'CROSS_CV=%CV%',
    'CV=%CV%',
    'VC=%v% %c%',
    'VCPAD=%v% %c%',
    'ENDING1=%v% R',
    'ENDING2=%v% -',
    'LONG_V=%v%',
    '',
    '[SPLIT]',
    '0',
    '',
    '[MUSTVC]',
    '0',
    '',
    '[NUM]',
    '0',
    '',
    '[APPEND]',
    '0',
    '',
    '[PITCH]',
    '0',
    '',
    '[ENDTYPE]',
    '%v% R',
    '',
  ];
  return lines.join('\r\n');
}

export function buildJapanesePresampBytes(): Uint8Array {
  return encodeShiftJis(buildJapanesePresampIni());
}
