import { useEffect, useState } from 'react';
import {
  KOREAN_CODAS,
  KOREAN_ONSETS,
  findConsonantPreset,
  sanitizeConsonantSpec,
  type ConsonantSpec,
} from '../../packages/engine-renderer/src/consonant';

/**
 * The consonant generator's custom consonants and preset edits, kept in this browser between
 * visits and shared with the C-V synth (which hears changes as they are made).
 */
const WORKBENCH_KEY = 'otonashi-consonant-workbench-v1';
const WORKBENCH_EVENT = 'otonashi-consonant-workbench';

export interface ConsonantWorkbench {
  customs: ConsonantSpec[];
  edits: Record<string, ConsonantSpec>;
}

export const isPresetConsonantId = (id: string) => Boolean(findConsonantPreset(id) || KOREAN_ONSETS[id] || KOREAN_CODAS[id]);

export function loadWorkbench(): ConsonantWorkbench {
  try {
    const raw = window.localStorage.getItem(WORKBENCH_KEY);
    if (!raw) return { customs: [], edits: {} };
    const v = JSON.parse(raw) as Partial<ConsonantWorkbench>;
    const customs: ConsonantSpec[] = [];
    for (const c of Array.isArray(v.customs) ? v.customs : []) {
      const spec = sanitizeConsonantSpec(c);
      if (spec && !isPresetConsonantId(spec.id) && !customs.some(x => x.id === spec.id)) customs.push(spec);
    }
    const edits: Record<string, ConsonantSpec> = {};
    for (const c of Object.values(v.edits && typeof v.edits === 'object' ? v.edits : {})) {
      const spec = sanitizeConsonantSpec(c);
      if (spec && findConsonantPreset(spec.id)) edits[spec.id] = spec;
    }
    return { customs, edits };
  } catch {
    return { customs: [], edits: {} };
  }
}

export function saveWorkbench(workbench: ConsonantWorkbench): void {
  try {
    window.localStorage.setItem(WORKBENCH_KEY, JSON.stringify(workbench));
  } catch {
    /* storage unavailable: the page keeps working without it */
  }
  window.dispatchEvent(new Event(WORKBENCH_EVENT));
}

/** The workbench, updated whenever the generator (this tab or another) saves it. */
export function useConsonantWorkbench(): ConsonantWorkbench {
  const [workbench, setWorkbench] = useState(loadWorkbench);
  useEffect(() => {
    const reload = () => setWorkbench(loadWorkbench());
    const onStorage = (e: StorageEvent) => { if (e.key === WORKBENCH_KEY) reload(); };
    window.addEventListener(WORKBENCH_EVENT, reload);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(WORKBENCH_EVENT, reload);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  return workbench;
}
