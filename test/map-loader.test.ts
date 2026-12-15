import { expect, it, vi } from 'vitest';

import { OpenStreetMapTileLoader } from '../src/core/map-loader';

vi.mock('@/i18n', () => ({ i18n: {} }));

it('keeps recent map tiles and releases older ones on long drives', async () => {
  class Tile {
    onload?: () => void;
    set src(_url: string) {
      this.onload?.();
    }
  }
  vi.stubGlobal('Image', Tile);
  try {
    const tile = (x: number) => OpenStreetMapTileLoader.getTile(16, x, 10);
    const first = await tile(0);
    const second = await tile(1);
    expect(first).toBeInstanceOf(Tile);
    for (let x = 2; x < 96; x++) await tile(x);
    expect(await tile(0)).toBe(first);
    await tile(96);
    expect(await tile(0)).toBe(first);
    expect(await tile(1)).not.toBe(second);
  } finally {
    vi.unstubAllGlobals();
  }
});
it('backs off failed tiles and retries when connectivity returns', async () => {
  let loads = 0;
  class Tile {
    onerror?: () => void;
    set src(_url: string) {
      loads++;
      this.onerror?.();
    }
  }
  vi.stubGlobal('Image', Tile);
  try {
    for (let i = 0; i < 60; i++) await OpenStreetMapTileLoader.getTile(16, 11, 99);
    expect(loads).toBe(1);
    OpenStreetMapTileLoader.resetRetries();
    await OpenStreetMapTileLoader.getTile(16, 11, 99);
    expect(loads).toBe(2);
  } finally {
    vi.unstubAllGlobals();
    OpenStreetMapTileLoader.resetRetries();
  }
});
