/**
 * Minimal Shift_JIS encoder for voicebank text files: ASCII, hiragana, katakana and the long
 * vowel mark. Classic UTAU reads oto.ini / character.txt as Shift_JIS; anything outside this set
 * becomes '?', so callers keep names ASCII or kana.
 */
export function encodeShiftJis(text: string): Uint8Array {
  const out: number[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x80) {
      out.push(cp);
    } else if (cp >= 0x3041 && cp <= 0x3093) {
      push16(out, 0x829f + (cp - 0x3041));
    } else if (cp >= 0x30a1 && cp <= 0x30de) {
      push16(out, 0x8340 + (cp - 0x30a1));
    } else if (cp >= 0x30df && cp <= 0x30f6) {
      push16(out, 0x8380 + (cp - 0x30df));
    } else if (cp === 0x30fc) {
      push16(out, 0x815b);
    } else if (cp === 0x3000) {
      push16(out, 0x8140);
    } else {
      out.push(0x3f);
    }
  }
  return Uint8Array.from(out);
}

function push16(out: number[], code: number): void {
  out.push(code >> 8, code & 0xff);
}

/** True when `text` encodes without substitutions. */
export function isShiftJisSafe(text: string): boolean {
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const ok = cp < 0x80 || (cp >= 0x3041 && cp <= 0x3093) || (cp >= 0x30a1 && cp <= 0x30f6) || cp === 0x30fc || cp === 0x3000;
    if (!ok) return false;
  }
  return true;
}
