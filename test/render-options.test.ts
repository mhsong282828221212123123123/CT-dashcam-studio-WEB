import { expect, it } from 'vitest';
import {
  DEFAULT_RENDER_OPTIONS,
  exportRenderOptions,
  OverlayRenderer,
  type RenderOptions,
} from '../src/core/renderer';
import { DEFAULT_TELEMETRY } from '../src/core/sei-decoder';

it('starts with the steering path hidden and both rear camera adjustments enabled', () => {
  expect(DEFAULT_RENDER_OPTIONS).toMatchObject({
    steering_path: false,
    rear_crop: true,
    rear_correction: true,
  });
});

const speedBadges = (options: RenderOptions) => {
  const labels: string[] = [];
  const context = new Proxy<Record<string, unknown>>(
    {
      fillText: (text: string) => labels.push(text),
      measureText: () => ({ width: 20 }),
      createLinearGradient: () => ({ addColorStop: () => {} }),
    },
    { get: (target, key: string) => (key in target ? target[key] : () => {}) },
  );
  const canvas = {
    width: 1920,
    height: 1080,
    getContext: () => context,
  } as unknown as HTMLCanvasElement;
  OverlayRenderer.render(canvas, {}, DEFAULT_TELEMETRY, '00:00:00', 0, 0, 36, options);
  return labels.filter((label) => /VIEW |SAVE /.test(label));
};

it.each([1, 0.5, 4])('keeps preview speed out of %sx exports', (exportSpeed) => {
  const preview = {
    ...DEFAULT_RENDER_OPTIONS,
    map: false,
    qr: false,
    playbackSpeed: 2,
    exportSpeed,
  };
  expect(speedBadges(exportRenderOptions(preview))).toEqual(
    exportSpeed === 1 ? [] : [`SAVE ${exportSpeed.toFixed(1)}x SPEED`],
  );
  expect(speedBadges(preview)).toEqual([expect.stringContaining('VIEW 2.0x')]);
});
