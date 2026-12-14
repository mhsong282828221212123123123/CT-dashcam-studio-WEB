import { describe, expect, it, vi } from 'vitest';

import { drawCockpit } from '../src/core/cockpit';
import { DEFAULT_RENDER_OPTIONS } from '../src/core/renderer';
import { DEFAULT_TELEMETRY, RealTeslaSEIDecoder } from '../src/core/sei-decoder';
import { pegasus } from '../src/core/speed-transition';

import type { ClipItem } from '../src/core/clip-scanner';

const clip = (time: string): ClipItem => ({
  id: time,
  safeId: time,
  folder: 'RecentClips',
  timestampStr: time,
  timestampRaw: '2026-11-09_' + time,
  cams: {},
  durationSec: 60,
  totalFrames: 2160,
});

const samples = (data: [number, number][]) => {
  const decoder = new RealTeslaSEIDecoder();
  decoder.sortedKeys = data.map(([, speed_kmh], i) => {
    decoder.telemetryCache.set(i, { ...DEFAULT_TELEMETRY, speed_kmh });
    return i;
  });
  decoder.setSampleTimes(Float64Array.from(data, ([time]) => time));
  return decoder;
};

const position = (decoder: RealTeslaSEIDecoder, time: number, clip?: ClipItem) => {
  const change = pegasus.transitionAt(decoder, time, 36, clip);
  return change ? pegasus.progressAt(change, time) : 0;
};

describe('Pegasus armor', () => {
  it('opens strictly above 100 km/h and retracts at 100 even on reverse seeks', () => {
    const run = samples([
      [0, 100],
      [1, 100.1],
      [2, 100],
    ]);
    expect(position(run, 2.5)).toBe(0);
    expect(position(run, 2.2325)).toBeCloseTo(0.5);
    expect(position(run, 1.9)).toBe(1);
    expect(position(run, 1.3175)).toBeCloseTo(0.5);
    expect(position(run, 0.9)).toBe(0);
  });

  it('continues a partial deployment only across adjacent clips', () => {
    const first = clip('22-10-00'),
      next = clip('22-11-00'),
      far = clip('22-15-00');
    const a = samples([
        [0, 98],
        [59.7, 112],
      ]),
      b = samples([
        [0, 115],
        [0.45, 99],
      ]);
    pegasus.linkClips(first, a, next, 36);
    pegasus.linkClips(first, a, far, 36);
    expect(position(b, 0, next)).toBeCloseTo(position(a, 60, first));
    expect(position(b, 0.4, next)).toBe(1);
    expect(position(b, 0, far)).toBe(0);
    expect(position(b, 1, next)).toBe(0);
  });
});

describe.each(['federation', 'axis', 'pegasus'] as const)('%s clock', (style) => {
  it('advances the recorded date at midnight and toggles both lines together', () => {
    const fillText = vi.fn();
    const context = new Proxy(
      {
        canvas: { width: 1672, height: 941 },
        fillText,
        createRadialGradient: () => ({ addColorStop: vi.fn() }),
      },
      { get: (obj, key) => Reflect.get(obj, key) ?? vi.fn() },
    ) as unknown as CanvasRenderingContext2D;
    const render = (timestamp: boolean) =>
      drawCockpit(
        context,
        style,
        { ...DEFAULT_TELEMETRY, speed_kmh: 53, ap_mode: 'FSD ACTIVE' },
        '2026-12-31 23:59:59',
        2,
        { ...DEFAULT_RENDER_OPTIONS, qr: false, map: false, timestamp },
        false,
        0,
      );
    render(true);
    const values = () => fillText.mock.calls.map(([s]) => s);
    expect(values()).toEqual(expect.arrayContaining(['2027-01-01', '00:00:01', '53', 'FSD']));
    fillText.mockClear();
    render(false);
    expect(values()).not.toContain('2027-01-01');
    expect(values()).not.toContain('00:00:01');
  });
});
