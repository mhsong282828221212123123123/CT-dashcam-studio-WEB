import { afterAll, describe, expect, it, vi } from 'vitest';

import type { ClipItem } from '../src/core/clip-scanner';

await import('../src/core/renderer');
vi.stubGlobal('window', { location: { search: '' } });
afterAll(() => vi.unstubAllGlobals());
const { getStudio, setStudio } = await import('../src/studio/store');
const { prevClip, nextClip, seekRelative } = await import('../src/studio/playback');

const clip = (id: string): ClipItem => ({
  id,
  safeId: id,
  folder: 'RecentClips',
  timestampStr: id,
  timestampRaw: id,
  cams: {},
  durationSec: 60,
  totalFrames: 2160,
});

describe('preview navigation', () => {
  it('reopens a previous folder clip after releasing the file reference', async () => {
    const first = clip('2026-11-30_17-20-16');
    const second = clip('2026-11-30_17-21-16');
    const back = new File(['sample'], first.id + '-back.mp4');
    first.cams.back = back;
    const getFile = vi.fn(() => Promise.resolve(back));
    first.camHandles = { back: { getFile } as unknown as FileSystemFileHandle };
    setStudio({
      activeClip: first,
      folderGroups: [{ folderName: first.folder, clips: [first, second] }],
      currentTimeSec: 14,
    });
    await nextClip();
    expect(first.cams.back).toBeUndefined();
    await prevClip();
    expect(getStudio().activeClip).toBe(first);
    expect(first.cams.back).toBe(back);
    expect(getFile).toHaveBeenCalledTimes(1);
  });
  it.each([true, false])(
    'returns to the beginning of the first clip without changing playback (%s)',
    async (isPlaying) => {
      const first = clip('2026-11-30_17-20-16');
      setStudio({
        activeClip: first,
        folderGroups: [{ folderName: first.folder, clips: [first] }],
        isPlaying,
        currentTimeSec: 14,
      });
      await prevClip();
      expect(getStudio().currentTimeSec).toBe(0);
      expect(getStudio().isPlaying).toBe(isPlaying);
      expect(getStudio().activeClip).toBe(first);
    },
  );
  it('rewinds by one and five seconds and clamps at the start', () => {
    setStudio({ currentTimeSec: 6.5 });
    seekRelative(-1);
    expect(getStudio().currentTimeSec).toBe(5.5);
    seekRelative(-5);
    expect(getStudio().currentTimeSec).toBe(0.5);
    seekRelative(-1);
    expect(getStudio().currentTimeSec).toBe(0);
  });
});
