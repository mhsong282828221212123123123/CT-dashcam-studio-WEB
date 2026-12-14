import { clamp } from 'es-toolkit';

import { parseTimestampSec, type ClipItem } from './clip-scanner';

import type { RealTeslaSEIDecoder } from './sei-decoder';

export const BOOST_THRESHOLDS = [
  100, 106, 111, 117, 123, 129, 134, 140, 147, 153, 160, 167, 173, 180, 187, 193, 200,
];
export const speedZone = (speed: number) => (speed >= 140 ? 2 : speed >= 100 ? 1 : 0);

type Transition = { time: number; start: number; opening: boolean };
const progressAt = (change: Transition, seconds: number) =>
  clamp(change.start + (seconds - change.time) / (change.opening ? 0.635 : -0.465), 0, 1);

// Sample time, not render order, determines the animation when seeking or exporting a selection.
// Only the transition at the cut survives release of the previous clip's decoder.
const starts = new WeakMap<ClipItem, Transition>();
const timelines = new WeakMap<
  RealTeslaSEIDecoder,
  { fps: number; initial?: Transition; changes: Transition[] }
>();
const buildTimeline = (decoder: RealTeslaSEIDecoder, fps: number, initial?: Transition) => {
  const times = decoder.sampleTimesSec;
  const keys = times
    ? [...decoder.sortedKeys].sort((a, b) => times[a] - times[b])
    : decoder.sortedKeys;
  const changes: Transition[] = initial ? [initial] : [];
  for (const frame of keys) {
    const speed = decoder.telemetryCache.get(frame)?.speed_kmh;
    if (speed === undefined || !Number.isFinite(speed)) continue;
    const previous = changes.at(-1);
    const opening = speed >= 120;
    if ((!opening && speed >= 100) || opening === (previous?.opening ?? false)) continue;
    const time = times?.[frame] ?? frame / fps;
    changes.push({ time, opening, start: previous ? progressAt(previous, time) : 0 });
  }
  return { changes, fps, initial };
};

const transitionAt = (
  decoder: RealTeslaSEIDecoder | null | undefined,
  seconds: number,
  fps: number,
  clip?: ClipItem,
) => {
  const initial = clip && starts.get(clip);
  if (!decoder?.sortedKeys.length) return initial;
  let timeline = timelines.get(decoder);
  if (!timeline || timeline.fps !== fps || timeline.initial !== initial) {
    timeline = buildTimeline(decoder, fps, initial);
    timelines.set(decoder, timeline);
  }
  return timeline.changes.findLast((change) => change.time <= seconds);
};

export const linkBoosterClips = (
  previous: ClipItem,
  decoder: RealTeslaSEIDecoder | null | undefined,
  next: ClipItem,
  fps: number,
) => {
  // Filenames have whole-second timestamps, while media durations are fractional.
  const elapsed = parseTimestampSec(next.timestampRaw) - parseTimestampSec(previous.timestampRaw);
  const end = previous.durationSec;
  if (!(elapsed > 0 && Math.abs(elapsed - end) <= 2)) return;
  const last = transitionAt(decoder, end, fps, previous);
  if (!last) {
    starts.delete(next);
    return;
  }
  // Retain elapsed time too: the rim light fades after the gauge is fully raised.
  starts.set(next, { ...last, time: last.time - end });
};

export const boosterMotion = (
  decoder: RealTeslaSEIDecoder | null | undefined,
  seconds: number,
  fps: number,
  speed: number,
  clip?: ClipItem,
) => {
  const last = transitionAt(decoder, seconds, fps, clip);
  if (!last) return { progress: !decoder?.sortedKeys.length && speed >= 120 ? 1 : 0, sweep: 0 };
  const elapsed = seconds - last.time;
  return {
    progress: progressAt(last, seconds),
    sweep: last.opening && elapsed < 0.95 ? clamp((elapsed - 0.15) / 0.8, 0, 1) : 0,
  };
};
