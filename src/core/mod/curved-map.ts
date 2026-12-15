import { OpenStreetMapTileLoader } from '../map-loader';

import type { TelemetryData } from '../sei-decoder';

// Three bounded surfaces, reused for preview and export. No per-frame pixel readback.
const surface = (w: number, h: number) => {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas.getContext('2d');
};
const buffers = (w: number, h: number) => {
  return { w, h, source: surface(w, h), rows: surface(w, h), output: surface(w, h) };
};
let cache: ReturnType<typeof buffers> | undefined;

let lastUsed = 0;
let cleanup: ReturnType<typeof setTimeout> | undefined;
const releaseIdle = () => {
  const remaining = 5000 - (performance.now() - lastUsed);
  if (remaining > 0) {
    cleanup = setTimeout(releaseIdle, remaining);
    return;
  }
  cache = undefined;
  cleanup = undefined;
};

// Stretch each scan line most along the central axes. Sampling a centered
// subrange keeps the vehicle centered and leaves no gaps at the edges.
const span = (i: number, count: number, size: number, strength: number) => {
  const u = (2 * i + 1) / count - 1;
  return size / (1 + strength * 0.18 * (1 - u * u));
};
export const drawCurvedMap = (
  c: CanvasRenderingContext2D,
  width: number,
  height: number,
  t: TelemetryData,
  strength: number,
) => {
  lastUsed = performance.now();
  cleanup ??= setTimeout(releaseIdle, 5000);
  const scale = Math.min(1, 640 / width, 400 / height);
  const w = Math.max(1, Math.round(width * scale)),
    h = Math.max(1, Math.round(height * scale));
  if (!cache || cache.w !== w || cache.h !== h) cache = buffers(w, h);
  const { source, rows, output } = cache;
  if (!source || !rows || !output) return false;
  source.setTransform(w / width, 0, 0, h / height, 0, 0);
  OpenStreetMapTileLoader.drawMinimap(source, 0, 0, width, height, t.lat, t.lon, t.heading);
  for (let j = 0; j < h; j++) {
    const s = span(j, h, w, strength);
    rows.drawImage(source.canvas, (w - s) / 2, j, s, 1, 0, j, w, 1);
  }
  for (let i = 0; i < w; i++) {
    const s = span(i, w, h, strength);
    output.drawImage(rows.canvas, i, (h - s) / 2, 1, s, i, 0, 1, h);
  }
  c.drawImage(output.canvas, -width / 2, -height / 2, width, height);
  return true;
};
