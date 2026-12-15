import { createOverlayTransition } from './overlay-transition';

import type { ClipItem } from './clip-scanner';
import type { RealTeslaSEIDecoder } from './sei-decoder';

export const speedZone = (speed: number) => (speed >= 140 ? 2 : speed >= 100 ? 1 : 0);
export const DIAL_SECTORS = 32;
export const DIAL_START_SEC = 0.61;
const DIAL_FULL_SEC = 0.85;
const SECONDS_PER_SECTOR = 3;
const EMPTY_SEC = DIAL_FULL_SEC + DIAL_SECTORS * SECONDS_PER_SECTOR;

// Use the source timeline for both preview and export, including seeks across cuts.
export const redDialFlashOn = (openingSec: number) => {
  const elapsed = openingSec - EMPTY_SEC + 1e-7;
  return elapsed >= 0 && Math.floor(elapsed * 4) % 2 === 0;
};

// Fractional during the initial fill, then whole segments on the media clock.
export const redDialSegments = (openingSec: number) => {
  if (openingSec <= DIAL_START_SEC) return 0;
  if (openingSec < DIAL_FULL_SEC) {
    const t = (openingSec - DIAL_START_SEC) / (DIAL_FULL_SEC - DIAL_START_SEC);
    return DIAL_SECTORS * t * t * (3 - 2 * t);
  }
  const spent = Math.floor((openingSec - DIAL_FULL_SEC + 1e-7) / SECONDS_PER_SECTOR);
  return Math.max(0, DIAL_SECTORS - spent);
};

const { transitionAt, progressAt, linkClips } = createOverlayTransition(
  ({ speed_kmh: speed }, wasOpen) =>
    Number.isFinite(speed) ? speed >= (wasOpen ? 100 : 120) : wasOpen,
);
export const linkBoosterClips = linkClips;

export const boosterMotion = (
  decoder: RealTeslaSEIDecoder | null | undefined,
  seconds: number,
  fps: number,
  speed: number,
  clip?: ClipItem,
) => {
  const last = transitionAt(decoder, seconds, fps, clip);
  if (!last)
    return {
      progress: !decoder?.sortedKeys.length && speed >= 120 ? 1 : 0,
      openingSec: 0,
    };
  const elapsed = seconds - last.time;
  return {
    progress: progressAt(last, seconds),
    openingSec: last.opening ? elapsed : 0,
  };
};
