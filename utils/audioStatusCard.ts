import {
  ARCHETYPE_THEMES,
  type AudioStatusResult,
  type AudioStatusStatKey,
} from './audioStatusAnalyzer';
import { triggerBlobDownload } from './projectStorage';

export interface StatusCardOptions {
  fileName: string;
  title: string;
  archetypeLabel: string;
  sourceTag?: string | null;
  statLabels: Record<AudioStatusStatKey, string>;
  metaItems: Array<{ label: string; value: string }>;
  result: AudioStatusResult;
}

const STAT_ORDER: AudioStatusStatKey[] = ['power', 'brightness', 'harmonics', 'dynamics', 'grit'];

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let trimmed = text;
  while (trimmed.length > 1 && ctx.measureText(`${trimmed}...`).width > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed}...`;
}

function sanitizeFileBase(name: string): string {
  const withoutExt = name.replace(/\.[^.]+$/, '');
  const safe = withoutExt.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return safe || 'audio';
}

export async function downloadAudioStatusCardPng(options: StatusCardOptions): Promise<void> {
  const width = 920;
  const height = 520;
  const scale = 2;

  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.scale(scale, scale);

  const fontFamily = '"Pretendard", "Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", "Segoe UI", system-ui, sans-serif';

  const theme = ARCHETYPE_THEMES[options.result.archetype] ?? ARCHETYPE_THEMES.balanced;

  // Background
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, theme.softBg);
  bg.addColorStop(0.55, '#f8fafc');
  bg.addColorStop(1, '#f8fafc');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // Subtle decorative glow
  const glow = ctx.createRadialGradient(200, 120, 20, 200, 120, 320);
  glow.addColorStop(0, theme.glow);
  glow.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  // Card surface
  const cardX = 28;
  const cardY = 24;
  const cardW = width - 56;
  const cardH = height - 48;
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 8;
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 24);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.restore();

  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 24);
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Header band
  ctx.save();
  drawRoundedRect(ctx, cardX, cardY, cardW, 92, 24);
  ctx.clip();
  const headerGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + 92);
  headerGrad.addColorStop(0, theme.softBg);
  headerGrad.addColorStop(0.65, '#ffffff');
  headerGrad.addColorStop(1, theme.softBg);
  ctx.fillStyle = headerGrad;
  ctx.fillRect(cardX, cardY, cardW, 92);
  ctx.restore();

  ctx.beginPath();
  ctx.moveTo(cardX, cardY + 92);
  ctx.lineTo(cardX + cardW, cardY + 92);
  ctx.strokeStyle = '#f1f5f9';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Eyebrow + title
  ctx.font = `800 11px ${fontFamily}`;
  ctx.fillStyle = theme.stroke;
  ctx.textBaseline = 'top';
  ctx.fillText(`OTONASHI · ${options.title.toUpperCase()}`, cardX + 32, cardY + 22);

  // Source tag pill (optional)
  let nameMaxW = cardW - 64;
  if (options.sourceTag) {
    ctx.font = `800 11px ${fontFamily}`;
    const tagW = ctx.measureText(options.sourceTag).width + 20;
    const tagX = cardX + cardW - 32 - tagW;
    const tagY = cardY + 20;
    drawRoundedRect(ctx, tagX, tagY, tagW, 24, 12);
    ctx.fillStyle = theme.softBg;
    ctx.fill();
    ctx.fillStyle = theme.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(options.sourceTag, tagX + tagW / 2, tagY + 12.5);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    nameMaxW -= tagW + 16;
  }

  ctx.font = `900 24px ${fontFamily}`;
  ctx.fillStyle = '#0f172a';
  ctx.fillText(truncateText(ctx, options.fileName, nameMaxW), cardX + 32, cardY + 42);

  // Left panel: Pentagon radar chart
  const cx = cardX + 208;
  const cy = cardY + 266;
  const maxR = 112;
  const vertex = (index: number, ratio: number): [number, number] => {
    const angle = -Math.PI / 2 + (index * 2 * Math.PI) / 5;
    return [cx + Math.cos(angle) * maxR * ratio, cy + Math.sin(angle) * maxR * ratio];
  };

  drawRoundedRect(ctx, cardX + 28, cardY + 114, 360, 314, 20);
  ctx.fillStyle = '#f8fafc';
  ctx.fill();
  ctx.strokeStyle = '#f1f5f9';
  ctx.lineWidth = 1;
  ctx.stroke();

  const rings = [0.2, 0.4, 0.6, 0.8, 1];
  for (const r of rings) {
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const [x, y] = vertex(i, r);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    if (r === 1) {
      ctx.fillStyle = '#ffffff';
      ctx.fill();
    }
    ctx.strokeStyle = r === 1 ? '#cbd5e1' : '#e2e8f0';
    ctx.lineWidth = r === 1 ? 1.5 : 1;
    ctx.stroke();
  }

  // Axis lines
  for (let i = 0; i < 5; i++) {
    const [x, y] = vertex(i, 1);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(x, y);
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // Data polygon
  const ratios = STAT_ORDER.map((k) => Math.max(0.04, options.result.scores[k] / 100));
  ctx.beginPath();
  for (let i = 0; i < 5; i++) {
    const [x, y] = vertex(i, ratios[i]);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = theme.fill;
  ctx.fill();
  ctx.strokeStyle = theme.stroke;
  ctx.lineWidth = 2.8;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Dots
  for (let i = 0; i < 5; i++) {
    const [x, y] = vertex(i, ratios[i]);
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fillStyle = theme.stroke;
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // Labels & scores
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < 5; i++) {
    const key = STAT_ORDER[i];
    const [lx, ly] = vertex(i, 1.27);
    ctx.font = `800 13px ${fontFamily}`;
    ctx.fillStyle = '#334155';
    ctx.fillText(options.statLabels[key], lx, ly - 7);
    ctx.font = `900 13px ${fontFamily}`;
    ctx.fillStyle = theme.stroke;
    ctx.fillText(String(options.result.scores[key]), lx, ly + 10);
  }

  // Right panel: Archetype + bars + metadata
  const rx = cardX + 416;
  const rw = cardW - 444;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';

  drawRoundedRect(ctx, rx, cardY + 114, rw, 44, 14);
  ctx.fillStyle = theme.softBg;
  ctx.fill();
  ctx.font = `800 14px ${fontFamily}`;
  ctx.fillStyle = theme.text;
  ctx.textBaseline = 'middle';
  ctx.fillText(truncateText(ctx, options.archetypeLabel, rw - 32), rx + 16, cardY + 136);
  ctx.textBaseline = 'top';

  // Stat bars
  let by = cardY + 180;
  for (const key of STAT_ORDER) {
    const val = options.result.scores[key];
    ctx.font = `800 13px ${fontFamily}`;
    ctx.fillStyle = '#334155';
    ctx.textAlign = 'left';
    ctx.fillText(options.statLabels[key], rx, by);

    ctx.font = `900 13px ${fontFamily}`;
    ctx.fillStyle = theme.stroke;
    ctx.textAlign = 'right';
    ctx.fillText(String(val), rx + rw, by);

    ctx.textAlign = 'left';
    drawRoundedRect(ctx, rx, by + 20, rw, 10, 5);
    ctx.fillStyle = '#f1f5f9';
    ctx.fill();

    if (val > 0) {
      const fillW = Math.max(10, (rw * val) / 100);
      const barGrad = ctx.createLinearGradient(rx, by + 20, rx + fillW, by + 20);
      barGrad.addColorStop(0, theme.barStart);
      barGrad.addColorStop(1, theme.barEnd);
      drawRoundedRect(ctx, rx, by + 20, fillW, 10, 5);
      ctx.fillStyle = barGrad;
      ctx.fill();
    }

    by += 42;
  }

  // Metadata grid (3x2)
  const metaCols = 3;
  const metaGap = 10;
  const cellW = (rw - metaGap * (metaCols - 1)) / metaCols;
  const cellH = 44;
  const metaStartY = cardY + 394 - 58;
  options.metaItems.slice(0, 6).forEach((item, idx) => {
    const col = idx % metaCols;
    const row = Math.floor(idx / metaCols);
    const mx = rx + col * (cellW + metaGap);
    const my = metaStartY + row * (cellH + metaGap);

    drawRoundedRect(ctx, mx, my, cellW, cellH, 10);
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    ctx.strokeStyle = '#f1f5f9';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.font = `800 9px ${fontFamily}`;
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(item.label.toUpperCase(), mx + 10, my + 8);

    ctx.font = `800 12px ${fontFamily}`;
    ctx.fillStyle = '#1e293b';
    ctx.fillText(truncateText(ctx, item.value, cellW - 20), mx + 10, my + 22);
  });

  // Footer
  ctx.font = `700 10px ${fontFamily}`;
  ctx.fillStyle = '#94a3b8';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  ctx.fillText('Generated by OTONASHI', cardX + cardW - 28, cardY + cardH - 18);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) return;
  triggerBlobDownload(blob, `${sanitizeFileBase(options.fileName)}_status.png`);
}
