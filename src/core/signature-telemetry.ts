import { clamp } from 'es-toolkit';

import { i18n } from '@/i18n';

import { DEFAULT_TELEMETRY } from './sei-decoder';
import { pathColor } from './steering-path';
import { driveModeLabel, TELEMETRY_FONT, timestampParts } from './telemetry-style';

import type { RenderOptions } from './renderer';
import type { TelemetryData } from './sei-decoder';

// Speed and its flanking direction indicators move together as a single column.
export const SIGNATURE_WEIGHTS: Record<string, number> = {
  timestamp: 19,
  speed: 30,
  steering: 12,
  pedal: 21,
  fsd: 18,
};

const white = '#f7fbff';
const muted = '#aab8c5';
const blue = '#76d9ff';

const drawGauge = (ctx: CanvasRenderingContext2D, speed: number, size: number) => {
  ctx.save();
  ctx.translate(0, -80);
  ctx.scale(size / 530, 1);
  for (let i = 0; i <= 60; i++) {
    const angle = (i / 60 - 0.5) * 1.95;
    const major = i % 5 === 0;
    const width = major ? 4 : 3;
    ctx.save();
    ctx.translate(Math.sin(angle) * 227, (1 - Math.cos(angle)) * 93);
    ctx.rotate(Math.atan2(93 * Math.sin(angle), 227 * Math.cos(angle)));
    ctx.fillStyle = i * 160 < speed * 60 ? blue : '#526170';
    ctx.fillRect(-width / 2, 0, width, major ? 16 : 9);
    ctx.restore();
  }
  ctx.restore();
};

const arrow = (ctx: CanvasRenderingContext2D, x: number, on: boolean, size: number) => {
  ctx.save();
  ctx.translate(x, 5);
  ctx.scale(Math.sign(x) * size, size);
  ctx.fillStyle = on ? '#49f59b' : '#43515e';
  ctx.strokeStyle = on ? '#99ffca' : '#637381';
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(34, 0);
  ctx.lineTo(1, -27);
  ctx.quadraticCurveTo(-2, -29, -2, -25);
  ctx.lineTo(-2, -12);
  ctx.lineTo(-30, -12);
  ctx.quadraticCurveTo(-34, -12, -34, -8);
  ctx.lineTo(-34, 8);
  ctx.quadraticCurveTo(-34, 12, -30, 12);
  ctx.lineTo(-2, 12);
  ctx.lineTo(-2, 25);
  ctx.quadraticCurveTo(-2, 29, 1, 27);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
};

export const drawSignatureTelemetry = (
  ctx: CanvasRenderingContext2D,
  boxes: { key: string; x: number; y: number; width: number; height: number }[],
  telemetry: TelemetryData,
  baseDate: string,
  seconds: number,
  options: RenderOptions,
  scale: number,
  blink: boolean,
  drawWheel: (x: number, y: number, angle: number, size: number) => void,
) => {
  const present = telemetry !== DEFAULT_TELEMETRY;
  const text = (
    value: string,
    x: number,
    y: number,
    size: number,
    maxWidth: number,
    color = white,
    weight = 600,
  ) => {
    ctx.fillStyle = color;
    ctx.font = `${weight} ${size}px ${TELEMETRY_FONT}`;
    ctx.fillText(value, x, y, maxWidth);
  };
  for (const [index, box] of boxes.entries()) {
    const { x, y, width, height, key } = box;
    const w = width / scale;
    const edge = w / 2;
    ctx.save();
    ctx.translate(x + width / 2, y + height / 2);
    ctx.scale(scale, scale);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    if (key === options.draggingCol) {
      ctx.fillStyle = '#ffffff13';
      ctx.beginPath();
      ctx.roundRect(-edge + 4, -76, w - 8, 152, 18);
      ctx.fill();
    }
    if (index > 0 && (key === 'fsd' || key === 'pedal')) {
      ctx.fillStyle = '#ffffff24';
      ctx.fillRect(-edge, -48, 2, 96);
    }
    switch (key) {
      case 'timestamp': {
        const [date, time] = timestampParts(baseDate, seconds);
        text(date.replaceAll('-', '.'), 0, -32, 27, w - 32, muted);
        text(time, 0, 22, Math.min(51, w / 5), w - 30);
        break;
      }
      case 'fsd': {
        const mode = telemetry.ap_mode === 'FSD ACTIVE' ? 'FSD' : telemetry.ap_mode;
        const label = present ? driveModeLabel(mode, mode, options.newDriveModeLabels) : '—';
        const tint = !present ? muted : mode === 'FSD' ? blue : pathColor(mode);
        text(i18n.t('hud_drive_mode').toUpperCase(), 0, -32, 25, w - 30, muted);
        const size = Math.min(51, (w - 32) / (label.length * 0.65));
        text(label, 0, 22, size, w - 32, tint, 700);
        break;
      }
      case 'speed': {
        const size = Math.min(w, 530);
        if (options.speed) {
          const speed =
            present && Number.isFinite(telemetry.speed_kmh)
              ? Math.round(telemetry.speed_kmh)
              : null;
          drawGauge(ctx, speed ?? 0, size);
          text(String(speed ?? '—'), 0, 0, 96, size * 0.49);
          text('km/h', 0, 60, 28, size * 0.35, muted, 500);
        }
        if (options.turn_signal) {
          const d = options.speed ? size * 0.4 : 56;
          arrow(ctx, -d, blink && telemetry.left_blinker, size / 530);
          arrow(ctx, d, blink && telemetry.right_blinker, size / 530);
        }
        break;
      }
      case 'steering': {
        const angle =
          present && Number.isFinite(telemetry.steering_deg) ? telemetry.steering_deg : 0;
        drawWheel(0, 0, angle, Math.min(102, w * 0.7));
        break;
      }
      case 'pedal': {
        const acc = clamp(Math.round(telemetry.accel_pct), 0, 100);
        const brake = telemetry.brake_applied || telemetry.brake_pct > 0;
        const span = Math.min(w, 400);
        const track = span * 0.4;
        const row = (name: string, value: string, level: number, cy: number, color: string) => {
          text(name, -span * 0.335, cy, Math.min(27, span * 0.08), span * 0.175, muted);
          for (const [length, fill] of [
            [track, '#343b43'],
            [present ? track * level : 0, color],
          ] as const) {
            if (length <= 0) continue;
            ctx.fillStyle = fill;
            ctx.beginPath();
            ctx.roundRect(-track / 2, cy - 6, length, 12, 6);
            ctx.fill();
          }
          text(present ? value : '—', span * 0.335, cy, Math.min(27, span * 0.08), span * 0.215);
        };
        row('ACC', `${acc}%`, acc / 100, -25, '#63dfba');
        row('BRK', brake ? 'ON' : 'OFF', brake ? 1 : 0, 25, '#ff7064');
        break;
      }
    }
    ctx.restore();
  }
};
