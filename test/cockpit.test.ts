import { describe, expect, it, vi } from 'vitest';

import { drawCockpit } from '../src/core/cockpit';
import { armorPose, linkPegasusClips, pegasusMotion } from '../src/core/overlay-transition';
import { drawPegasusParticles } from '../src/core/pegasus-particles';
import { DEFAULT_RENDER_OPTIONS } from '../src/core/renderer';
import { DEFAULT_TELEMETRY, RealTeslaSEIDecoder } from '../src/core/sei-decoder';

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

const samples = (data: [number, string, number][]) => {
  const decoder = new RealTeslaSEIDecoder();
  decoder.sortedKeys = data.map(([, ap_mode, speed_kmh], i) => {
    decoder.telemetryCache.set(i, { ...DEFAULT_TELEMETRY, ap_mode, speed_kmh });
    return i;
  });
  decoder.setSampleTimes(Float64Array.from(data, ([time]) => time));
  return decoder;
};

const position = (decoder: RealTeslaSEIDecoder, time: number, clip?: ClipItem) => {
  return pegasusMotion(decoder, time, 36, 'AUTOPILOT', clip).progress;
};

describe('Pegasus armor', () => {
  it('holds each latch, locks the lower plates first and deploys the badge last', () => {
    const at = (frame: number) => armorPose(frame / 24);
    expect(at(0)).toMatchObject({ lower: 0, center: 0, rail: 0, badge: 0 });
    expect(at(1).lower).toBe(at(3).lower);
    expect(at(5).lower).toBeGreaterThan(at(7).lower);
    expect(at(5).center).toBe(0);
    expect(at(11).center).toBeGreaterThan(at(13).center);
    expect(at(11).rail).toBe(0);
    expect(at(17).rail).toBeGreaterThan(1);
    expect(at(17).badge).toBe(0);
    expect(at(24)).toMatchObject({ lower: 98, center: 86, rail: 1, badge: 1 });
  });
  it('reverses an unfinished sequence from the same pose', () => {
    const run = samples([
      [0, 'AUTOPILOT', 50],
      [0.4, 'TACC', 50],
      [0.493, 'FSD ACTIVE', 50],
    ]);
    expect(position(run, 0.4)).toBeCloseTo(0.4);
    expect(position(run, 0.493)).toBeCloseTo(0.2);
    expect(position(run, 0.593)).toBeCloseTo(0.3);
  });
  it('stays folded at high speed in Manual and TACC and opens at zero speed in Autopilot', () => {
    const run = samples([
      [0, 'MANUAL', 150],
      [0.4, 'TACC', 150],
      [1, 'AUTOPILOT', 0],
      [2, 'TACC', 160],
    ]);
    expect(position(run, 2.5)).toBe(0);
    expect(position(run, 2.2325)).toBeCloseTo(0.5);
    expect(position(run, 2)).toBe(1);
    expect(position(run, 1.5)).toBeCloseTo(0.5);
    expect(position(run, 0.9)).toBe(0);
  });

  it('keeps the same motion and animation clock across Autopilot and FSD', () => {
    const run = samples([
      [0, 'AUTOPILOT', 25],
      [0.2, 'FSD ACTIVE', 0],
      [1, 'AUTOPILOT', 160],
      [2, 'MANUAL', 160],
    ]);
    expect(pegasusMotion(run, 0.1, 36, 'AUTOPILOT').light).toBe('red');
    expect(pegasusMotion(run, 0.5, 36, 'FSD ACTIVE').progress).toBeCloseTo(0.5);
    expect(pegasusMotion(run, 0.8, 36, 'FSD ACTIVE')).toEqual({
      light: 'green',
      progress: 0.8,
      elapsed: 0.8,
    });
    expect(pegasusMotion(run, 1, 36, 'AUTOPILOT')).toEqual({
      light: 'red',
      progress: 1,
      elapsed: 1,
    });
    expect(pegasusMotion(run, 2.5, 36, 'MANUAL').progress).toBe(0);
    expect(pegasusMotion(run, 0.8, 36, 'FSD ACTIVE').light).toBe('green');
  });

  it.each([
    ['FSD ACTIVE', 'green'],
    ['FSD', 'green'],
    ['AUTOPILOT', 'red'],
    ['TACC', null],
    ['MANUAL', null],
    ['', null],
  ] as const)('uses the raw %s mode for a still preview', (mode, light) => {
    expect(pegasusMotion(null, 4, 36, mode)).toEqual({
      light,
      progress: Number(!!light),
      elapsed: 4,
    });
  });

  it('continues a partial deployment only across adjacent clips', () => {
    const first = clip('22-10-00'),
      next = clip('22-11-00'),
      far = clip('22-15-00');
    const a = samples([
        [0, 'TACC', 145],
        [59.7, 'FSD ACTIVE', 55],
      ]),
      b = samples([
        [0, 'AUTOPILOT', 51],
        [0.45, 'MANUAL', 155],
      ]);
    linkPegasusClips(first, a, next, 36);
    linkPegasusClips(first, a, far, 36);
    expect(position(b, 0, next)).toBeCloseTo(position(a, 60, first));
    expect(pegasusMotion(b, 0, 36, 'AUTOPILOT', next).elapsed).toBeCloseTo(0.3);
    expect(position(b, 0.4, next)).toBeCloseTo(0.7);
    expect(armorPose(position(b, 0, next))).toEqual(armorPose(position(a, 60, first)));
    expect(armorPose(position(b, 0.4, next)).rail).toBeGreaterThan(0);
    expect(position(b, 0, far)).toBe(0);
    expect(position(b, 1, next)).toBe(0);
  });
});

describe('Axis mono-eye', () => {
  it.each([
    [-90, true],
    [0, true],
    [75, true],
    [70, false],
  ] as const)('aligns both reflections at %i degrees with steering %s', (angle, steering) => {
    const translate = vi.fn();
    const gradient = vi.fn(() => ({ addColorStop: vi.fn() }));
    const context = new Proxy(
      { canvas: { width: 1672, height: 941 }, translate, createRadialGradient: gradient },
      { get: (obj, key) => Reflect.get(obj, key) ?? vi.fn() },
    ) as unknown as CanvasRenderingContext2D;
    drawCockpit(
      context,
      'axis',
      { ...DEFAULT_TELEMETRY, steering_deg: angle },
      '2026-12-14 00:00:00',
      0,
      { ...DEFAULT_RENDER_OPTIONS, map: false, qr: false, steering },
      false,
    );
    const eye = 836 + 163 * Math.tanh(steering ? angle / 47 : 0);
    expect(gradient).toHaveBeenCalledWith(eye, 771, 0, eye, 771, 27);
    const highlights = translate.mock.calls.filter(([x]) => x === eye).map(([, y]) => y);
    expect(highlights.some((y) => y >= 726 && y <= 732)).toBe(true);
    expect(highlights.some((y) => y >= 804 && y <= 806)).toBe(true);
  });
});

describe.each(['federation', 'axis', 'pegasus'] as const)('%s clock', (style) => {
  it('advances the recorded date at midnight and toggles both lines together', () => {
    const fillText = vi.fn();
    const context = new Proxy(
      {
        canvas: { width: 1672, height: 941 },
        fillText,
        createLinearGradient: () => ({ addColorStop: vi.fn() }),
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
        pegasusMotion(null, 2, 36, 'FSD ACTIVE'),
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

it('emits repeatable mode-colored particles only while opening', () => {
  const positions: number[][] = [];
  const colors = new Set<string>();
  const context = new Proxy(
    {
      translate: (x: number, y: number) => positions.push([x, y]),
      createRadialGradient: () => ({
        addColorStop: (_: number, color: string) => colors.add(color),
      }),
    },
    { get: (obj, key) => Reflect.get(obj, key) ?? (() => {}) },
  ) as unknown as CanvasRenderingContext2D;
  const sample = (light: 'green' | 'red' | null, progress: number) => {
    positions.length = 0;
    colors.clear();
    drawPegasusParticles(context, { light, progress, elapsed: progress });
    return positions.slice();
  };
  expect(sample(null, 0.7)).toEqual([]);
  expect(sample('red', 0)).toEqual([]);
  expect(sample('green', 1)).toEqual([]);
  const opening = sample('red', 0.7);
  expect(colors.has('#ff4159')).toBe(true);
  expect(opening).toContainEqual([10, 536]);
  const green = sample('green', 0.7);
  expect(colors.has('#43ff9a')).toBe(true);
  expect(green).toContainEqual([10, 536]);
  expect(sample('red', 0.7)).toEqual(opening);
});

describe.each(['federation', 'axis'] as const)('%s cockpit mask', (style) => {
  it.each(['single', 'front-focus', 'quad'] as const)(
    'only masks the sides in multi-camera layouts (%s)',
    (layout) => {
      const moveTo = vi.fn();
      const lineTo = vi.fn();
      const clipMask = vi.fn();
      const context = new Proxy(
        {
          canvas: { width: 1672, height: 941 },
          moveTo,
          lineTo,
          clip: clipMask,
          createRadialGradient: () => ({ addColorStop: vi.fn() }),
        },
        { get: (obj, key) => Reflect.get(obj, key) ?? vi.fn() },
      ) as unknown as CanvasRenderingContext2D;
      drawCockpit(
        context,
        style,
        DEFAULT_TELEMETRY,
        '2026-12-01 17:43:45',
        0,
        { ...DEFAULT_RENDER_OPTIONS, layout, qr: false, map: false },
        false,
      );
      if (layout === 'single') {
        expect(moveTo).not.toHaveBeenCalledWith(0, 743);
        expect(lineTo).not.toHaveBeenCalledWith(1672, 743);
        return;
      }
      const side = style === 'federation' ? 422 : 572;
      expect(moveTo).toHaveBeenNthCalledWith(1, 0, 743);
      expect(lineTo).toHaveBeenCalledWith(side, 743);
      expect(lineTo).toHaveBeenCalledWith(1672 - side, 743);
      expect(lineTo).toHaveBeenCalledWith(1672, 743);
      expect(clipMask).toHaveBeenCalled();
    },
  );
});

it('keeps the Pegasus panel mask, map and badge identical across camera layouts', () => {
  const trace = (layout: 'single' | 'front-focus' | 'quad') => {
    const calls: unknown[][] = [];
    const c = new Proxy(
      {
        canvas: { width: 1672, height: 941 },
        createLinearGradient: () => ({
          addColorStop: (position: number, color: string) => calls.push(['stop', position, color]),
        }),
      },
      {
        get: (obj, key) =>
          Reflect.get(obj, key) ??
          ((...args: unknown[]) => {
            calls.push([key, ...args]);
          }),
      },
    ) as unknown as CanvasRenderingContext2D;
    drawCockpit(
      c,
      'pegasus',
      { ...DEFAULT_TELEMETRY, ap_mode: 'FSD ACTIVE', speed_kmh: 62 },
      '2026-12-01 17:43:45',
      52,
      { ...DEFAULT_RENDER_OPTIONS, layout, qr: false, map: false },
      false,
      pegasusMotion(null, 52, 30, 'FSD ACTIVE'),
    );
    return calls;
  };
  const single = trace('single');
  const tint = single.filter(([key]) => key === 'stop');
  expect(tint.length).toBeGreaterThan(0);
  for (const [, , color] of tint) {
    expect(color).toMatch(/^#[0-9a-f]{8}$/i);
    expect(String(color).slice(-2)).not.toBe('ff');
  }
  expect(trace('front-focus')).toEqual(single);
  expect(trace('quad')).toEqual(single);
});
