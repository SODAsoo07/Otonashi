import type { EntryOverride, PreparedTandoku, TandokuSettings } from './build.js';
import type { VoicebankCheck } from './check.js';

/** Safe vowel duration (ms) applied when auto-fixing `short-vowel` (< 200 ms) warnings. */
export const AUTO_FIX_MIN_VOWEL_MS = 260;

/**
 * Tracks settings the user explicitly edited via sliders/toggles so Easy Mode's automatic
 * warning remediation never fights intentional creative choices.
 */
export interface ManualEditMask {
  /** Cell aliases whose `consonantGainDb` was manually edited by the user. */
  consonantGainAliases?: ReadonlySet<string>;
  /** Cell aliases whose `vowelMs` was manually edited by the user. */
  vowelMsAliases?: ReadonlySet<string>;
  /** True if the user manually chose `vowelMode` ('loop' / 'stretch'). */
  vowelModeManual?: boolean;
  /** True if the user manually adjusted the bank-wide `consonantGainDb` slider. */
  bankConsonantGainManual?: boolean;
}

export interface AutoFixSummary {
  /** Number of cells whose `consonantGainDb` was adjusted for `level-ratio`. */
  levelRatioFixed: number;
  /** Number of cells (or bank-wide vowelMs) expanded for `short-vowel`. */
  shortVowelFixed: number;
  /** True if `vowelMode` was switched to `'stretch'` for `source-not-sustained`. */
  stretchEnabled: boolean;
  /** Number of recording lines whose seed was adjusted for `seam` warnings. */
  seamFixed: number;
  /** Total count of automatic fixes applied. */
  total: number;
}

export interface AutoFixResult {
  settings: TandokuSettings;
  summary: AutoFixSummary;
  changed: boolean;
}

export function emptyAutoFixSummary(): AutoFixSummary {
  return { levelRatioFixed: 0, shortVowelFixed: 0, stretchEnabled: false, seamFixed: 0, total: 0 };
}

export function mergeAutoFixSummaries(a: AutoFixSummary | null, b: AutoFixSummary): AutoFixSummary {
  if (!a) return { ...b };
  const levelRatioFixed = a.levelRatioFixed + b.levelRatioFixed;
  const shortVowelFixed = a.shortVowelFixed + b.shortVowelFixed;
  const stretchEnabled = a.stretchEnabled || b.stretchEnabled;
  const seamFixed = a.seamFixed + b.seamFixed;
  return {
    levelRatioFixed,
    shortVowelFixed,
    stretchEnabled,
    seamFixed,
    total: levelRatioFixed + shortVowelFixed + (stretchEnabled ? 1 : 0) + seamFixed,
  };
}

function cleanOverride(ov: EntryOverride): EntryOverride | undefined {
  const next: EntryOverride = { ...ov };
  (Object.keys(next) as Array<keyof EntryOverride>).forEach(k => {
    if (next[k] === undefined) delete next[k];
  });
  return Object.keys(next).length === 0 ? undefined : next;
}

/**
 * Computes a non-destructive `TandokuSettings` patch that automatically resolves fixable
 * Easy Mode voicebank warnings (`level-ratio`, `short-vowel`, `source-not-sustained` when
 * stretchable, and shimmer `seam` warnings) while skipping baked cells and parameters the
 * user intentionally edited by hand.
 */
export function computeVoicebankAutoFix(
  check: VoicebankCheck,
  settings: TandokuSettings,
  prepared: PreparedTandoku,
  manual: ManualEditMask = {},
  lineNameByAlias?: ReadonlyMap<string, string>,
): AutoFixResult {
  const summary = emptyAutoFixSummary();
  if (check.warnings === 0) return { settings, summary, changed: false };

  let nextVowelMs = settings.vowelMs;
  let nextVowelMode = settings.vowelMode;
  let overrides: Record<string, EntryOverride> | null = null;
  let lineSeeds: Record<string, number> | null = null;

  const ensureOverrides = () => {
    if (!overrides) overrides = { ...settings.overrides };
    return overrides;
  };
  const ensureLineSeeds = () => {
    if (!lineSeeds) lineSeeds = { ...(settings.lineSeeds ?? {}) };
    return lineSeeds;
  };

  // 1. `source-not-sustained`: switch to 'stretch' mode if the tail is stretchable (>= 80 ms).
  const hasShortDefaultSource = check.issues.some(
    i => i.code === 'source-not-sustained' && !i.alias && !i.message.includes('['),
  );
  const tailStretchable =
    prepared.vowelSource.tail.length >= Math.round(prepared.vowelSource.sampleRate * 0.08);
  if (
    hasShortDefaultSource
    && !manual.vowelModeManual
    && nextVowelMode !== 'stretch'
    && tailStretchable
  ) {
    nextVowelMode = 'stretch';
    summary.stretchEnabled = true;
  }

  // 2. `short-vowel`: if global vowelMs is below 240 ms, fix it once bank-wide; otherwise per-cell.
  const shortIssues = check.issues.filter(i => i.code === 'short-vowel' && i.alias);
  if (shortIssues.length > 0) {
    const anyUnoverriddenShort = shortIssues.some(i => {
      const ov = settings.overrides[i.alias!];
      return !ov?.baked && ov?.vowelMs === undefined;
    });
    if (nextVowelMs < 240 && anyUnoverriddenShort) {
      nextVowelMs = AUTO_FIX_MIN_VOWEL_MS;
      summary.shortVowelFixed += shortIssues.filter(i => {
        const ov = settings.overrides[i.alias!];
        return !ov?.baked && ov?.vowelMs === undefined;
      }).length;
    }
    for (const issue of shortIssues) {
      const alias = issue.alias!;
      const ov = (overrides ?? settings.overrides)[alias];
      if (ov?.baked) continue;
      if (manual.vowelMsAliases?.has(alias)) continue;
      const curMs = ov?.vowelMs ?? nextVowelMs;
      if (curMs >= AUTO_FIX_MIN_VOWEL_MS) continue;
      const map = ensureOverrides();
      const updated = cleanOverride({ ...map[alias], vowelMs: AUTO_FIX_MIN_VOWEL_MS });
      if (updated) map[alias] = updated;
      else delete map[alias];
      summary.shortVowelFixed += 1;
    }
  }

  // 3. `level-ratio`: nudge per-cell `consonantGainDb` back inside the healthy family range.
  if (!manual.bankConsonantGainManual) {
    const seenLevelAliases = new Set<string>();
    for (const issue of check.issues) {
      if (issue.code !== 'level-ratio' || !issue.alias) continue;
      const alias = issue.alias;
      if (seenLevelAliases.has(alias)) continue;
      seenLevelAliases.add(alias);
      const ov = (overrides ?? settings.overrides)[alias];
      if (ov?.baked) continue;
      if (manual.consonantGainAliases?.has(alias)) continue;
      const ratioDb = issue.metrics?.ratioDb;
      const range = issue.metrics?.expectedRangeDb;
      if (ratioDb === undefined || !range) continue;
      const [lo, hi] = range;
      const margin = Math.min(2, (hi - lo) * 0.25);
      const target = ratioDb < lo ? lo + margin : hi - margin;
      const deltaDb = target - ratioDb;
      const curGain = ov?.consonantGainDb ?? 0;
      const rawNext = Math.max(-24, Math.min(24, Math.round((curGain + deltaDb) * 10) / 10));
      if (Math.abs(rawNext - curGain) < 0.2) continue;
      const map = ensureOverrides();
      const updated = cleanOverride({
        ...map[alias],
        consonantGainDb: Math.abs(rawNext) < 0.05 ? undefined : rawNext,
      });
      if (updated) map[alias] = updated;
      else delete map[alias];
      summary.levelRatioFixed += 1;
    }
  }

  // 4. `seam`: when no baked/tract/level cell overrides conflict with the bank vowel, try a
  // deterministic alternate line seed to resolve minor random loop-shimmer seams.
  if (lineNameByAlias && lineNameByAlias.size > 0) {
    const hasStructuralCellEdits = Object.values(settings.overrides).some(
      o => Boolean(o.baked || o.tract || o.level !== undefined),
    );
    if (!hasStructuralCellEdits) {
      const fixedLines = new Set<string>();
      for (const issue of check.issues) {
        if (issue.code !== 'seam' || !issue.alias) continue;
        const lineName = lineNameByAlias.get(issue.alias);
        if (!lineName || fixedLines.has(lineName)) continue;
        fixedLines.add(lineName);
        const seeds = ensureLineSeeds();
        const prev = seeds[lineName] ?? settings.seed;
        seeds[lineName] = ((prev * 1664525 + 1013904223) >>> 0) % 1_000_000_000;
        summary.seamFixed += 1;
      }
    }
  }

  summary.total =
    summary.levelRatioFixed
    + summary.shortVowelFixed
    + (summary.stretchEnabled ? 1 : 0)
    + summary.seamFixed;

  if (summary.total === 0) return { settings, summary, changed: false };

  const nextSettings: TandokuSettings = {
    ...settings,
    vowelMs: nextVowelMs,
    ...(nextVowelMode !== undefined ? { vowelMode: nextVowelMode } : {}),
    ...(overrides ? { overrides } : {}),
    ...(lineSeeds ? { lineSeeds } : {}),
  };
  return { settings: nextSettings, summary, changed: true };
}
