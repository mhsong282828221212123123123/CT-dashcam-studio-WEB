import { clamp } from 'es-toolkit';

import { OpenStreetMapTileLoader } from '../map-loader';
import { DEFAULT_TELEMETRY, type TelemetryData, type RealTeslaSEIDecoder } from '../sei-decoder';
import {
  drawSteeringWheel,
  driveModeLabel,
  TELEMETRY_FONT,
  timestampParts,
} from '../telemetry-style';
import { drawCurvedMap } from './curved-map';
import { motionKey, type LoadedMod } from './package';

import type { ClipItem } from '../clip-scanner';
import type { RenderOptions } from '../renderer';
import type { ModElement, ModField, ModTransform } from './schema';

const rad = Math.PI / 180;
type Values = Partial<Record<ModField, string | number | boolean>>;
const transform = (v: ModTransform, data: Values) =>
  typeof v === 'number'
    ? v
    : clamp(Number(data[v.bind] ?? 0) * v.multiply + v.offset, v.min, v.max);
const enabledField = (key: ModField, options: RenderOptions) => {
  switch (key) {
    case 'speed_kmh':
    case 'speed_mph':
      return options.speed;
    case 'steering_deg':
      return options.steering;
    case 'brake_pct':
    case 'brake_applied':
    case 'accel_pct':
      return options.pedal;
    case 'left_blinker':
    case 'right_blinker':
    case 'blink_phase':
      return options.turn_signal;
    case 'heading':
      return options.map;
    case 'ap_mode':
    case 'is_fsd':
      return options.fsd;
    case 'recorded_time':
    case 'recorded_date':
      return options.timestamp;
    default:
      return true;
  }
};
const matches = (data: Values, condition: NonNullable<ModElement['when']>[number]) => {
  const actual = data[condition.bind];
  if (actual === undefined) return false;
  const { value, op } = condition;
  switch (op) {
    case 'eq':
      return actual === value;
    case 'neq':
      return actual !== value;
    case 'lt':
      return actual < value;
    case 'lte':
      return actual <= value;
    case 'gt':
      return actual > value;
    case 'gte':
      return actual >= value;
  }
};

export const interpolate = (values: number[], progress: number) => {
  const position = clamp(progress, 0, 1) * (values.length - 1);
  const i = Math.min(Math.floor(position), values.length - 2);
  return values[i] + (values[i + 1] - values[i]) * (position - i);
};

const paint = (
  c: CanvasRenderingContext2D,
  e: ModElement,
  mod: LoadedMod,
  data: Values,
  t: TelemetryData,
  options: RenderOptions,
  color: string,
) => {
  c.fillStyle = color;
  c.strokeStyle = color;
  switch (e.type) {
    case 'rect':
      c.beginPath();
      c.roundRect(-e.width / 2, -e.height / 2, e.width, e.height, e.radius);
      c.fill();
      break;
    case 'polygon':
      c.beginPath();
      for (const [x, y] of e.points) c.lineTo(x, y);
      c.closePath();
      c.fill();
      break;
    case 'circle':
      c.beginPath();
      c.arc(0, 0, e.radius, 0, 2 * Math.PI);
      c.fill();
      break;
    case 'image':
      c.drawImage(
        mod.images.get(e.asset)!,
        -e.pivot[0] * e.width,
        -e.pivot[1] * e.height,
        e.width,
        e.height,
      );
      break;
    case 'text': {
      let value = e.bind ? data[e.bind] : e.text;
      if (e.bind === 'ap_mode' && typeof value === 'string') {
        const label = value === 'FSD ACTIVE' ? 'FSD' : value;
        value = driveModeLabel(label, label, options.newDriveModeLabels);
      }
      const font =
        mod.faces.get(e.font)?.family ??
        (e.font === 'mono' ? 'monospace' : e.font === 'serif' ? 'serif' : TELEMETRY_FONT);
      c.font = e.weight + ' ' + e.fontSize + 'px ' + font;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      const label = typeof value === 'number' ? value.toFixed(e.digits) : String(value ?? '—');
      c.fillText(label + e.suffix, 0, 0, e.width);
      break;
    }
    case 'wheel':
      drawSteeringWheel(c, 0, 0, t.steering_deg, e.diameter / 73, color);
      break;
    case 'map': {
      const x = -e.width / 2,
        y = -e.height / 2;
      if (
        !e.curvature ||
        !(t.lat || t.lon) ||
        !drawCurvedMap(c, e.width, e.height, t, e.curvature)
      ) {
        OpenStreetMapTileLoader.drawMinimap(c, x, y, e.width, e.height, t.lat, t.lon, t.heading);
      }
      if (t.lat || t.lon) {
        c.fillStyle = '#000c';
        c.fillRect(x, -y - 21, e.width, 21);
        c.fillStyle = '#fff';
        c.textAlign = 'center';
        c.font = '14px sans-serif';
        c.textBaseline = 'middle';
        c.fillText('© OpenStreetMap contributors', 0, -y - 10, e.width);
      }
      break;
    }
    case 'bar':
    case 'arc': {
      const ratio = clamp((Number(data[e.bind] ?? e.min) - e.min) / (e.max - e.min), 0, 1);
      if (e.type === 'bar') {
        const segment = e.width / e.segments;
        const w = segment * (e.segments === 1 ? 1 : 0.85);
        for (let i = 0; i < e.segments; i++) {
          const x = -e.width / 2 + i * segment;
          c.fillStyle = e.track;
          c.fillRect(x, -e.height / 2, w, e.height);
          c.fillStyle = color;
          c.fillRect(x, -e.height / 2, w * clamp(ratio * e.segments - i, 0, 1), e.height);
        }
      } else {
        const angle = (e.start + (e.end - e.start) * ratio) * rad;
        c.lineWidth = e.thickness;
        c.strokeStyle = e.track;
        c.beginPath();
        c.arc(0, 0, e.radius, e.start * rad, e.end * rad, e.end < e.start);
        c.stroke();
        c.strokeStyle = color;
        c.beginPath();
        if (e.needle) {
          c.moveTo(0, 0);
          c.lineTo(Math.cos(angle) * e.radius, Math.sin(angle) * e.radius);
        } else c.arc(0, 0, e.radius, e.start * rad, angle, e.end < e.start);
        c.stroke();
      }
      break;
    }
  }
};

export const drawMod = (
  c: CanvasRenderingContext2D,
  mod: LoadedMod,
  t: TelemetryData,
  base: string,
  seconds: number,
  options: RenderOptions,
  decoder?: RealTeslaSEIDecoder | null,
  fps = 30,
  clip?: ClipItem,
) => {
  const [date, time] = timestampParts(base, seconds);
  const present = t !== DEFAULT_TELEMETRY;
  const data: Values = { media_time: seconds, has_telemetry: present };
  if (options.timestamp) {
    data.recorded_date = date;
    data.recorded_time = time;
  }
  if (present) {
    if (options.speed) {
      data.speed_kmh = t.speed_kmh;
      data.speed_mph = t.speed_kmh / 1.609344;
    }
    if (options.steering) data.steering_deg = t.steering_deg;
    if (options.pedal) {
      data.accel_pct = t.accel_pct;
      data.brake_pct = t.brake_pct;
      data.brake_applied = t.brake_applied;
    }
    if (options.turn_signal) {
      data.left_blinker = t.left_blinker;
      data.right_blinker = t.right_blinker;
      data.blink_phase = Math.floor(seconds * 3.5) % 2 === 0;
    }
    if (options.fsd) {
      data.ap_mode = t.ap_mode;
      data.is_fsd = t.ap_mode === 'FSD ACTIVE';
    }
    if (options.map) data.heading = t.heading;
  }
  const scale = c.canvas.width / 1920;
  c.save();
  c.translate(0, c.canvas.height - 1080 * scale);
  c.scale(scale, scale);
  const bottom = mod.spec.manifest.reservedBottom;
  c.fillStyle = '#090e16';
  c.fillRect(0, 1080 - bottom, 1920, bottom);
  for (const e of mod.spec.layout.elements) {
    if (!e.visible) continue;
    if (e.layouts && !e.layouts.includes(options.layout)) continue;
    if (e.when && !e.when.every((test) => matches(data, test))) continue;
    if (
      (e.type === 'map' && !options.map) ||
      (e.type === 'wheel' && (!options.steering || !present))
    )
      continue;
    if (e.type === 'text' && e.bind && !enabledField(e.bind, options)) continue;
    if (
      'bind' in e &&
      e.bind &&
      data[e.bind] === undefined &&
      (present || e.type !== 'text' || e.bind.startsWith('recorded_'))
    )
      continue;
    if ([e.rotation, e.dx, e.dy].some((v) => typeof v !== 'number' && data[v.bind] === undefined))
      continue;
    let x = e.x + transform(e.dx, data),
      y = e.y + transform(e.dy, data),
      angle = transform(e.rotation, data),
      opacity = e.opacity,
      zoom = 1;
    const a = e.animation;
    if (a) {
      let progress = ((seconds * 1000) % a.durationMs) / a.durationMs;
      if (a.trigger !== 'loop') {
        const motion = mod.motions.get(motionKey(a))!;
        const change = motion.transitionAt(decoder, seconds, fps, clip);
        const enabled = a.trigger === 'brake' ? options.pedal : options.fsd;
        const active =
          a.trigger === 'brake'
            ? t.brake_applied
            : t.ap_mode === 'FSD ACTIVE' || (a.trigger === 'assisted' && t.ap_mode === 'AUTOPILOT');
        progress =
          present && enabled ? (change ? motion.progressAt(change, seconds) : Number(active)) : 0;
      }
      const value = interpolate(a.values, progress);
      switch (a.property) {
        case 'x':
          x += value;
          break;
        case 'y':
          y += value;
          break;
        case 'rotation':
          angle += value;
          break;
        case 'scale':
          zoom = clamp(value, 0, 4);
          break;
        case 'opacity':
          opacity *= clamp(value, 0, 1);
          break;
      }
    }
    if (!opacity || !zoom) continue;
    c.save();
    c.translate(x, y);
    c.rotate(angle * rad);
    c.scale(zoom, zoom);
    c.globalAlpha = opacity;
    const color = e.color === 'accent' ? mod.accent : e.color;
    if (e.glow) {
      c.shadowColor = color;
      c.shadowBlur = e.glow * scale;
    }
    paint(c, e, mod, data, t, options, color);
    c.restore();
  }
  c.restore();
};
