import { ArrayBufferTarget, Muxer, StreamTarget } from 'mp4-muxer';

const chunkSize = 1024 * 1024;
const type = 'video/mp4';

// StreamTarget can backpatch the MP4 header after writing the media. Keep
// immutable browser-backed parts and replace only the affected byte range.
const createParts = () => {
  const parts: Blob[] = [];
  const write = (data: Uint8Array, position: number) => {
    const index = Math.floor(position / chunkSize);
    const start = position % chunkSize;
    const end = start + data.byteLength;
    if (end > chunkSize) throw new RangeError('Unaligned MP4 stream write');
    const prev = parts[index];
    const prefix: BlobPart[] = [];
    if (start && prev) prefix.push(prev.slice(0, start));
    if (start > (prev?.size ?? 0)) prefix.push(new Uint8Array(start - (prev?.size ?? 0)));
    const bytes =
      data.buffer instanceof ArrayBuffer
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : data.slice();
    parts[index] = new Blob([
      ...prefix,
      bytes,
      ...(prev && prev.size > end ? [prev.slice(end)] : []),
    ]);
  };
  const blob = () => {
    // Fast start reserves space for the index. Unwritten bytes are MP4 free space.
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      if (!part || part.size < chunkSize)
        parts[i] = new Blob([
          ...(part ? [part] : []),
          new Uint8Array(chunkSize - (part?.size ?? 0)),
        ]);
    }
    const result = new Blob(parts, { type });
    parts.length = 0;
    return result;
  };
  return {
    write,
    blob,
    clear: () => {
      parts.length = 0;
    },
  };
};

const canComposeParts = () => {
  if (typeof StreamTarget !== 'function') return false;
  try {
    const probe = new Blob([new Uint8Array(2)]);
    return new Blob([probe.slice(1), probe.slice(0, 1)]).size === 2;
  } catch {
    return false;
  }
};

export const createMp4Output = (width: number, height: number, expectedVideoChunks: number) => {
  const options = {
    video: { codec: 'avc', width, height },
    firstTimestampBehavior: 'offset',
  } as const;
  if (canComposeParts()) {
    const parts = createParts();
    const target = new StreamTarget({ chunked: true, chunkSize, onData: parts.write });
    const muxer = new Muxer({ ...options, target, fastStart: { expectedVideoChunks } });
    return { muxer, blob: parts.blob, clear: parts.clear };
  }
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({ ...options, target, fastStart: 'in-memory' });
  return { muxer, blob: () => new Blob([target.buffer], { type }), clear: () => {} };
};
