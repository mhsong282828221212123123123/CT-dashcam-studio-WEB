import { clamp } from 'es-toolkit';

import { parseTimestampSec, type ClipItem } from './clip-scanner';

import type { RealTeslaSEIDecoder, TelemetryData } from './sei-decoder';

export const createOverlayTransition = (
  shouldOpen: (sample: TelemetryData, wasOpen: boolean) => boolean,
  openingSeconds = 0.635,
  closingSeconds = 0.465,
) => {
  type Transition = { time: number; start: number; opening: boolean };
  const progressAt = (change: Transition, seconds: number) =>
    clamp(
      change.start + (seconds - change.time) / (change.opening ? openingSeconds : -closingSeconds),
      0,
      1,
    );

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
const pegasus = createOverlayTransition(({ ap_mode }) => emission(ap_mode) !== null, 1);
export const linkPegasusClips = pegasus.linkClips;

export type PegasusMotion = { progress: number; light: 'red' | 'green' | null; elapsed: number };

// Hold each mechanical pose for a fixed number of animation frames. Playback
// and export sample the same poses even when the source and output fps differ.
export const armorPose = (progress: number) => {
  const frame = Math.floor(progress * 24 + 1e-6);
  const track = (start: number, keys: number[]) => keys[clamp(frame - start, 0, keys.length - 1)];
  return {
    // Release the catch, hold under tension, then strike the stop and settle.
    lower: track(0, [0, 9, 9, 9, 52, 103, 95, 98]),
    center: track(6, [0, 10, 10, 10, 42, 89, 82, 86]),
    rail: track(12, [0, 0.12, 0.12, 0.43, 0.83, 1.04, 0.98, 1]),
    badge: track(18, [0, 0.23, 0.23, 1.09, 1]),
    frame,
  };
};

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
