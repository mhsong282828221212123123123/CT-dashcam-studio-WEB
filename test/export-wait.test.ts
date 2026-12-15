import { afterEach, expect, it, vi } from 'vitest';

import { seekDecoded, waitForExport } from '../src/core/export-wait';
vi.mock('@/i18n', () => ({ i18n: { t: (key: string) => key } }));
afterEach(() => {
  vi.useRealTimers();
});
it('interrupts stalled flush without waiting for the encoder', async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const wait = waitForExport(new Promise<void>(() => {}), controller.signal);
  controller.abort();
  await expect(wait).rejects.toMatchObject({ name: 'AbortError' });
  expect(vi.getTimerCount()).toBe(0);
});
it('rejects a frozen camera even if its clock was set', async () => {
  vi.useFakeTimers();
  const v = Object.assign(new EventTarget(), {
    currentTime: 0,
    duration: 5,
    readyState: 2,
    videoWidth: 200,
    seeking: true,
  });
  const check = expect(
    seekDecoded(v as HTMLVideoElement, 1, new AbortController().signal, 400),
  ).rejects.toThrow('error_no_frames');
  await vi.advanceTimersByTimeAsync(810);
  await check;
});
