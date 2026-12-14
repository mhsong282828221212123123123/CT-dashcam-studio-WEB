import { clamp } from 'es-toolkit';

import { parseTimestampSec, type ClipItem } from './clip-scanner';

import type { RealTeslaSEIDecoder, TelemetryData } from './sei-decoder';

export const createOverlayTransition = (
  shouldOpen: (sample: TelemetryData, wasOpen: boolean) => boolean,
) => {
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
      const sample = decoder.telemetryCache.get(frame);
      if (!sample) continue;
      const previous = changes.at(-1);
      const wasOpen = previous?.opening ?? false;
      const opening = shouldOpen(sample, wasOpen);
      if (opening === wasOpen) continue;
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

  const linkClips = (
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
    // Keep the original trigger time so a cut never restarts a transition.
    starts.set(next, { ...last, time: last.time - end });
  };

  return { transitionAt, progressAt, linkClips };
};

const emission = (mode: string) => {
  if (mode === 'AUTOPILOT') return 'red';
  if (mode === 'FSD ACTIVE' || mode === 'FSD') return 'green';
  return null;
};

// Changing between assisted modes switches the emitters without cycling the armor.
const pegasus = createOverlayTransition(({ ap_mode }) => emission(ap_mode) !== null);
export const linkPegasusClips = pegasus.linkClips;

export type PegasusMotion = { progress: number; light: 'red' | 'green' | null; elapsed: number };
export const pegasusMotion = (
  decoder: RealTeslaSEIDecoder | null | undefined,
  seconds: number,
  fps: number,
  mode: string,
  clip?: ClipItem,
): PegasusMotion => {
  const light = emission(mode);
  const change = pegasus.transitionAt(decoder, seconds, fps, clip);
  const progress = change
    ? pegasus.progressAt(change, seconds)
    : Number(!decoder?.sortedKeys.length && light !== null);
  return {
    progress,
    light,
    elapsed: change ? seconds - change.time : seconds,
  };
};
