import { clamp } from 'es-toolkit';

import { DEFAULT_TELEMETRY } from '../sei-decoder';

import type { ModSpec } from './schema';

export const inspectionSamples = [0, 120, 240].map((speed, index) => ({
  ...DEFAULT_TELEMETRY,
  speed_kmh: speed,
  steering_deg: (index - 1) * 120,
  accel_pct: index === 2 ? 85 : 0,
  brake_applied: index === 1,
  brake_pct: index === 1 ? 100 : 0,
  left_blinker: index === 1,
  right_blinker: index === 2,
  ap_mode: ['MANUAL', 'AUTOPILOT', 'FSD ACTIVE'][index],
}));

export const inspectMod = ({ layout }: ModSpec) => {
  const hidden: string[] = [];
  const limited: string[] = [];
  for (const e of layout.elements) {
    if (!e.visible) continue;
    if (
      e.animation?.property === 'opacity' &&
      (!e.opacity || e.animation.values.every((v) => v <= 0))
    )
      hidden.push(e.id);
    const r = e.rotation;
    if (typeof r === 'number' || r.bind !== 'speed_kmh' || !r.multiply) continue;
    const angles = inspectionSamples.map((t) =>
      clamp(t.speed_kmh * r.multiply + r.offset, r.min, r.max),
    );
    const stop = ((r.multiply > 0 ? r.max : r.min) - r.offset) / r.multiply;
    if (stop >= 0 && stop < 240)
      limited.push(
        e.id +
          ' · ' +
          Number(stop.toFixed(1)) +
          ' km/h · ' +
          angles.map((v) => Number(v.toFixed(1)) + '°').join(' / '),
      );
  }
  return { hidden, limited };
};
