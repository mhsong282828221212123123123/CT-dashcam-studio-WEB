import { clamp } from 'es-toolkit';

import type { RealTeslaSEIDecoder } from './sei-decoder';

export const BOOST_THRESHOLDS = [
  100, 106, 111, 117, 123, 129, 134, 140, 147, 153, 160, 167, 173, 180, 187, 193, 200,
];
export const speedZone = (speed: number) => (speed >= 140 ? 2 : speed >= 100 ? 1 : 0);

type Transition = { time: number; start: number; opening: boolean };
const progressAt = (change: Transition, seconds: number) =>
  clamp(change.start + (seconds - change.time) / (change.opening ? 0.635 : -0.465), 0, 1);

// Sample time, not render order, determines the animation when seeking or exporting a selection.
const timelines = new WeakMap<RealTeslaSEIDecoder, { fps: number; changes: Transition[] }>();
const buildTimeline = (decoder: RealTeslaSEIDecoder, fps: number) => {
  const times = decoder.sampleTimesSec;
  const keys = times
    ? [...decoder.sortedKeys].sort((a, b) => times[a] - times[b])
    : decoder.sortedKeys;
  const changes: Transition[] = [];
  for (const frame of keys) {
    const speed = decoder.telemetryCache.get(frame)?.speed_kmh;
    if (speed === undefined || !Number.isFinite(speed)) continue;
    const previous = changes.at(-1);
    const opening = speed >= 120;
    if ((!opening && speed >= 100) || opening === (previous?.opening ?? false)) continue;
    const time = times?.[frame] ?? frame / fps;
    changes.push({ time, opening, start: previous ? progressAt(previous, time) : 0 });
  }
  return { changes, fps };
};

export const boosterProgress = (
  decoder: RealTeslaSEIDecoder | null | undefined,
  seconds: number,
  fps: number,
  speed: number,
) => {
  if (!decoder?.sortedKeys.length) return speed >= 120 ? 1 : 0;
  let timeline = timelines.get(decoder);
  if (!timeline || timeline.fps !== fps) {
    timeline = buildTimeline(decoder, fps);
    timelines.set(decoder, timeline);
  }
  const last = timeline.changes.findLast((change) => change.time <= seconds);
  return last ? progressAt(last, seconds) : 0;
};
