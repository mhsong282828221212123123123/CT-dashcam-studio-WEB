import { ArrayBufferTarget, Muxer, StreamTarget } from 'mp4-muxer';
import { afterEach, expect, it, vi } from 'vitest';

import { createMp4Output } from '../src/core/mp4-output';

afterEach(() => {
  vi.restoreAllMocks();
});

it.each([4, 180, 80000])(
  'matches a seekable MP4 with space for %i samples',
  async (expectedVideoChunks) => {
    vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
    const output = createMp4Output(1280, 720, expectedVideoChunks);
    expect(output.muxer.target).toBeInstanceOf(StreamTarget);
    const target = new ArrayBufferTarget();
    const reference = new Muxer({
      target,
      video: { codec: 'avc', width: 1280, height: 720 },
      fastStart: { expectedVideoChunks },
      firstTimestampBehavior: 'offset',
    });
    const frames = Math.min(expectedVideoChunks, 180);
    for (let i = 0; i < frames; i++) {
      const meta =
        i === 0
          ? { decoderConfig: { codec: 'avc1.42001f', description: new Uint8Array([1, 66, 0, 31]) } }
          : undefined;
      for (const muxer of [output.muxer, reference]) {
        muxer.addVideoChunkRaw(
          new Uint8Array(20000 + i).fill(i + 1),
          i % 30 ? 'delta' : 'key',
          i * 33333,
          33333,
          meta,
        );
      }
    }
    reference.finalize();
    output.muxer.finalize();
    const blob = output.blob();
    output.clear();
    expect(blob.type).toBe('video/mp4');
    expect(blob.size).toBe(target.buffer.byteLength);
    expect(Buffer.from(await blob.arrayBuffer()).equals(Buffer.from(target.buffer))).toBe(true);
  },
);

it('uses the original target when range slicing is unavailable', () => {
  vi.spyOn(Blob.prototype, 'slice').mockImplementation(() => {
    throw new Error('Unsupported range');
  });
  const out = createMp4Output(320, 240, 1);
  expect(out.muxer.target).toBeInstanceOf(ArrayBufferTarget);
  out.muxer.addVideoChunkRaw(new Uint8Array([1, 2]), 'key', 0, 33333, {
    decoderConfig: { codec: 'avc1.42001f', description: new Uint8Array([1, 66, 0, 31]) },
  });
  out.muxer.finalize();
  expect(out.blob().size).toBeGreaterThan(2);
});
