/** In-place iterative radix-2 FFT. `re` and `im` must have the same power-of-two length. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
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

/**
 * Averaged power spectrum (Welch, Hann window, 50% overlap) of `x`, bins 0..size/2.
 * A signal shorter than one frame is zero-padded into a single frame.
 */
export function powerSpectrum(x: Float32Array, size = 1024): Float64Array {
  const half = size / 2;
  const out = new Float64Array(half + 1);
  const win = new Float64Array(size);
  for (let i = 0; i < size; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1));
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const frames = x.length <= size ? 1 : Math.floor((x.length - size) / half) + 1;
  for (let f = 0; f < frames; f++) {
    re.fill(0);
    im.fill(0);
    const start = f * half;
    // A short signal gets a window matched to its own length so its edges taper too.
    const n = Math.min(size, x.length - start);
    for (let i = 0; i < n; i++) re[i] = x[start + i] * (n === size ? win[i] : 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / Math.max(1, n - 1)));
    fft(re, im);
    for (let k = 0; k <= half; k++) out[k] += re[k] * re[k] + im[k] * im[k];
  }
  for (let k = 0; k <= half; k++) out[k] /= frames;
  return out;
}
