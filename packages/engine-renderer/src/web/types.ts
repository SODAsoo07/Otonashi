/** Shared, JSON-serializable parameter pieces for the Web Audio renderers. */

export interface EqBandParams {
  on: boolean;
  type: BiquadFilterType;
  freq: number;
  q: number;
  gain: number;
}

/** A volume automation point: `t` is 0..1 of the clip length, `v` is linear gain. */
export interface VolumePoint {
  t: number;
  v: number;
}

export interface FormantBankParams {
  f1: number;
  f2: number;
  f3: number;
  f4: number;
  /** Q of the four peaking filters. */
  resonance: number;
}

export interface SingersFormantParams {
  enabled: boolean;
  freq: number;
  gain: number;
  q: number;
}

/** Chains enabled EQ bands after `input`; returns the last node. */
export function connectEqChain(ctx: BaseAudioContext, input: AudioNode, bands: EqBandParams[]): AudioNode {
  let node = input;
  for (const b of bands) {
    if (!b.on) continue;
    const f = ctx.createBiquadFilter();
    f.type = b.type;
    f.frequency.value = b.freq;
    f.Q.value = b.q;
    f.gain.value = b.gain;
    node.connect(f);
    node = f;
  }
  return node;
}

/**
 * Sums `sources` into `destination` with at most two inputs per node.
 *
 * Chromium adds a node's inputs in an order that can change between renders, and with three or
 * more inputs floating-point rounding then differs run to run. Two-input sums are order-free
 * (a + b === b + a), so a binary tree of unity-gain nodes keeps renders bit-identical.
 */
export function sumInto(ctx: BaseAudioContext, sources: AudioNode[], destination: AudioNode): void {
  let level = sources;
  while (level.length > 2) {
    const next: AudioNode[] = [];
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 >= level.length) {
        next.push(level[i]);
        continue;
      }
      const pair = ctx.createGain();
      level[i].connect(pair);
      level[i + 1].connect(pair);
      next.push(pair);
    }
    level = next;
  }
  level.forEach(node => node.connect(destination));
}

/** Strips UI-only fields (ids etc.) so params stay a plain, comparable shape. */
export function toEqBandParams(bands: ReadonlyArray<EqBandParams>): EqBandParams[] {
  return bands.map(({ on, type, freq, q, gain }) => ({ on, type, freq, q, gain }));
}
