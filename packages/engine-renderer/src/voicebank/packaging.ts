import type { VoicebankFile } from './build.js';
import { otoLine } from './oto.js';
import { decodeOtoText, parseOtoIni, type ParsedOtoEntry } from './otoParser.js';
import { encodeShiftJis } from './sjis.js';

const utf8 = (text: string) => new TextEncoder().encode(text);

export interface VoicebankPackageExtras {
  encoding: 'shift_jis' | 'utf-8';
  /** Optional icon image bytes (e.g. PNG/BMP) written to the voicebank root. */
  iconBytes?: Uint8Array | null;
  iconFilename?: string | null;
  /** Optional sample audio bytes (`sample.wav`) written to the voicebank root. */
  sampleWavBytes?: Uint8Array | null;
  /** Optional user-edited oto.ini entries keyed by `filename||alias` (or exact `filename` for single-entry files). */
  otoOverrides?: Record<string, ParsedOtoEntry>;
}

export function otoOverrideKey(filename: string, alias: string): string {
  return `${filename.toLowerCase()}||${alias}`;
}

function updateCharacterTxt(text: string, updates: { image?: string; sample?: string }): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  let hasImage = false;
  let hasSample = false;

  const next = lines.map(line => {
    if (updates.image && /^image\s*=/i.test(line)) {
      hasImage = true;
      return `image=${updates.image}`;
    }
    if (updates.sample && /^sample\s*=/i.test(line)) {
      hasSample = true;
      return `sample=${updates.sample}`;
    }
    return line;
  });

  // Remove trailing empty line before appending missing fields so the file ends cleanly.
  while (next.length > 0 && next[next.length - 1] === '') next.pop();
  if (updates.image && !hasImage) next.push(`image=${updates.image}`);
  if (updates.sample && !hasSample) next.push(`sample=${updates.sample}`);
  return `${next.join(eol)}${eol}`;
}

function updateCharacterYaml(text: string, updates: { image?: string; sample?: string }): string {
  const lines = text.split(/\r?\n/);
  let hasImage = false;
  let hasSample = false;

  const next = lines.map(line => {
    if (updates.image && /^image\s*:/i.test(line)) {
      hasImage = true;
      return `image: ${JSON.stringify(updates.image)}`;
    }
    if (updates.sample && /^sample\s*:/i.test(line)) {
      hasSample = true;
      return `sample: ${JSON.stringify(updates.sample)}`;
    }
    return line;
  });

  while (next.length > 0 && next[next.length - 1] === '') next.pop();
  // Insert image/sample before `subbanks:` if present, keeping top-level metadata neat.
  const subbanksIdx = next.findIndex(l => /^subbanks\s*:/i.test(l));
  const insertLines: string[] = [];
  if (updates.image && !hasImage) insertLines.push(`image: ${JSON.stringify(updates.image)}`);
  if (updates.sample && !hasSample) insertLines.push(`sample: ${JSON.stringify(updates.sample)}`);
  if (insertLines.length > 0) {
    if (subbanksIdx >= 0) next.splice(subbanksIdx, 0, ...insertLines);
    else next.push(...insertLines);
  }
  return `${next.join('\n')}\n`;
}

/**
 * Applies user-edited `oto.ini` parameter overrides onto an encoded `oto.ini` buffer,
 * matching entries against either root-level or subfolder paths.
 */
export function applyOtoOverridesToBytes(
  otoBytes: Uint8Array,
  encoding: 'shift_jis' | 'utf-8',
  overrides: Record<string, ParsedOtoEntry>,
  folderPrefix = '',
): Uint8Array {
  const entries = parseOtoIni(decodeOtoText(otoBytes, encoding));
  let changed = false;
  const updated = entries.map(e => {
    const fullName = folderPrefix ? `${folderPrefix}/${e.filename}` : e.filename;
    const hit =
      overrides[otoOverrideKey(fullName, e.alias)] ??
      overrides[otoOverrideKey(e.filename, e.alias)] ??
      overrides[fullName.toLowerCase()] ??
      overrides[e.filename.toLowerCase()];
    if (!hit) return e;
    changed = true;
    return {
      ...e,
      offsetMs: hit.offsetMs,
      consonantMs: hit.consonantMs,
      cutoffMs: hit.cutoffMs,
      preutterMs: hit.preutterMs,
      overlapMs: hit.overlapMs,
    };
  });
  if (!changed) return otoBytes;
  const text = `${updated.map(otoLine).join('\r\n')}\r\n`;
  return encoding === 'shift_jis' ? encodeShiftJis(text) : utf8(text);
}

/**
 * Adds optional root-level icon + `sample.wav` to a built voicebank file list, updates
 * `character.txt` and `character.yaml` references, and applies any user `oto.ini` fine-tuning.
 * Safe for both single-pitch and multi-pitch subfolder layouts.
 */
export function applyVoicebankPackageExtras(
  baseFiles: VoicebankFile[],
  extras: VoicebankPackageExtras,
): VoicebankFile[] {
  const sjis = extras.encoding === 'shift_jis';
  const decodeMeta = (b: Uint8Array) =>
    new TextDecoder(sjis ? 'shift_jis' : 'utf-8').decode(b);
  const encodeMeta = (t: string) => (sjis ? encodeShiftJis(t) : utf8(t));

  const iconFilename = extras.iconBytes && extras.iconBytes.byteLength > 0
    ? (extras.iconFilename?.trim() || 'icon.png').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    : undefined;
  const hasSample = Boolean(extras.sampleWavBytes && extras.sampleWavBytes.byteLength > 0);
  const hasOverrides = Boolean(extras.otoOverrides && Object.keys(extras.otoOverrides).length > 0);

  if (!iconFilename && !hasSample && !hasOverrides) {
    return baseFiles;
  }

  const metaUpdates = {
    image: iconFilename,
    sample: hasSample ? 'sample.wav' : undefined,
  };

  let wroteCharTxt = false;
  let wroteCharYaml = false;
  const out: VoicebankFile[] = [];

  for (const file of baseFiles) {
    const low = file.path.toLowerCase();
    if (iconFilename && low === iconFilename.toLowerCase()) continue;
    if (hasSample && low === 'sample.wav') continue;

    if (low === 'character.txt' && (iconFilename || hasSample)) {
      wroteCharTxt = true;
      out.push({
        path: file.path,
        bytes: encodeMeta(updateCharacterTxt(decodeMeta(file.bytes), metaUpdates)),
      });
      continue;
    }
    if (low === 'character.yaml' && (iconFilename || hasSample)) {
      wroteCharYaml = true;
      out.push({
        path: file.path,
        bytes: utf8(updateCharacterYaml(new TextDecoder('utf-8').decode(file.bytes), metaUpdates)),
      });
      continue;
    }
    if (hasOverrides && (low === 'oto.ini' || low.endsWith('/oto.ini'))) {
      const slashIdx = file.path.lastIndexOf('/');
      const prefix = slashIdx >= 0 ? file.path.slice(0, slashIdx) : '';
      out.push({
        path: file.path,
        bytes: applyOtoOverridesToBytes(file.bytes, extras.encoding, extras.otoOverrides!, prefix),
      });
      continue;
    }
    out.push(file);
  }

  if (iconFilename && extras.iconBytes) {
    out.push({ path: iconFilename, bytes: extras.iconBytes });
  }
  if (hasSample && extras.sampleWavBytes) {
    out.push({ path: 'sample.wav', bytes: extras.sampleWavBytes });
  }
  if (!wroteCharTxt && (iconFilename || hasSample)) {
    out.push({
      path: 'character.txt',
      bytes: encodeMeta(updateCharacterTxt('', metaUpdates)),
    });
  }
  if (!wroteCharYaml && (iconFilename || hasSample)) {
    out.push({
      path: 'character.yaml',
      bytes: utf8(updateCharacterYaml('', metaUpdates)),
    });
  }

  return out;
}
