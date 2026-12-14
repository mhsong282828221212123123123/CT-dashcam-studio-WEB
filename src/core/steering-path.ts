import type { RealTeslaSEIDecoder, TelemetryData } from './sei-decoder';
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

// [steering wheel degrees, path display degrees]
const PATH_ANGLES = [
  [1, 0],
  [2, 0.2],
  [3, 0.5],
  [4, 1.5],
  [5, 3],
  [7, 6],
  [10, 10],
] as const;

export const pathAngle = (angle: number) => {
  const magnitude = Math.abs(angle);
  if (magnitude <= 1) return 0;
  for (let i = 1; i < PATH_ANGLES.length; i++) {
    const [input, output] = PATH_ANGLES[i];
    if (magnitude > input) continue;
    const [from, start] = PATH_ANGLES[i - 1];
    const t = (magnitude - from) / (input - from);
    return Math.sign(angle) * (start + t * (output - start));
  }
  return angle;
};

// Sample the same centered 150 ms of source media on playback, seek and export.
export const smoothSteering = (
  decoder: RealTeslaSEIDecoder | null | undefined,
  seconds: number,
  fps: number,
  fallback: number,
) => {
  if (!decoder?.hasSeiData || !Number.isFinite(fallback)) return fallback;
  let sum = 0;
  let count = 0;
  for (let offsetMs = -70; offsetMs <= 70; offsetMs += 10) {
    const frame = decoder.getFrameIndexAtTime(seconds + offsetMs / 1000, fps);
    const angle = decoder.getFrameTelemetry(frame).steering_deg;
    if (!Number.isFinite(angle)) continue;
    sum += angle;
    count++;
  }
  return count ? sum / count : fallback;
};

export const steeringPath = (width: number, height: number, speed: number, angle: number) => {
  if (!Number.isFinite(speed) || !Number.isFinite(angle) || speed <= 0) return null;
  // Screen-space perspective, calibrated to reach 38% of the front view at 50 km/h.
  const reach = speed / (speed + 20);
  const length = height * 0.532 * reach;
  const base = Math.min(width * 0.12, height * 0.26);
  const tip = base * (1 - 0.94 * reach);
  const bend =
    width * 0.39 * Math.tanh(pathAngle(angle) * (0.005 + 0.011 * reach)) * Math.sqrt(reach);
  return { length, base, tip, bend };
};

export const drawSteeringPath = (
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  telemetry: TelemetryData,
  style?: TelemetryStyle,
  angle = telemetry.steering_deg,
) => {
  const path = steeringPath(width, height, telemetry.speed_kmh, angle);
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
