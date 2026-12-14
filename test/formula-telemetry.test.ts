import { describe, expect, it } from 'vitest';

import {
  BOOST_THRESHOLDS,
  boosterMotion,
  linkBoosterClips,
  redDialSegments,
  speedZone,
} from '../src/core/formula-boost';
import { DEFAULT_RENDER_OPTIONS, OverlayRenderer } from '../src/core/renderer';
import { DEFAULT_TELEMETRY, RealTeslaSEIDecoder } from '../src/core/sei-decoder';

import type { ClipItem } from '../src/core/clip-scanner';

const boosterProgress = (...args: Parameters<typeof boosterMotion>) =>
  boosterMotion(...args).progress;

const clip = (time: string, durationSec = 60): ClipItem => ({
  id: time,
  safeId: time,
  folder: 'RecentClips',
  timestampStr: time,
  timestampRaw: '2026-11-09_' + time,
  cams: {},
  durationSec,
  totalFrames: 2160,
});

const sample = (speeds: number[]) => {
  const decoder = new RealTeslaSEIDecoder();
  decoder.sortedKeys = speeds.map((speed_kmh, i) => {
    decoder.telemetryCache.set(i, { ...DEFAULT_TELEMETRY, speed_kmh });
    return i;
  });
  return decoder;
};
describe('Formula instruments', () => {
  it('uses two distinct boundaries and is independent of seek direction', () => {
    const decoder = sample([119, 120, 110, 100, 99, 119, 120]);
    const at = (s: number) => boosterProgress(decoder, s, 1, 0);
    expect(at(3.7)).toBe(1);
    expect(at(5.9)).toBe(0);
    expect(at(1.3175)).toBeCloseTo(0.5);
    expect(at(6.7)).toBe(1);
    expect(at(0.99)).toBe(0);
    expect(at(4.2325)).toBeCloseTo(0.5);
    expect(at(3.1)).toBe(1);
  });
  it('uses media timestamps with reordered samples and reverses mid-animation', () => {
    const decoder = sample([99, 99, 120, 110]);
    decoder.setSampleTimes(Float64Array.from([0, 2.3175, 2, 2.1]));
    expect(boosterProgress(decoder, 2.3175, 36, 99)).toBeCloseTo(0.5);
    expect(boosterProgress(decoder, 2.6, 36, 99)).toBe(0);
  });
  it('carries the deployed gauge across multiple files, seeks and decoder reloads', () => {
    const a = clip('13-59-00', 59.8);
    const b = clip('14-00-00');
    const c = clip('14-01-00');
    const middle = sample([110, 100, 119]);
    expect(boosterProgress(middle, 0, 1, 110, b)).toBe(0);
    linkBoosterClips(a, sample([121, 110]), b, 1);
    expect(boosterProgress(undefined, 0, 1, 0, b)).toBe(1);
    expect(boosterProgress(middle, 0, 1, 110, b)).toBe(1);
    linkBoosterClips(b, middle, c, 1);
    const last = sample([131, 100, 99]);
    expect(boosterProgress(last, 2.6, 1, 99, c)).toBe(0);
    expect(boosterProgress(last, 0, 1, 131, c)).toBe(1);
    expect(boosterProgress(last, 2.2325, 1, 99, c)).toBeCloseTo(0.5);
    expect(boosterProgress(sample([100]), 0, 1, 100, b)).toBe(1);
  });

  it('continues both animation directions at the exact cut without replaying them', () => {
    const a = clip('14-00-00');
    const b = clip('14-01-00');
    const c = clip('14-02-00');
    const opening = sample([110, 120]);
    opening.setSampleTimes(Float64Array.from([0, 59.6825]));
    const closing = sample([112, 99]);
    closing.setSampleTimes(Float64Array.from([0, 59.7675]));
    linkBoosterClips(a, opening, b, 36);
    expect(boosterProgress(closing, 0, 36, 112, b)).toBeCloseTo(0.5);
    expect(boosterProgress(closing, 0.32, 36, 112, b)).toBe(1);
    linkBoosterClips(b, closing, c, 36);
    const coasting = sample([110]);
    expect(boosterProgress(coasting, 0, 36, 110, c)).toBeCloseTo(0.5);
    expect(boosterProgress(coasting, 0.24, 36, 110, c)).toBe(0);
  });

  it('does not deploy from cruising speed alone, an unrelated session or a recording gap', () => {
    const a = clip('14-00-00');
    const b = clip('14-01-00');
    const coasting = sample([110]);
    linkBoosterClips(a, sample([130, 99]), b, 1);
    expect(boosterProgress(coasting, 0, 1, 110, b)).toBe(0);
    linkBoosterClips(a, sample([130]), b, 1);
    expect(boosterProgress(coasting, 0, 1, 110, clip('14-01-00'))).toBe(0);
    const later = clip('14-03-00');
    linkBoosterClips(a, sample([130]), later, 1);
    expect(boosterProgress(coasting, 0, 1, 110, later)).toBe(0);
  });

  it('sweeps once per opening and never flashes while closing or cruising', () => {
    const decoder = sample([119, 120, 130, 110, 99, 120]);
    const at = (time: number) => boosterMotion(decoder, time, 1, 0);
    expect(at(0.9).sweep).toBe(0);
    expect(at(1.55).sweep).toBeCloseTo(0.5);
    expect(at(1.8).progress).toBe(1);
    expect(at(1.8).sweep).toBeGreaterThan(0);
    expect(at(2.5).sweep).toBe(0);
    expect(at(3.5).sweep).toBe(0);
    expect(at(4.35).sweep).toBe(0);
    expect(at(5.55).sweep).toBeCloseTo(0.5);
    expect(at(1.55).sweep).toBeCloseTo(0.5);
  });

  it('carries the afterglow through a cut without restarting it', () => {
    const a = clip('14-00-00');
    const b = clip('14-01-00');
    const opening = sample([119, 125]);
    opening.setSampleTimes(Float64Array.from([0, 59.3]));
    linkBoosterClips(a, opening, b, 36);
    const next = sample([130]);
    expect(boosterMotion(next, 0, 36, 130, b).sweep).toBeCloseTo(0.6875);
    expect(boosterMotion(next, 0.3, 36, 130, b)).toMatchObject({ progress: 1, sweep: 0 });
    expect(boosterMotion(next, 0.3, 36, 130, b).openingSec).toBeCloseTo(1);
    const c = clip('14-02-00');
    linkBoosterClips(b, next, c, 36);
    const continued = boosterMotion(next, 0.4, 36, 130, c);
    expect(continued).toMatchObject({ progress: 1, sweep: 0 });
    expect(redDialSegments(continued.openingSec)).toBe(26);
    expect(redDialSegments(boosterMotion(next, 0.14, 36, 130, c).openingSec)).toBe(27);
    expect(boosterMotion(undefined, 0, 36, 130).sweep).toBe(0);
  });
  it('times the dial animation from the first opening, cancelling on retraction', () => {
    const decoder = sample([119, 120, 112, 130, 99, 120, 99]);
    const at = (s: number) => boosterMotion(decoder, s, 1, 0).openingSec;
    expect(at(2.6)).toBeCloseTo(1.6);
    expect(at(3.3)).toBeCloseTo(2.3);
    expect(at(4.2)).toBe(0);
    expect(at(5.5)).toBeCloseTo(0.5);
    expect(at(6.1)).toBe(0);
    expect(at(2.6)).toBeCloseTo(1.6);
  });
  it('expires one red sector per ten seconds after filling and never wraps', () => {
    expect(redDialSegments(0)).toBe(0);
    expect(redDialSegments(0.73)).toBeCloseTo(16);
    expect(redDialSegments(0.85)).toBe(32);
    for (let n = 1; n <= 32; n++) {
      const boundary = 0.85 + n * 10;
      expect(redDialSegments(boundary - 0.001)).toBe(33 - n);
      expect(redDialSegments(boundary)).toBe(32 - n);
    }
    expect(redDialSegments(1000)).toBe(0);
  });
  it('counts through cruising and seeking, then refills only after a fresh opening', () => {
    const decoder = sample([120, 100, 125, 99, 121]);
    decoder.setSampleTimes(Float64Array.from([0, 5, 12, 25, 30]));
    const at = (t: number) => redDialSegments(boosterMotion(decoder, t, 36, 0).openingSec);
    expect(at(22)).toBe(30);
    expect(at(11)).toBe(31);
    expect(at(25)).toBe(0);
    expect(at(31)).toBe(32);
    expect(at(22)).toBe(30);
  });
  it('fills the 17 LEDs through yellow and red without cycling', () => {
    expect([99, 100, 139, 140, 200].map(speedZone)).toEqual([0, 1, 1, 2, 2]);
    expect(
      [99, 100, 120, 139, 140, 199, 200].map(
        (speed) => BOOST_THRESHOLDS.filter((t) => speed >= t).length,
      ),
    ).toEqual([0, 1, 4, 7, 8, 16, 17]);
  });
  it('keeps the cockpit fixed regardless of column order and hides the bar with all layers off', () => {
    const options = {
      ...DEFAULT_RENDER_OPTIONS,
      telemetryStyle: 'formula',
      telemetryOrder: ['fsd', 'speed'],
    } as const;
    const base = {
      ...options,
      telemetryOrder: [...options.telemetryOrder],
      timestamp: false,
      fsd: false,
      turn_signal: false,
      steering: false,
      pedal: false,
      map: false,
      speed: false,
    };
    expect(OverlayRenderer.computeTelemetryLayout(base).bottomH).toBe(0);
    for (const key of ['speed', 'steering', 'turn_signal', 'map']) {
      const layout = OverlayRenderer.computeTelemetryLayout({ ...base, [key]: true }, 1280, 720);
      expect(layout.bottomH).toBe(120);
      expect(layout.boxes).toEqual([]);
    }
  });
});
