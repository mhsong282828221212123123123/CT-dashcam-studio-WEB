import { describe, expect, it } from 'vitest';

import { CLASSIC_COLORS, pathColor, steeringPath, STUDIO_COLORS } from '../src/core/steering-path';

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
  it('holds straight through ±5 degrees and eases into turns on either side', () => {
    for (const speed of [10, 50, 130]) {
      for (const angle of [-5, -4, -0.5, 0, 1, 4.9, 5]) {
        expect(path(speed, angle)).toEqual(path(speed, 0));
      }
      expect(path(speed, 5.01)!.bend).toBeGreaterThan(0);
      expect(path(speed, 5.01)!.bend).toBeLessThan(0.01);
      expect(path(speed, -6)!.bend).toBe(-path(speed, 6)!.bend);
      expect(path(speed, 6)!.bend).toBeLessThan(path(speed, 10)!.bend);
      expect(path(speed, 10)!.bend).toBeLessThan(path(speed, 15)!.bend);
    }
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
