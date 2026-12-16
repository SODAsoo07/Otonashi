
import React, { useRef, useEffect, useState, useMemo, memo, useCallback } from 'react';
import { EQBand } from '../types';
import { AudioUtils } from '../utils/audioUtils';

interface ParametricEQProps {
  bands: EQBand[];
  onChange: (bands: EQBand[]) => void;
  audioContext: AudioContext;
  playingSource: AudioNode | null; 
}

const CANVAS_W = 600;
const CANVAS_H = 240;
const MIN_LOG_FREQ = Math.log10(20);
const MAX_LOG_FREQ = Math.log10(20000);
const LOG_FREQ_SPAN = MAX_LOG_FREQ - MIN_LOG_FREQ;

const getX = (freq: number, w: number) =>
    ((Math.log10(Math.max(20, freq)) - MIN_LOG_FREQ) / LOG_FREQ_SPAN) * w;

const getY = (gain: number, h: number) => (1 - (gain + 20) / 40) * h;

const getFreqFromX = (x: number, w: number) =>
    Math.pow(10, (x / w) * LOG_FREQ_SPAN + MIN_LOG_FREQ);

const getGainFromY = (y: number, h: number) => (1 - y / h) * 40 - 20;

const ParametricEQ: React.FC<ParametricEQProps> = memo(({ bands, onChange, audioContext, playingSource }) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const analyserRef = useRef<AnalyserNode | null>(null);
    const spectrumDataRef = useRef<Uint8Array<ArrayBuffer> | null>(null);
    const [dragBandId, setDragBandId] = useState<number | null>(null);
    const animationFrameRef = useRef<number>(0);

    // Effect 1: Manage AnalyserNode lifecycle
    useEffect(() => {
        if (!audioContext) return;

        // Ensure analyser belongs to the current audioContext instance
        if (!analyserRef.current || analyserRef.current.context !== audioContext) {
            try {
                const newAnalyser = audioContext.createAnalyser();
                newAnalyser.fftSize = 512;
                newAnalyser.smoothingTimeConstant = 0.6;
                analyserRef.current = newAnalyser;
                spectrumDataRef.current = new Uint8Array(newAnalyser.frequencyBinCount);
            } catch (e) {
                console.error("ParametricEQ: Failed to create AnalyserNode:", e);
            }
        }
    }, [audioContext]);

    // Effect 2: Manage connection between playingSource and AnalyserNode
    useEffect(() => {
        const analyser = analyserRef.current;
        const source = playingSource;

        if (!analyser || !source) return;

        let isConnected = false;

        // CRITICAL CHECK: The source and destination nodes MUST share the same BaseAudioContext instance.
        // This check handles cases where nodes might come from different tabs or offline contexts.
        if (source.context === analyser.context) {
            try {
                source.connect(analyser);
                isConnected = true;
            } catch (e) {
                console.warn("ParametricEQ: Connection attempt failed despite context match:", e);
            }
        } else {
            console.debug("ParametricEQ: Context mismatch - ignoring connection attempt.", {
                sourceCtx: source.context,
                analyserCtx: analyser.context
            });
        }

        return () => {
            if (isConnected && source && analyser) {
                try {
                    if (source.context === analyser.context) {
                        source.disconnect(analyser);
                    }
                } catch (e) {
                    // Fail silently during cleanup
                }
            }
        };
    }, [playingSource]);

    // Precompute frequency response curve only when EQ bands or sampleRate change (not 60 times/sec).
    const eqCurveY = useMemo(() => {
        const sr = audioContext?.sampleRate || 44100;
        const step = 4;
        const count = Math.ceil(CANVAS_W / step);
        const ys = new Float32Array(count);
        const activeBands = bands.filter(b => b.on);
        for (let idx = 0; idx < count; idx++) {
            const x = idx * step;
            const f = getFreqFromX(x, CANVAS_W);
            let totalDB = 0;
            for (let i = 0; i < activeBands.length; i++) {
                const b = activeBands[i];
                try {
                    const mag = AudioUtils.getBiquadMagnitude(f, b.type, b.freq, b.gain, b.q, sr);
                    if (mag > 0) totalDB += 20 * Math.log10(mag);
                } catch { /* ignore invalid filter params */ }
            }
            ys[idx] = getY(totalDB, CANVAS_H);
        }
        return ys;
    }, [bands, audioContext]);

    const drawFrame = useCallback((withSpectrum: boolean) => {
        const canvas = canvasRef.current;
        if (!canvas || !audioContext) return;
        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) return;
        const w = canvas.width;
        const h = canvas.height;

        // Clear background
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(0, 0, w, h);

        // Grid lines (Logarithmic)
        ctx.strokeStyle = '#1e293b';
        ctx.lineWidth = 1;
        ctx.beginPath();
        [100, 1000, 10000].forEach(f => {
            const x = getX(f, w);
            ctx.moveTo(x, 0);
            ctx.lineTo(x, h);
        });
        ctx.moveTo(0, h / 2);
        ctx.lineTo(w, h / 2);
        ctx.stroke();

        // Live spectrum visualization only while audio is actively playing
        const analyser = analyserRef.current;
        if (withSpectrum && analyser && playingSource && playingSource.context === analyser.context) {
            const bufferLength = analyser.frequencyBinCount;
            if (!spectrumDataRef.current || spectrumDataRef.current.length !== bufferLength) {
                spectrumDataRef.current = new Uint8Array(bufferLength);
            }
            const dataArray = spectrumDataRef.current;
            analyser.getByteFrequencyData(dataArray);

            ctx.fillStyle = 'rgba(56, 189, 248, 0.15)';
            ctx.beginPath();
            ctx.moveTo(0, h);
            for (let i = 0; i < bufferLength; i++) {
                const f = (i * audioContext.sampleRate) / (2 * bufferLength);
                if (f < 20) continue;
                if (f > 20000) break;
                ctx.lineTo(getX(f, w), h - (dataArray[i] / 255) * h);
            }
            ctx.lineTo(w, h);
            ctx.fill();
        }

        // Cached EQ Frequency Response Curve
        ctx.beginPath();
        ctx.strokeStyle = '#60a5fa';
        ctx.lineWidth = 2;
        for (let idx = 0; idx < eqCurveY.length; idx++) {
            const x = idx * 4;
            const y = eqCurveY[idx];
            if (idx === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();

        // Band Handles (Interaction points)
        bands.forEach((b, i) => {
            const bx = getX(b.freq, w), by = getY(b.gain, h);
            ctx.beginPath();
            ctx.fillStyle = b.on ? (dragBandId === b.id ? '#fbbf24' : '#fff') : '#475569';
            ctx.arc(bx, by, 5, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#64748b';
            ctx.font = '9px Inter';
            ctx.fillText((i + 1).toString(), bx - 3, by - 10);
        });
    }, [bands, eqCurveY, audioContext, playingSource, dragBandId]);

    // Draw once whenever bands/drag/curve change; only run rAF loop while playing and visible.
    useEffect(() => {
        drawFrame(false);
        const analyser = analyserRef.current;
        if (!playingSource || !analyser || playingSource.context !== analyser.context) {
            return;
        }
        let cancelled = false;
        let lastFrameAt = 0;
        const loop = (now: number) => {
            if (cancelled) return;
            const canvas = canvasRef.current;
            const visible = Boolean(canvas && canvas.offsetParent !== null && document.visibilityState === 'visible');
            if (visible && now - lastFrameAt >= 32) {
                lastFrameAt = now;
                drawFrame(true);
            }
            animationFrameRef.current = requestAnimationFrame(loop);
        };
        animationFrameRef.current = requestAnimationFrame(loop);
        return () => {
            cancelled = true;
            cancelAnimationFrame(animationFrameRef.current);
        };
    }, [drawFrame, playingSource]);

    const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left, my = e.clientY - rect.top;
        const w = rect.width, h = rect.height;
        const hitRadius = e.pointerType === 'touch' ? 28 : 20;
        const hit = bands.find(b => Math.hypot(getX(b.freq, w) - mx, getY(b.gain, h) - my) < hitRadius);
        if (hit) {
            setDragBandId(hit.id);
            try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        }
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (dragBandId === null || !canvasRef.current) return;
        const rect = canvasRef.current.getBoundingClientRect();
        const mx = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
        const my = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
        const freq = getFreqFromX(mx, rect.width);
        const gain = getGainFromY(my, rect.height);
        onChange(bands.map(b => b.id === dragBandId ? { ...b, freq, gain: (b.type.includes('pass')) ? 0 : gain } : b));
    };

    const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (dragBandId !== null && canvasRef.current) {
            try { canvasRef.current.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
        }
        setDragBandId(null);
    };

    return (
        <canvas
            ref={canvasRef}
            width={CANVAS_W}
            height={CANVAS_H}
            className="w-full h-full cursor-crosshair rounded-lg bg-[#0f172a] shadow-inner border border-slate-700"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            style={{ touchAction: 'none' }}
            onDoubleClick={(e) => {
                const rect = canvasRef.current!.getBoundingClientRect();
                const hit = bands.find(b => Math.hypot(getX(b.freq, rect.width) - (e.clientX - rect.left), getY(b.gain, rect.height) - (e.clientY - rect.top)) < 20);
                if (hit) onChange(bands.map(b => b.id === hit.id ? { ...b, on: !b.on } : b));
            }}
        />
    );
});

export default ParametricEQ;
