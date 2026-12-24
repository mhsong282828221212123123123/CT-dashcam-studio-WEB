import { expect, it } from 'vitest';
import { DEFAULT_RENDER_OPTIONS } from '../src/core/renderer';

it('starts with the steering path hidden and both rear camera adjustments enabled', () => {
  expect(DEFAULT_RENDER_OPTIONS).toMatchObject({
    steering_path: false,
    rear_crop: true,
    rear_correction: true,
  });
});
