import { describe, expect, it } from 'vitest';

import { BOOST_THRESHOLDS, boosterProgress, speedZone } from '../src/core/formula-boost';
import { DEFAULT_RENDER_OPTIONS, OverlayRenderer } from '../src/core/renderer';
import { DEFAULT_TELEMETRY, RealTeslaSEIDecoder } from '../src/core/sei-decoder';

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
