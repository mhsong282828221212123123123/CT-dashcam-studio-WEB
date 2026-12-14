import { describe, expect, it } from 'vitest';

import { DEFAULT_TELEMETRY, RealTeslaSEIDecoder } from '../src/core/sei-decoder';
import {
  CLASSIC_COLORS,
  pathAngle,
  pathColor,
  smoothSteering,
  steeringPath,
  STUDIO_COLORS,
} from '../src/core/steering-path';

describe('front steering path', () => {
  const path = (speed: number, angle = 0) => steeringPath(1920, 900, speed, angle);
  it('suppresses stopped and invalid samples', () => {
    expect(path(0)).toBeNull();
    expect(path(NaN)).toBeNull();
    expect(path(50, Infinity)).toBeNull();
  });
  it('extends toward the horizon and narrows with speed', () => {
    const slow = path(10)!;
    const fast = path(100)!;
    expect(fast.length).toBeGreaterThan(slow.length);
    expect(fast.tip).toBeLessThan(slow.tip);
    expect(path(50)!.length / 900).toBeCloseTo(0.38);
  });
  it('attenuates small corrections and preserves turns of 10 degrees or more', () => {
    for (const [input, output] of [
      [0, 0],
      [1, 0],
      [2, 0.2],
      [3, 0.5],
      [3.5, 1],
      [4, 1.5],
      [5, 3],
      [6, 4.5],
      [7, 6],
      [10, 10],
      [30, 30],
    ]) {
      expect(pathAngle(input)).toBeCloseTo(output);
      expect(pathAngle(-input)).toBeCloseTo(-output);
    }
    expect(path(50, -1)).toEqual(path(50));
    expect(path(50, 3)!.bend).toBeGreaterThan(0);
    expect(path(50, 3)!.bend).toBeLessThan(path(50, 5)!.bend);
  });
  it('smooths by source time across reordered samples without changing wheel telemetry', () => {
    const decoder = new RealTeslaSEIDecoder();
    decoder.hasSeiData = true;
    decoder.sortedKeys = [0, 1, 2, 3];
    decoder.setSampleTimes(Float64Array.from([0, 0.55, 0.5, 1]));
    for (const i of decoder.sortedKeys) {
      decoder.telemetryCache.set(i, { ...DEFAULT_TELEMETRY, steering_deg: i === 2 ? 9 : 0 });
    }
    const at = (t: number) => smoothSteering(decoder, t, 36, 0);
    expect(at(0.5)).toBeCloseTo(3);
    expect(at(0.63)).toBe(0);
    expect(at(0.42)).toBe(0);
    expect(smoothSteering(decoder, 0.5, 24, 9)).toBeCloseTo(3);
    expect(decoder.getFrameTelemetry(2).steering_deg).toBe(9);
    expect(smoothSteering(null, 0.5, 36, -3)).toBe(-3);
  });
  it('preserves steady steering at both ends of a clip without timestamps', () => {
    const decoder = new RealTeslaSEIDecoder();
    decoder.hasSeiData = true;
    decoder.sortedKeys = [0, 1];
    for (const i of decoder.sortedKeys) {
      decoder.telemetryCache.set(i, { ...DEFAULT_TELEMETRY, steering_deg: -3 });
    }
    for (const t of [0, 1 / 36]) expect(smoothSteering(decoder, t, 36, -3)).toBe(-3);
  });
  it('mirrors steering and keeps the tip in the front slot', () => {
    expect(path(50)!.bend).toBe(0);
    expect(path(50, 30)!.bend).toBeGreaterThan(0);
    expect(path(50, -30)!.bend).toBe(-path(50, 30)!.bend);
    const turn = path(200, 540)!;
    expect(turn.bend + turn.tip).toBeLessThan(960);
  });
  it('uses the pavement-adjusted blue for both FSD codes across themes', () => {
    for (const mode of ['FSD ACTIVE', 'FSD']) {
      expect(pathColor(mode, 'classic')).toBe('#00a4e6');
      expect(pathColor(mode, 'studio')).toBe('#00a4e6');
    }
  });
  it('matches the remaining active HUD colors', () => {
    for (const key of ['MANUAL', 'TACC', 'AUTOPILOT'] as const) {
      expect(pathColor(key, 'classic')).toBe(CLASSIC_COLORS[key]);
      expect(pathColor(key, 'studio')).toBe(STUDIO_COLORS[key]);
    }
  });
});
