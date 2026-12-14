import type { TelemetryData } from './sei-decoder';
import type { TelemetryStyle } from './telemetry-style';

export const CLASSIC_COLORS = {
  MANUAL: '#e1d7d7',
  TACC: '#28b9ff',
  AUTOPILOT: '#2df56e',
  FSD: '#00dcff',
};

export const STUDIO_COLORS = {
  MANUAL: '#6e6e73',
  TACC: '#1f9d55',
  AUTOPILOT: '#226cff',
  FSD: '#7c4dff',
};

export const pathColor = (mode: string, style?: TelemetryStyle) => {
  const colors = style === 'studio' ? STUDIO_COLORS : CLASSIC_COLORS;
  // At 65% opacity over the sample's grey pavement this composites to about #2592bb.
  if (mode === 'FSD ACTIVE' || mode === 'FSD') return '#00a4e6';
  return Object.hasOwn(colors, mode) ? colors[mode as keyof typeof colors] : colors.MANUAL;
};

export const steeringPath = (width: number, height: number, speed: number, angle: number) => {
  if (!Number.isFinite(speed) || !Number.isFinite(angle) || speed <= 0) return null;
  // Screen-space perspective, calibrated to reach 38% of the front view at 50 km/h.
  const reach = speed / (speed + 20);
  const length = height * 0.532 * reach;
  const base = Math.min(width * 0.12, height * 0.26);
  const tip = base * (1 - 0.94 * reach);
  // Ignore small steering corrections and blend back to full curvature by 15°.
  const t = Math.min(1, (Math.abs(angle) - 5) / 10);
  const pathAngle = t <= 0 ? 0 : angle * t * t * (3 - 2 * t);
  const bend = width * 0.39 * Math.tanh(pathAngle * (0.005 + 0.011 * reach)) * Math.sqrt(reach);
  return { length, base, tip, bend };
};

export const drawSteeringPath = (
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  telemetry: TelemetryData,
  style?: TelemetryStyle,
) => {
  const path = steeringPath(width, height, telemetry.speed_kmh, telemetry.steering_deg);
  if (!path) return;
  const { length, base, tip, bend } = path;
  const center = width / 2;
  const end = center + bend;
  const top = height - length;
  const mid = height - length / 2;
  const half = (base + tip) / 2;
  const color = pathColor(telemetry.ap_mode, style);
  ctx.save();
  if (typeof ctx.filter === 'string') ctx.filter = 'none';
  const fill = ctx.createLinearGradient(0, height, 0, top);
  fill.addColorStop(0, color + 'a6');
  fill.addColorStop(0.58, color + 'a2');
  fill.addColorStop(0.84, color + '98');
  fill.addColorStop(0.93, color + '80');
  fill.addColorStop(0.97, color + '4a');
  fill.addColorStop(1, color + '00');
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.moveTo(center - base, height);
  ctx.quadraticCurveTo(center - half, mid, end - tip, top);
  ctx.lineTo(end + tip, top);
  ctx.quadraticCurveTo(center + half, mid, center + base, height);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
};
