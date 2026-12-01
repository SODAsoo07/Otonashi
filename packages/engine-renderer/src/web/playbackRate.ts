/**
 * Resample a buffer by playing it at `ratio` x speed: length becomes length / ratio and pitch
 * moves with it (tape-style). Moved from AudioUtils.applyStretch.
 */
export async function renderPlaybackRate(buffer: AudioBuffer, ratio: number): Promise<AudioBuffer> {
  const offline = new OfflineAudioContext(buffer.numberOfChannels, Math.max(1, Math.ceil(buffer.length / ratio)), buffer.sampleRate);
  const source = offline.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = ratio;
  source.connect(offline.destination);
  source.start(0);
  return await offline.startRendering();
}
