/** In-place iterative radix-2 FFT. `re` and `im` must have the same power-of-two length. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const halfLen = len >> 1;
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < halfLen; k++) {
        const a = i + k;
        const b = a + halfLen;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

const hannCache = new Map<number, Float64Array>();
const fftScratchCache = new Map<number, { re: Float64Array; im: Float64Array }>();

function getHannWindow(size: number): Float64Array {
  let win = hannCache.get(size);
  if (win) return win;
  win = new Float64Array(size);
  const inv = 1 / Math.max(1, size - 1);
  for (let i = 0; i < size; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i * inv);
  hannCache.set(size, win);
  return win;
}

function getFftScratch(size: number): { re: Float64Array; im: Float64Array } {
  let s = fftScratchCache.get(size);
  if (s) return s;
  s = { re: new Float64Array(size), im: new Float64Array(size) };
  fftScratchCache.set(size, s);
  return s;
}

/**
 * Averaged power spectrum (Welch, Hann window, 50% overlap) of `x`, bins 0..size/2.
 * A signal shorter than one frame is zero-padded into a single frame.
 */
export function powerSpectrum(x: Float32Array, size = 1024): Float64Array {
  const half = size >> 1;
  const out = new Float64Array(half + 1);
  const win = getHannWindow(size);
  const { re, im } = getFftScratch(size);
  const frames = x.length <= size ? 1 : Math.floor((x.length - size) / half) + 1;
  for (let f = 0; f < frames; f++) {
    re.fill(0);
    im.fill(0);
    const start = f * half;
    // A short signal gets a window matched to its own length so its edges taper too.
    const n = Math.min(size, x.length - start);
    if (n === size) {
      for (let i = 0; i < n; i++) re[i] = x[start + i] * win[i];
    } else {
      const inv = 1 / Math.max(1, n - 1);
      for (let i = 0; i < n; i++) re[i] = x[start + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i * inv));
    }
    fft(re, im);
    for (let k = 0; k <= half; k++) out[k] += re[k] * re[k] + im[k] * im[k];
  }
  const invFrames = 1 / frames;
  for (let k = 0; k <= half; k++) out[k] *= invFrames;
  return out;
}
