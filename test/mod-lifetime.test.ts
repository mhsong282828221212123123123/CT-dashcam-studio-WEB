import { expect, it, vi } from 'vitest';

import { retainMod, type LoadedMod } from '../src/core/mod/package';

it('keeps bitmaps alive across preview remounts and exports', async () => {
  const close = vi.fn();
  const mod = { images: new Map([['shell', { close }]]), faces: new Map() } as unknown as LoadedMod;
  const detach = retainMod(mod);
  detach();
  const preview = retainMod({ ...mod });
  const exporting = retainMod(mod);
  preview();
  await Promise.resolve();
  expect(close).not.toHaveBeenCalled();
  exporting();
  await Promise.resolve();
  expect(close).toHaveBeenCalledOnce();
});
