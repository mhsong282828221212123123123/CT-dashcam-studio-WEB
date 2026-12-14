import { describe, expect, it } from 'vitest';

import { DEFAULT_RENDER_OPTIONS, OverlayRenderer } from '../src/core/renderer';
import { DEFAULT_TELEMETRY } from '../src/core/sei-decoder';
import { drawSignatureTelemetry } from '../src/core/signature-telemetry';
import { TELEMETRY_STYLES } from '../src/core/telemetry-style';

const signature = { ...DEFAULT_RENDER_OPTIONS, telemetryStyle: 'signature' } as const;

describe('Signature telemetry', () => {
  it('appends an optional theme without changing existing order', () => {
    expect(TELEMETRY_STYLES).toEqual([
      'classic',
      'studio',
      'cards',
      'strip',
      'roadster',
      'signature',
      'formula',
      'federation',
      'axis',
      'pegasus',
      'atomic',
    ]);
    expect(DEFAULT_RENDER_OPTIONS.telemetryStyle ?? 'classic').toBe('classic');
    const options = { ...signature, telemetryOrder: ['pedal', 'speed'] };
    expect(OverlayRenderer.computeTelemetryLayout(options).order).toEqual([
      'timestamp',
      'speed',
      'steering',
      'pedal',
      'fsd',
    ]);
    const custom = { ...options, signatureOrder: ['steering', 'steering', 'timestamp', 'invalid'] };
    expect(OverlayRenderer.computeTelemetryLayout(custom).order).toEqual([
      'steering',
      'timestamp',
      'speed',
      'pedal',
      'fsd',
    ]);
    expect(
      OverlayRenderer.computeTelemetryLayout({ ...custom, telemetryStyle: 'classic' }).order[0],
    ).toBe('pedal');
  });
  it.each([640, 1280, 1920, 3840])('fits between the map and QR at %i pixels', (width) => {
    for (const map of [true, false])
      for (const qr of [true, false]) {
        const layout = OverlayRenderer.computeTelemetryLayout(
          { ...signature, map, qr },
          width,
          (width * 9) / 16,
        );
        expect(layout.boxes.at(-1)?.key).toBe('fsd');
        let next = layout.mapW;
        for (const box of layout.boxes) {
          expect(box.x).toBe(next);
          expect(box.width).toBeGreaterThan(0);
          next += box.width;
        }
        expect(next).toBe(layout.decorRight);
      }
  });
  it('keeps indicators visible independently of speed and releases unused space', () => {
    const options = { ...signature, speed: false };
    expect(OverlayRenderer.computeTelemetryLayout(options).colBoxMap.speed).toBeDefined();
    expect(
      OverlayRenderer.computeTelemetryLayout({ ...options, turn_signal: false }).colBoxMap.speed,
    ).toBeUndefined();
  });
});

describe('Signature readout alignment', () => {
  it.each([0, 50, 138])('keeps the digits and unit on the gauge axis at %i km/h', (speed) => {
    const labels: { value: string; x: number; y: number }[] = [];
    const ctx = {
      save: () => {},
      restore: () => {},
      translate: () => {},
      rotate: () => {},
      scale: () => {},
      fillRect: () => {},
      fillText: (value: string, x: number, y: number) => labels.push({ value, x, y }),
    } as unknown as CanvasRenderingContext2D;
    const options = { ...signature, turn_signal: false };
    const { boxes } = OverlayRenderer.computeTelemetryLayout(options);
    const wheels: number[][] = [];
    drawSignatureTelemetry(
      ctx,
      boxes.filter(({ key }) => key === 'fsd' || key === 'speed' || key === 'steering'),
      { ...DEFAULT_TELEMETRY, speed_kmh: speed, steering_deg: -18, ap_mode: 'FSD ACTIVE' },
      '2026-11-09 22:10:22',
      10,
      options,
      1,
      false,
      (x, y, angle) => wheels.push([x, y, angle]),
    );
    expect(wheels).toEqual([[0, 0, -18]]);
    expect(labels).toHaveLength(4);
    const [digits, unit, heading, mode] = labels;
    expect(mode).toMatchObject({ value: 'FSD', x: 0 });
    expect(heading.x).toBe(mode.x);
    expect(heading.y).toBeLessThan(mode.y);
    expect(digits).toMatchObject({ value: String(speed), x: 0 });
    expect(unit).toMatchObject({ value: 'km/h', x: 0 });
    expect(unit.y).toBeGreaterThan(digits.y);
  });
});
