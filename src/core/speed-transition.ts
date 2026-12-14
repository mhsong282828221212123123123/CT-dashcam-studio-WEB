import { clamp } from 'es-toolkit';

import { parseTimestampSec, type ClipItem } from './clip-scanner';

import type { RealTeslaSEIDecoder } from './sei-decoder';

export const createSpeedTransition = (shouldOpen: (speed: number, wasOpen: boolean) => boolean) => {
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
      const wasOpen = previous?.opening ?? false;
      const opening = shouldOpen(speed, wasOpen);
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

export const pegasus = createSpeedTransition((speed) => speed > 100);
