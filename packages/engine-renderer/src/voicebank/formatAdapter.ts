import { arpasingReclist, arpasingRequiredAliases, buildArpasingVoicebankAsync } from './arpasing.js';
import type { BakedEntry } from './bake.js';
import {
  buildTandokuVoicebankAsync,
  type BuildOptions,
  type PreparedTandoku,
  type TandokuSettings,
  type VoicebankFile,
} from './build.js';
import type { VoicebankCheck } from './check.js';
import { buildCvvcVoicebankAsync, cvvcReclist, cvvcRequiredAliases } from './cvvc.js';
import { buildEnglishCpvVoicebankAsync, englishCpvRequiredAliases } from './englishCpv.js';
import { appendExtraPartsToFiles, buildExtraParts } from './extras.js';
import { JAPANESE_TANDOKU, type TandokuEntry } from './japanese.js';
import { KOREAN_CODA_LIST, KOREAN_TANDOKU } from './korean.js';
import { buildKoreanCpvVoicebankAsync, koreanCpvRequiredAliases } from './koreanCpv.js';
import { buildKoreanCvvcVoicebankAsync, koreanCvvcReclist } from './koreanCvvc.js';
import { buildKoreanVcvVoicebankAsync, koreanVcvReclist, koreanVcvRequiredAliases } from './koreanVcv.js';
import type { EasyFormatId, VoicebankLanguageId } from './languageAdapter.js';
import { decodeOtoText, parseOtoIni } from './otoParser.js';
import { buildVcvVoicebank, vcvReclist, vcvRequiredAliases } from './vcv.js';

/** A recording line exposed uniformly to the UI for auditioning, issue inspection, and per-line reroll. */
export interface BuiltBankLine {
  name: string;
  morae: string;
  samples: Float32Array;
  aliases: string[];
  rerollable: boolean;
}

export interface UnifiedVoicebankBuild {
  check: VoicebankCheck;
  gain: number;
  lines: BuiltBankLine[];
  files: (options?: BuildOptions) => Promise<VoicebankFile[] | null>;
}

export interface UnifiedBuildParams {
  prepared: PreparedTandoku;
  settings: TandokuSettings;
  language: VoicebankLanguageId;
  format: EasyFormatId;
  includeCc?: boolean;
  baked?: Record<string, BakedEntry>;
  options?: BuildOptions;
}

export interface VoicebankFormatAdapter {
  id: EasyFormatId;
  languages: readonly VoicebankLanguageId[];
  lineCount: number;
  aliasCount: number;
  buildAsync: (params: UnifiedBuildParams) => Promise<UnifiedVoicebankBuild | null>;
}

const lineFromCvvc = (l: {
  line: { name: string; morae: TandokuEntry[] };
  samples: Float32Array;
  otos: Array<{ oto: { alias: string } }>;
  rerollable?: boolean;
}): BuiltBankLine => ({
  name: l.line.name,
  morae: l.line.morae.length ? l.line.morae.map(m => m.alias).join('') : l.otos.map(o => o.oto.alias).join(' · '),
  samples: l.samples,
  aliases: l.otos.map(o => o.oto.alias),
  rerollable: l.rerollable !== false,
});

export const FORMAT_ADAPTERS: Record<EasyFormatId, VoicebankFormatAdapter> = {
  tandoku: {
    id: 'tandoku',
    languages: ['ja', 'ko'],
    lineCount: 0,
    aliasCount: JAPANESE_TANDOKU.length,
    buildAsync: async ({ prepared, settings, language, baked, options }) => {
      const entries = language === 'ko' ? KOREAN_TANDOKU : JAPANESE_TANDOKU;
      const r = await buildTandokuVoicebankAsync(
        prepared,
        settings,
        entries,
        baked ?? {},
        language === 'ko' ? 'ko-cv' : 'tandoku',
        options,
      );
      if (!r) return null;
      return { check: r.check, gain: r.gain, lines: [], files: r.filesAsync };
    },
  },
  cvvc: {
    id: 'cvvc',
    languages: ['ja'],
    lineCount: cvvcReclist().length,
    aliasCount: cvvcRequiredAliases().length,
    buildAsync: async ({ prepared, settings, baked, options }) => {
      const r = await buildCvvcVoicebankAsync(prepared, settings, baked ?? {}, undefined, options);
      if (!r) return null;
      return { check: r.check, gain: r.gain, lines: r.lines.map(lineFromCvvc), files: r.filesAsync };
    },
  },
  vcv: {
    id: 'vcv',
    languages: ['ja'],
    lineCount: vcvReclist().length,
    aliasCount: vcvRequiredAliases().length,
    buildAsync: async ({ prepared, settings, baked, options }) => {
      const r = await buildVcvVoicebank(prepared, settings, { ...options, baked });
      if (!r) return null;
      return { check: r.check, gain: r.gain, lines: r.lines.map(lineFromCvvc), files: r.filesAsync };
    },
  },
  'ko-cvvc': {
    id: 'ko-cvvc',
    languages: ['ko'],
    lineCount: koreanCvvcReclist().length + KOREAN_CODA_LIST.length + 1,
    aliasCount: 0,
    buildAsync: async ({ prepared, settings, includeCc, baked, options }) => {
      const r = await buildKoreanCvvcVoicebankAsync(prepared, settings, includeCc !== false, baked ?? {}, options);
      if (!r) return null;
      return { check: r.check, gain: r.gain, lines: r.lines.map(lineFromCvvc), files: r.filesAsync };
    },
  },
  'ko-vcv': {
    id: 'ko-vcv',
    languages: ['ko'],
    lineCount: koreanVcvReclist().length,
    aliasCount: koreanVcvRequiredAliases().length,
    buildAsync: async ({ prepared, settings, baked, options }) => {
      const r = await buildKoreanVcvVoicebankAsync(prepared, settings, { ...options, baked });
      if (!r) return null;
      return { check: r.check, gain: r.gain, lines: r.lines.map(lineFromCvvc), files: r.filesAsync };
    },
  },
  'ko-cpv': {
    id: 'ko-cpv',
    languages: ['ko'],
    lineCount: 0,
    aliasCount: koreanCpvRequiredAliases().length,
    buildAsync: async ({ prepared, settings, baked, options }) => {
      const r = await buildKoreanCpvVoicebankAsync(prepared, settings, baked ?? {}, options);
      if (!r) return null;
      return { check: r.check, gain: r.gain, lines: [], files: r.filesAsync };
    },
  },
  arpasing: {
    id: 'arpasing',
    languages: ['en'],
    lineCount: arpasingReclist().length,
    aliasCount: arpasingRequiredAliases().length,
    buildAsync: async ({ prepared, settings, baked, options }) => {
      const r = await buildArpasingVoicebankAsync(prepared, settings, { ...options, baked });
      if (!r) return null;
      return {
        check: r.check,
        gain: r.gain,
        lines: r.lines.map(l => ({
          name: l.line.name,
          morae: l.line.label,
          samples: l.samples,
          aliases: l.otos.map(o => o.oto.alias),
          rerollable: true,
        })),
        files: r.filesAsync,
      };
    },
  },
  'en-cpv': {
    id: 'en-cpv',
    languages: ['en'],
    lineCount: 0,
    aliasCount: englishCpvRequiredAliases().length,
    buildAsync: async ({ prepared, settings, options }) => {
      const r = await buildEnglishCpvVoicebankAsync(prepared, settings, options);
      if (!r) return null;
      return { check: r.check, gain: r.gain, lines: [], files: r.filesAsync };
    },
  },
};

export function getFormatAdapter(id: EasyFormatId): VoicebankFormatAdapter {
  return FORMAT_ADAPTERS[id] ?? FORMAT_ADAPTERS.tandoku;
}

export async function buildVoicebankUnifiedAsync(params: UnifiedBuildParams): Promise<UnifiedVoicebankBuild | null> {
  const built = await getFormatAdapter(params.format).buildAsync(params);
  if (!built || !params.settings.includeExtras) return built;
  const origFiles = built.files;
  let cached: VoicebankFile[] | null = null;
  return {
    ...built,
    files: async options => {
      if (cached) return cached;
      const base = await origFiles(options);
      if (!base) return null;
      const otoFile = base.find(f => f.path === 'oto.ini');
      const existingAliases = new Set<string>();
      if (otoFile) {
        const encoding = params.language === 'ja' ? 'shift_jis' : 'utf-8';
        for (const e of parseOtoIni(decodeOtoText(otoFile.bytes, encoding))) {
          existingAliases.add(e.alias);
        }
      }
      const extras = buildExtraParts(params.prepared, params.settings, params.language, existingAliases, built.gain);
      cached = appendExtraPartsToFiles(base, extras, params.settings);
      return cached;
    },
  };
}
