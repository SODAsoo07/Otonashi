/**
 * Shared PCM shape. (OpenOtonashi's engine also defines its sidecar vowel-renderer types here;
 * Otonashi carries only what the app and the voicebank pipeline use.)
 */
export interface PcmBuffer {
  sampleRate: number;
  channels: [Float32Array];
}
