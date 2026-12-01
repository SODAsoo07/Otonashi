/**
 * Shared by presets:fit and presets:compare: reads standalone (単独音) UTAU voicebanks and
 * measures each CV mora the way the consonant fitting does. Only measurements leave here;
 * results never carry voicebank or file names (the `bank` field is an index, "bank 1/A3").
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

export const E = await import(new URL('../dist-engine/packages/engine-renderer/src/index.js', import.meta.url).href);

function findFiles(dir, name) {
  const found = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) found.push(...findFiles(p, name));
    else if (e.toLowerCase() === name) found.push(p);
  }
  return found;
}

const decodeText = bytes => {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('shift_jis').decode(bytes); }
};

/** PCM / float WAV to mono Float32. */
export function readWav(path) {
  const b = readFileSync(path);
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') throw new Error('not a wav');
  let pos = 12;
  let fmt = null;
  let data = null;
  while (pos + 8 <= b.length) {
    const id = b.toString('ascii', pos, pos + 4);
    const size = b.readUInt32LE(pos + 4);
    if (id === 'fmt ') fmt = { format: b.readUInt16LE(pos + 8), channels: b.readUInt16LE(pos + 10), sampleRate: b.readUInt32LE(pos + 12), bits: b.readUInt16LE(pos + 22) };
    if (id === 'data') data = { start: pos + 8, size: Math.min(size, b.length - pos - 8) };
    pos += 8 + size + (size % 2);
  }
  if (!fmt || !data) throw new Error('no fmt/data');
  const bytes = fmt.bits / 8;
  const frames = Math.floor(data.size / (bytes * fmt.channels));
  const x = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let c = 0; c < fmt.channels; c++) {
      const at = data.start + (i * fmt.channels + c) * bytes;
      let v;
      if (fmt.format === 3 && fmt.bits === 32) v = b.readFloatLE(at);
      else if (fmt.bits === 16) v = b.readInt16LE(at) / 32768;
      else if (fmt.bits === 24) v = b.readIntLE(at, 3) / 8388608;
      else if (fmt.bits === 32) v = b.readInt32LE(at) / 2147483648;
      else if (fmt.bits === 8) v = (b.readUInt8(at) - 128) / 128;
      else throw new Error(`unsupported ${fmt.bits}-bit`);
      s += v;
    }
    x[i] = s / fmt.channels;
  }
  return { samples: x, sampleRate: fmt.sampleRate };
}

/**
 * Voicebanks unpacked on a Korean system often have Shift_JIS file names read as CP949
 * (か.wav -> 궇.wav-style mojibake) while oto.ini still says か.wav. Node's decoder lacks
 * CP949's extension (UHC), so it is rebuilt: UHC holds the Hangul syllables KS X 1001 lacks,
 * in code-point order, at leads 0x81-0xC6.
 */
let uhcToBytes = null;
function cp949Bytes(ch) {
  const code = ch.codePointAt(0);
  if (code < 0x80) return [code];
  if (!uhcToBytes) {
    uhcToBytes = new Map();
    const d = new TextDecoder('euc-kr');
    for (let a = 0xa1; a <= 0xfe; a++) {
      for (let b = 0xa1; b <= 0xfe; b++) {
        const c = d.decode(Uint8Array.from([a, b]));
        if (c.length === 1 && c !== '�') uhcToBytes.set(c, [a, b]);
      }
    }
    const missing = [];
    for (let c = 0xac00; c <= 0xd7a3; c++) if (!uhcToBytes.has(String.fromCharCode(c))) missing.push(String.fromCharCode(c));
    const trails = lead => {
      const t = [];
      for (let x = 0x41; x <= 0x5a; x++) t.push(x);
      for (let x = 0x61; x <= 0x7a; x++) t.push(x);
      for (let x = 0x81; x <= (lead <= 0xa0 ? 0xfe : 0xa0); x++) t.push(x);
      return t;
    };
    let i = 0;
    for (let lead = 0x81; lead <= 0xc6 && i < missing.length; lead++) for (const trail of trails(lead)) if (i < missing.length) uhcToBytes.set(missing[i++], [lead, trail]);
  }
  return uhcToBytes.get(ch) ?? null;
}
/** The name a Shift_JIS file name was mangled into by a CP949 unzip, or null. */
function cp949MangledName(name, folder) {
  const target = name.toLowerCase();
  for (const entry of readdirSync(folder)) {
    const bytes = [];
    for (const ch of entry) {
      const b = cp949Bytes(ch);
      if (!b) { bytes.length = 0; break; }
      bytes.push(...b);
    }
    if (!bytes.length) continue;
    if (new TextDecoder('shift_jis').decode(Uint8Array.from(bytes)).toLowerCase() === target) return entry;
  }
  return null;
}

const ROMAN_ALT ={ si: 'shi', ti: 'chi', tu: 'tsu', hu: 'fu', zi: 'ji', n: 'nn' };
/** The standalone mora an oto alias names, or null ("か", "かA3", "- か", "ka", "ka_C4" ...). */
export function moraOf(alias) {
  const kana = alias.replace(/[^぀-ゟ]/g, '');
  const byKana = E.JAPANESE_TANDOKU.find(e => e.alias === kana);
  if (kana && byKana) return byKana;
  const roman = alias.replace(/^-\s*/, '').replace(/[_\s].*$/, '').replace(/[A-G]#?\d$/, '').toLowerCase();
  return E.JAPANESE_TANDOKU.find(e => e.roman === (ROMAN_ALT[roman] ?? roman)) ?? null;
}

const median = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/**
 * Every CV mora of the given banks, measured and grouped by consonant id. Length outliers (bad
 * oto offsets, breaths) beyond 3 MADs of each consonant's median are dropped.
 */
export function loadReferences(banks) {
  const byConsonant = new Map();
  const stats = { entries: 0, used: 0, skipped: 0, failed: 0, outliers: 0 };
  banks.forEach((bank, bankIndex) => {
    for (const otoPath of findFiles(resolve(bank), 'oto.ini')) {
      const folder = dirname(otoPath);
      const tag = `bank ${bankIndex + 1}${folder === resolve(bank) ? '' : `/${basename(folder)}`}`;
      const seen = new Set();
      for (const line of decodeText(readFileSync(otoPath)).split(/\r?\n/)) {
        const m = line.match(/^([^=]+)=([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),([^,]*)/);
        if (!m) continue;
        stats.entries++;
        const [, file, alias, offsetMs, , cutoffMs] = m;
        const mora = moraOf(alias.trim() || file.replace(/\.wav$/i, ''));
        if (!mora || !mora.consonant || seen.has(mora.alias)) { stats.skipped++; continue; }
        seen.add(mora.alias);
        try {
          let wavPath = join(folder, file);
          if (!existsSync(wavPath)) {
            const mangled = cp949MangledName(file, folder);
            if (!mangled) throw new Error('missing wav');
            wavPath = join(folder, mangled);
          }
          const wav = readWav(wavPath);
          const sr = wav.sampleRate;
          const offset = Math.round((Number(offsetMs) / 1000) * sr);
          const cut = Number(cutoffMs);
          let end = cut < 0 ? offset + Math.round((-cut / 1000) * sr) : cut > 0 ? wav.samples.length - Math.round((cut / 1000) * sr) : wav.samples.length;
          end = Math.min(wav.samples.length, end + Math.round(0.05 * sr));
          const start = Math.max(0, offset - Math.round(0.15 * sr));
          if (end - start < sr * 0.15) throw new Error('too short');
          const family = E.BASE_JAPANESE_CONSONANTS.find(c => c.id === mora.consonant).family;
          const measurement = E.measureCv(wav.samples.slice(start, end), sr, family);
          if (!(measurement.noiseMs > 4 && measurement.noiseMs < 400 && measurement.vowelRmsDb > -50 && measurement.segmentation.vowelEnd - measurement.segmentation.vowelStart > sr * 0.08)) throw new Error('implausible measurement');
          const list = byConsonant.get(mora.consonant) ?? [];
          list.push({ bank: tag, alias: mora.alias, vowel: mora.vowel, measurement });
          byConsonant.set(mora.consonant, list);
          stats.used++;
        } catch {
          stats.failed++;
        }
      }
    }
  });
  for (const [id, refs] of byConsonant) {
    const med = median(refs.map(r => r.measurement.noiseMs));
    const mad = Math.max(5, median(refs.map(r => Math.abs(r.measurement.noiseMs - med))));
    const kept = refs.filter(r => Math.abs(r.measurement.noiseMs - med) <= Math.max(15, 3 * mad));
    stats.outliers += refs.length - kept.length;
    byConsonant.set(id, kept);
  }
  return { byConsonant, stats };
}

/** Command-line banks after the options; npm on Windows can't pass paths with spaces, so call node directly. */
export function parseArgs(argv, options) {
  const values = { ...options };
  const banks = [];
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].startsWith('--') ? argv[i].slice(2) : null;
    if (key && key in options) values[key] = argv[++i];
    else banks.push(argv[i]);
  }
  return { values, banks };
}
