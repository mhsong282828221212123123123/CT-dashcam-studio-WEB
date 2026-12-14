import { parseVideoSampleTimes } from './sample-timing';
// Ported from core/decoder.py (RealTeslaSEIDecoder)

export interface TelemetryData {
  speed_kmh: number;
  steering_deg: number;
  accel_pct: number;
  brake_applied: boolean;
  brake_pct: number;
  ap_mode: string;
  left_blinker: boolean;
  right_blinker: boolean;
  lat: number;
  lon: number;
  heading: number;
}

export const DEFAULT_TELEMETRY: TelemetryData = {
  speed_kmh: 0,
  steering_deg: 0,
  accel_pct: 0,
  brake_applied: false,
  brake_pct: 0,
  ap_mode: 'MANUAL',
  left_blinker: false,
  right_blinker: false,
  lat: 0.0,
  lon: 0.0,
  heading: 0.0,
};

export interface AsyncFileHandle {
  size: number;
  readAll?(): Promise<Uint8Array>;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export class BlobFileHandle implements AsyncFileHandle {
  private cachedBuffer: Uint8Array | null = null;

  readonly blob: Blob;

  private readonly signal?: AbortSignal;

  constructor(blob: Blob, signal?: AbortSignal) {
    this.signal = signal;
    this.blob = blob;
    this.size = blob.size;
  }
  size: number;
  async read(offset: number, length: number): Promise<Uint8Array> {
    this.signal?.throwIfAborted();
    if (this.cachedBuffer) {
      const end = Math.min(this.size, offset + length);
      if (offset >= end) return new Uint8Array(0);
      return this.cachedBuffer.subarray(offset, end);
    }
    const end = Math.min(this.size, offset + length);
    if (offset >= end) return new Uint8Array(0);
    const slice = this.blob.slice(offset, end);
    const buffer = await slice.arrayBuffer();
    this.signal?.throwIfAborted();
    return new Uint8Array(buffer);
  }

  async readAll(): Promise<Uint8Array> {
    this.signal?.throwIfAborted();
    if (!this.cachedBuffer) {
      const buffer = await this.blob.arrayBuffer();
      this.signal?.throwIfAborted();
      this.cachedBuffer = new Uint8Array(buffer);
    }
    return this.cachedBuffer;
  }
}

class BufferedChunkReader {
  private file: AsyncFileHandle;
  private diskPos: number;
  private limitPos: number;
  private buffer: Uint8Array = new Uint8Array(0);
  private cursor: number = 0;
  private readonly chunkSize: number = 1024 * 1024 * 2; // 2MB read chunks

  constructor(file: AsyncFileHandle, startPos: number, limitPos: number) {
    this.file = file;
    this.diskPos = startPos;
    this.limitPos = limitPos;
  }

  private async fill(minRequired: number): Promise<boolean> {
    const available = this.buffer.length - this.cursor;
    if (available >= minRequired) return true;

    // Compact buffer if needed
    let remaining: Uint8Array;
    if (this.cursor > 0 && available > 0) {
      remaining = this.buffer.subarray(this.cursor);
    } else if (available === 0) {
      remaining = new Uint8Array(0);
    } else {
      remaining = this.buffer;
    }
    this.cursor = 0;

    const toRead = Math.min(
      Math.max(this.chunkSize, minRequired - remaining.length),
      this.limitPos - this.diskPos,
    );

    if (toRead <= 0) {
      this.buffer = remaining;
      return remaining.length >= minRequired;
    }

    const chunk = await this.file.read(this.diskPos, toRead);
    this.diskPos += chunk.length;

    const newBuf = new Uint8Array(remaining.length + chunk.length);
    newBuf.set(remaining, 0);
    newBuf.set(chunk, remaining.length);
    this.buffer = newBuf;

    return this.buffer.length >= minRequired;
  }

  async readUint32(): Promise<number | null> {
    if (!(await this.fill(4))) return null;
    const view = new DataView(this.buffer.buffer, this.buffer.byteOffset + this.cursor, 4);
    const val = view.getUint32(0, false);
    this.cursor += 4;
    return val;
  }

  skip(count: number): boolean {
    const available = this.buffer.length - this.cursor;
    if (count <= available) {
      this.cursor += count;
      return true;
    }

    const remainingToSkip = count - available;
    this.buffer = new Uint8Array(0);
    this.cursor = 0;

    if (this.diskPos + remainingToSkip > this.limitPos) {
      this.diskPos = this.limitPos;
      return false;
    }
    this.diskPos += remainingToSkip;
    return true;
  }

  async peekByte(): Promise<number | null> {
    return (await this.fill(1)) ? this.buffer[this.cursor] : null;
  }

  async readExact(count: number): Promise<Uint8Array | null> {
    if (!(await this.fill(count))) return null;
    const slice = this.buffer.subarray(this.cursor, this.cursor + count);
    this.cursor += count;
    return slice;
  }
}

export class RealTeslaSEIDecoder {
  sampleTimesSec: Float64Array | null = null;
  private presentationOrder: number[] = [];

  setSampleTimes(times: Float64Array | null): void {
    this.sampleTimesSec = times;
    this.presentationOrder = times
      ? Array.from(times.keys()).sort((a, b) => times[a] - times[b])
      : [];
  }

  getFrameIndexAtTime(timeSec: number, fallbackFps = 36): number {
    if (!Number.isFinite(timeSec)) return 0;
    const times = this.sampleTimesSec;
    const order = this.presentationOrder;
    if (!times || !order.length) return Math.max(0, Math.round(timeSec * fallbackFps));
    let low = 0,
      high = order.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (times[order[mid]] <= timeSec + 1e-7) low = mid + 1;
      else high = mid;
    }
    return order[Math.max(0, low - 1)];
  }

  telemetryCache: Map<number, TelemetryData> = new Map();
  sortedKeys: number[] = [];
  hasSeiData = false;
  maxSpeedKmh = 0;

  static stripEmulationPreventionBytes(data: Uint8Array): Uint8Array {
    const stripped: number[] = [];
    let zeroCount = 0;
    for (let i = 0; i < data.length; i++) {
      const byte = data[i];
      if (zeroCount >= 2 && byte === 0x03) {
        zeroCount = 0;
        continue;
      }
      stripped.push(byte);
      zeroCount = byte === 0 ? zeroCount + 1 : 0;
    }
    return new Uint8Array(stripped);
  }

  static extractProtoPayload(nal: Uint8Array): Uint8Array | null {
    if (!nal || nal.length < 2) return null;
    for (let i = 3; i < nal.length - 1; i++) {
      const byte = nal[i];
      if (byte === 0x42) continue;
      if (byte === 0x69) {
        if (i > 2) {
          // slice from i+1 to end-1
          const sub = nal.subarray(i + 1, nal.length - 1);
          return RealTeslaSEIDecoder.stripEmulationPreventionBytes(sub);
        }
        break;
      }
      break;
    }
    return null;
  }

  static parseProtobufWire(payload: Uint8Array): TelemetryData {
    let pos = 0;
    const length = payload.length;
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);

    let speed_mps = 0.0;
    let accel_pct = 0.0;
    let steering_deg = 0.0;
    let brake_applied = false;
    let autopilot_state = 0;
    let left_blinker = false;
    let right_blinker = false;
    let lat_deg = 0.0;
    let lon_deg = 0.0;
    let heading_deg = 0.0;

    while (pos < length) {
      try {
        let shift = 0;
        let tag = 0;
        while (true) {
          if (pos >= length) break;
          const b = payload[pos++];
          tag |= (b & 0x7f) << shift;
          if (!(b & 0x80)) break;
          shift += 7;
        }

        const fieldNumber = tag >>> 3;
        const wireType = tag & 0x07;

        if (wireType === 0) {
          // Varint
          let s = 0;
          let val = 0;
          while (true) {
            if (pos >= length) break;
            const b = payload[pos++];
            val |= (b & 0x7f) << s;
            if (!(b & 0x80)) break;
            s += 7;
          }

          if (fieldNumber === 7) left_blinker = Boolean(val);
          else if (fieldNumber === 8) right_blinker = Boolean(val);
          else if (fieldNumber === 9) brake_applied = Boolean(val);
          else if (fieldNumber === 10) autopilot_state = val;
        } else if (wireType === 5) {
          // 32-bit float little-endian
          if (pos + 4 > length) break;
          const valFloat = view.getFloat32(pos, true);
          pos += 4;
          if (fieldNumber === 4) speed_mps = valFloat;
          else if (fieldNumber === 5) accel_pct = valFloat;
          else if (fieldNumber === 6) steering_deg = valFloat;
        } else if (wireType === 1) {
          // 64-bit double little-endian
          if (pos + 8 > length) break;
          const valDouble = view.getFloat64(pos, true);
          pos += 8;
          if (fieldNumber === 11 && valDouble >= -90.0 && valDouble <= 90.0) {
            lat_deg = valDouble;
          } else if (fieldNumber === 12 && valDouble >= -180.0 && valDouble <= 180.0) {
            lon_deg = valDouble;
          } else if (fieldNumber === 13 && valDouble >= 0.0 && valDouble <= 360.0) {
            heading_deg = valDouble;
          }
        } else if (wireType === 2) {
          // Length-delimited
          let s = 0;
          let subLen = 0;
          while (true) {
            if (pos >= length) break;
            const b = payload[pos++];
            subLen |= (b & 0x7f) << s;
            if (!(b & 0x80)) break;
            s += 7;
          }
          if (subLen < 0 || subLen > length - pos) break;
          pos += subLen;
        } else {
          pos += 1;
        }
      } catch {
        pos += 1;
      }
    }

    if (isNaN(speed_mps)) {
      speed_mps = 0.0;
    }

    const speed_kmh = Math.max(0, Math.round(speed_mps * 3.6));
    const apModes: Record<number, string> = {
      0: 'MANUAL',
      1: 'FSD ACTIVE',
      2: 'AUTOPILOT',
      3: 'TACC',
    };
    const ap_mode = (apModes[autopilot_state] || 'MANUAL') as TelemetryData['ap_mode'];

    return {
      speed_kmh,
      steering_deg: Math.round(steering_deg),
      accel_pct: Math.min(100, Math.max(0, Math.round(accel_pct))),
      brake_applied,
      brake_pct: brake_applied ? 100 : 0,
      ap_mode,
      left_blinker,
      right_blinker,
      lat: lat_deg,
      lon: lon_deg,
      heading: heading_deg,
    };
  }

  static async findMdat(file: AsyncFileHandle): Promise<{ offset: number; size: number } | null> {
    let pos = 0;
    while (pos < file.size) {
      const readLen = Math.min(16, file.size - pos);
      if (readLen < 8) break;
      const chunk = await file.read(pos, readLen);
      if (chunk.length < 8) break;

      const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      const size32 = view.getUint32(0, false);
      const atomType = String.fromCharCode(chunk[4], chunk[5], chunk[6], chunk[7]);

      let headerSize = 8;
      let size = size32 - 8;

      if (size32 === 1) {
        if (chunk.length < 16) break;
        // 64-bit size
        const high = view.getUint32(8, false);
        const low = view.getUint32(12, false);
        const size64 = (BigInt(high) << 32n) | BigInt(low);
        size = Number(size64 - 16n);
        headerSize = 16;
      } else if (size32 === 0) {
        // extends to end of file
        size = file.size - (pos + 8);
      }

      if (atomType === 'mdat') {
        return { offset: pos + headerSize, size };
      }

      pos += headerSize + Math.max(0, size);
    }
    return null;
  }

  static async findAtom(
    file: AsyncFileHandle,
    targetType: string,
  ): Promise<{ offset: number; size: number } | null> {
    let pos = 0;
    while (pos < file.size) {
      const chunk = await file.read(pos, 16);
      if (chunk.length < 8) break;
      const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      const size32 = view.getUint32(0, false);
      const atomType = String.fromCharCode(chunk[4], chunk[5], chunk[6], chunk[7]);

      let headerSize = 8;
      let size = size32 - 8;

      if (size32 === 1) {
        if (chunk.length < 16) break;
        const high = view.getUint32(8, false);
        const low = view.getUint32(12, false);
        const size64 = (BigInt(high) << 32n) | BigInt(low);
        size = Number(size64 - 16n);
        headerSize = 16;
      } else if (size32 === 0) {
        size = file.size - (pos + 8);
      }

      if (atomType === targetType) {
        return { offset: pos + headerSize, size: Math.max(0, size) };
      }

      const nextPos = pos + headerSize + Math.max(0, size);
      if (nextPos <= pos) break;
      pos = nextPos;
    }
    return null;
  }

  async parseMp4SeiSampleTable(
    file: AsyncFileHandle,
    onProgress?: (pct: number, parsedFrames: number, totalFrames: number) => void,
  ): Promise<boolean> {
    try {
      const moov = await RealTeslaSEIDecoder.findAtom(file, 'moov');
      if (!moov || moov.size <= 0) return false;

      const moovData = await file.read(moov.offset, moov.size);
      if (!moovData || moovData.length === 0) return false;
      this.setSampleTimes(parseVideoSampleTimes(moovData));

      const findBoxInMemory = (
        data: Uint8Array,
        targetType: string,
        start = 0,
        end = data.length,
      ): { offset: number; size: number } | null => {
        let p = start;
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        while (p + 8 <= end) {
          const sz = view.getUint32(p, false);
          const type = String.fromCharCode(data[p + 4], data[p + 5], data[p + 6], data[p + 7]);
          if (type === targetType) {
            return { offset: p + 8, size: sz - 8 };
          }
          if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(type)) {
            const child = findBoxInMemory(data, targetType, p + 8, p + sz);
            if (child) return child;
          }
          if (sz <= 0) break;
          p += sz;
        }
        return null;
      };

      const stszBox = findBoxInMemory(moovData, 'stsz');
      if (!stszBox) return false;
      const view = new DataView(moovData.buffer, moovData.byteOffset, moovData.byteLength);
      const uniformSize = view.getUint32(stszBox.offset + 4, false);
      const sampleCount = view.getUint32(stszBox.offset + 8, false);
      if (sampleCount <= 0 || sampleCount > 500000) return false;

      const sampleSizes = new Uint32Array(sampleCount);
      if (uniformSize === 0) {
        for (let i = 0; i < sampleCount; i++) {
          sampleSizes[i] = view.getUint32(stszBox.offset + 12 + i * 4, false);
        }
      } else {
        sampleSizes.fill(uniformSize);
      }

      let chunkOffsets: Float64Array | null = null;
      const stcoBox = findBoxInMemory(moovData, 'stco');
      if (stcoBox) {
        const chunkCount = view.getUint32(stcoBox.offset + 4, false);
        chunkOffsets = new Float64Array(chunkCount);
        for (let i = 0; i < chunkCount; i++) {
          chunkOffsets[i] = view.getUint32(stcoBox.offset + 8 + i * 4, false);
        }
      } else {
        const co64Box = findBoxInMemory(moovData, 'co64');
        if (!co64Box) return false;
        const chunkCount = view.getUint32(co64Box.offset + 4, false);
        chunkOffsets = new Float64Array(chunkCount);
        for (let i = 0; i < chunkCount; i++) {
          const high = view.getUint32(co64Box.offset + 8 + i * 8, false);
          const low = view.getUint32(co64Box.offset + 12 + i * 8, false);
          chunkOffsets[i] = Number((BigInt(high) << 32n) | BigInt(low));
        }
      }

      const stscBox = findBoxInMemory(moovData, 'stsc');
      if (!stscBox) return false;
      const stscCount = view.getUint32(stscBox.offset + 4, false);
      const stscEntries: { firstChunk: number; samplesPerChunk: number }[] = [];
      for (let i = 0; i < stscCount; i++) {
        stscEntries.push({
          firstChunk: view.getUint32(stscBox.offset + 8 + i * 12, false),
          samplesPerChunk: view.getUint32(stscBox.offset + 12 + i * 12, false),
        });
      }

      const sampleOffsets = new Float64Array(sampleCount);
      let curSample = 0;
      let stscIdx = 0;
      for (let c = 0; c < chunkOffsets.length; c++) {
        const chunkNo = c + 1;
        if (stscIdx + 1 < stscEntries.length && chunkNo >= stscEntries[stscIdx + 1].firstChunk) {
          stscIdx++;
        }
        const samplesInChunk = stscEntries[stscIdx].samplesPerChunk;
        let offset = chunkOffsets[c];
        for (let s = 0; s < samplesInChunk && curSample < sampleCount; s++) {
          sampleOffsets[curSample] = offset;
          offset += sampleSizes[curSample];
          curSample++;
        }
      }

      // Read samples in batches of 64
      const BATCH_SIZE = 64;
      let lastValid: TelemetryData | null = null;

      const parseSampleBuf = (frameIdx: number, buf: Uint8Array) => {
        let p = 0;
        const bView = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

        while (p < buf.length - 4) {
          const nalLen = bView.getUint32(p, false);
          p += 4;
          if (nalLen < 2 || p + nalLen > buf.length) {
            if ((buf[p] & 0x1f) === 6) {
              const peek = buf.subarray(p, p + Math.min(nalLen, 256));
              const payload = RealTeslaSEIDecoder.extractProtoPayload(peek);
              if (payload) {
                const parsed = RealTeslaSEIDecoder.parseProtobufWire(payload);
                if (parsed) {
                  lastValid = parsed;
                  this.telemetryCache.set(frameIdx, parsed);
                  this.hasSeiData = true;
                  if (parsed.speed_kmh > this.maxSpeedKmh) {
                    this.maxSpeedKmh = parsed.speed_kmh;
                  }
                } else if (lastValid) {
                  this.telemetryCache.set(frameIdx, { ...lastValid });
                }
              }
            }
            break;
          }

          const nalType = buf[p] & 0x1f;
          if (nalType === 6) {
            const peek = buf.subarray(p, p + Math.min(nalLen, 256));
            const payload = RealTeslaSEIDecoder.extractProtoPayload(peek);
            if (payload) {
              const parsed = RealTeslaSEIDecoder.parseProtobufWire(payload);
              if (parsed) {
                lastValid = parsed;
                this.telemetryCache.set(frameIdx, parsed);
                this.hasSeiData = true;
                if (parsed.speed_kmh > this.maxSpeedKmh) {
                  this.maxSpeedKmh = parsed.speed_kmh;
                }
              } else if (lastValid) {
                this.telemetryCache.set(frameIdx, { ...lastValid });
              }
            }
            break;
          }
          p += nalLen;
        }
      };

      for (let i = 0; i < sampleCount; i += BATCH_SIZE) {
        const endIdx = Math.min(i + BATCH_SIZE, sampleCount);

        let cur = i;
        while (cur < endIdx) {
          let runEnd = cur + 1;
          while (
            runEnd < endIdx &&
            sampleOffsets[runEnd] === sampleOffsets[runEnd - 1] + sampleSizes[runEnd - 1] &&
            sampleOffsets[runEnd] + sampleSizes[runEnd] - sampleOffsets[cur] <= 4 * 1024 * 1024
          ) {
            runEnd++;
          }

          const runStartOffset = sampleOffsets[cur];
          const lastSampleIdx = runEnd - 1;
          const runTotalLen =
            sampleOffsets[lastSampleIdx] + sampleSizes[lastSampleIdx] - runStartOffset;

          if (runEnd > cur + 1) {
            const blockBuf = await file.read(runStartOffset, runTotalLen);
            for (let j = cur; j < runEnd; j++) {
              const relOffset = sampleOffsets[j] - runStartOffset;
              const sampleLen = Math.min(sampleSizes[j], 384);
              if (relOffset < blockBuf.length) {
                const sampleBuf = blockBuf.subarray(
                  relOffset,
                  Math.min(blockBuf.length, relOffset + sampleLen),
                );
                parseSampleBuf(j, sampleBuf);
              }
            }
          } else {
            parseSampleBuf(cur, await file.read(runStartOffset, Math.min(sampleSizes[cur], 384)));
          }

          cur = runEnd;
        }

        if (onProgress && (i % 64 === 0 || endIdx === sampleCount)) {
          const pct = Math.round((endIdx / sampleCount) * 100);
          onProgress(pct, endIdx, sampleCount);
        }
      }

      this.sortedKeys = Array.from(this.telemetryCache.keys()).sort((a, b) => a - b);
      return true;
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') throw e;
      console.warn(
        '[SEIDecoder] Sample table indexing failed, falling back to sequential scan:',
        e,
      );
      return false;
    }
  }

  async parseMp4SeiSequential(
    file: AsyncFileHandle,
    onProgress?: (pct: number, parsedFrames: number, totalFrames: number) => void,
  ): Promise<void> {
    const mdat = await RealTeslaSEIDecoder.findMdat(file);
    if (!mdat) return;

    const mdatEnd = mdat.size > 0 ? mdat.offset + mdat.size : file.size;
    const reader = new BufferedChunkReader(file, mdat.offset, mdatEnd);

    let frameNo = 0;
    let lastValid: TelemetryData | null = null;
    const estTotalFrames = 2160;

    while (true) {
      const nalSize = await reader.readUint32();
      if (nalSize === null) break;

      if (nalSize < 2) {
        if (!reader.skip(nalSize)) break;
        continue;
      }

      const header = await reader.peekByte();
      if (header === null) break;
      if ((header & 0x1f) === 6 && nalSize <= 1024 * 1024) {
        const nal = await reader.readExact(nalSize);
        if (!nal) break;
        const payload = RealTeslaSEIDecoder.extractProtoPayload(nal);
        if (payload) {
          const parsed = RealTeslaSEIDecoder.parseProtobufWire(payload);
          if (parsed) {
            lastValid = parsed;
            this.telemetryCache.set(frameNo, parsed);
            this.hasSeiData = true;
            if (parsed.speed_kmh > this.maxSpeedKmh) {
              this.maxSpeedKmh = parsed.speed_kmh;
            }
          } else if (lastValid) {
            this.telemetryCache.set(frameNo, { ...lastValid });
          }
        }
        frameNo++;
        if (onProgress && frameNo % 100 === 0) {
          const pct = Math.min(99, Math.round((frameNo / estTotalFrames) * 100));
          onProgress(pct, frameNo, estTotalFrames);
        }
      } else if (!reader.skip(nalSize)) {
        break;
      }
    }

    this.sortedKeys = Array.from(this.telemetryCache.keys()).sort((a, b) => a - b);
    if (onProgress) {
      onProgress(100, frameNo, frameNo);
    }
  }

  parseMp4Buffer(
    data: Uint8Array,
    onProgress?: (pct: number, parsedFrames: number, totalFrames: number) => void,
  ): boolean {
    try {
      const findBox = (
        buf: Uint8Array,
        targetType: string,
        start = 0,
        end = buf.length,
      ): { offset: number; size: number } | null => {
        let p = start;
        const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        while (p + 8 <= end) {
          const sz = view.getUint32(p, false);
          const type = String.fromCharCode(buf[p + 4], buf[p + 5], buf[p + 6], buf[p + 7]);
          if (type === targetType) {
            return { offset: p + 8, size: sz - 8 };
          }
          if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(type)) {
            const child = findBox(buf, targetType, p + 8, p + sz);
            if (child) return child;
          }
          if (sz <= 0) break;
          p += sz;
        }
        return null;
      };

      // 1. Find moov atom
      let moovBox: { offset: number; size: number } | null = null;
      let p = 0;
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      while (p + 8 <= data.length) {
        const sz = view.getUint32(p, false);
        const type = String.fromCharCode(data[p + 4], data[p + 5], data[p + 6], data[p + 7]);
        if (type === 'moov') {
          moovBox = { offset: p + 8, size: sz - 8 };
          break;
        }
        if (sz <= 0) break;
        p += sz;
      }
      if (!moovBox) return false;
      this.setSampleTimes(
        parseVideoSampleTimes(data.subarray(moovBox.offset, moovBox.offset + moovBox.size)),
      );

      // 2. Find stsz
      const stszBox = findBox(data, 'stsz', moovBox.offset, moovBox.offset + moovBox.size);
      if (!stszBox) return false;
      const uniformSize = view.getUint32(stszBox.offset + 4, false);
      const sampleCount = view.getUint32(stszBox.offset + 8, false);
      if (sampleCount <= 0 || sampleCount > 500000) return false;

      const sampleSizes = new Uint32Array(sampleCount);
      if (uniformSize === 0) {
        for (let i = 0; i < sampleCount; i++) {
          sampleSizes[i] = view.getUint32(stszBox.offset + 12 + i * 4, false);
        }
      } else {
        sampleSizes.fill(uniformSize);
      }

      // 3. Find stco / co64
      let chunkOffsets: Float64Array | null = null;
      const stcoBox = findBox(data, 'stco', moovBox.offset, moovBox.offset + moovBox.size);
      if (stcoBox) {
        const chunkCount = view.getUint32(stcoBox.offset + 4, false);
        chunkOffsets = new Float64Array(chunkCount);
        for (let i = 0; i < chunkCount; i++) {
          chunkOffsets[i] = view.getUint32(stcoBox.offset + 8 + i * 4, false);
        }
      } else {
        const co64Box = findBox(data, 'co64', moovBox.offset, moovBox.offset + moovBox.size);
        if (!co64Box) return false;
        const chunkCount = view.getUint32(co64Box.offset + 4, false);
        chunkOffsets = new Float64Array(chunkCount);
        for (let i = 0; i < chunkCount; i++) {
          const high = view.getUint32(co64Box.offset + 8 + i * 8, false);
          const low = view.getUint32(co64Box.offset + 12 + i * 8, false);
          chunkOffsets[i] = Number((BigInt(high) << 32n) | BigInt(low));
        }
      }

      // 4. Find stsc
      const stscBox = findBox(data, 'stsc', moovBox.offset, moovBox.offset + moovBox.size);
      if (!stscBox) return false;
      const stscCount = view.getUint32(stscBox.offset + 4, false);
      const stscEntries: { firstChunk: number; samplesPerChunk: number }[] = [];
      for (let i = 0; i < stscCount; i++) {
        stscEntries.push({
          firstChunk: view.getUint32(stscBox.offset + 8 + i * 12, false),
          samplesPerChunk: view.getUint32(stscBox.offset + 12 + i * 12, false),
        });
      }

      // 5. Build sampleOffsets
      const sampleOffsets = new Float64Array(sampleCount);
      let curSample = 0;
      let stscIdx = 0;
      for (let c = 0; c < chunkOffsets.length; c++) {
        const chunkNo = c + 1;
        if (stscIdx + 1 < stscEntries.length && chunkNo >= stscEntries[stscIdx + 1].firstChunk) {
          stscIdx++;
        }
        const samplesInChunk = stscEntries[stscIdx].samplesPerChunk;
        let offset = chunkOffsets[c];
        for (let s = 0; s < samplesInChunk && curSample < sampleCount; s++) {
          sampleOffsets[curSample] = offset;
          offset += sampleSizes[curSample];
          curSample++;
        }
      }

      // 6. Fast In-Memory SEI decode (1.2ms for 2,149 frames)
      let lastValid: TelemetryData | null = null;
      for (let i = 0; i < sampleCount; i++) {
        const o = sampleOffsets[i];
        const sampleLen = Math.min(sampleSizes[i], 384);
        if (o + sampleLen <= data.length) {
          let p = o;
          const end = o + sampleLen;
          while (p < end - 4) {
            const nalLen = view.getUint32(p, false);
            p += 4;
            if (nalLen < 2 || p + nalLen > data.length) {
              if ((data[p] & 0x1f) === 6) {
                const peek = data.subarray(p, p + Math.min(nalLen, 256));
                const payload = RealTeslaSEIDecoder.extractProtoPayload(peek);
                if (payload) {
                  const parsed = RealTeslaSEIDecoder.parseProtobufWire(payload);
                  if (parsed) {
                    lastValid = parsed;
                    this.telemetryCache.set(i, parsed);
                    this.hasSeiData = true;
                    if (parsed.speed_kmh > this.maxSpeedKmh) {
                      this.maxSpeedKmh = parsed.speed_kmh;
                    }
                  } else if (lastValid) {
                    this.telemetryCache.set(i, { ...lastValid });
                  }
                }
              }
              break;
            }

            const nalType = data[p] & 0x1f;
            if (nalType === 6) {
              const peek = data.subarray(p, p + Math.min(nalLen, 256));
              const payload = RealTeslaSEIDecoder.extractProtoPayload(peek);
              if (payload) {
                const parsed = RealTeslaSEIDecoder.parseProtobufWire(payload);
                if (parsed) {
                  lastValid = parsed;
                  this.telemetryCache.set(i, parsed);
                  this.hasSeiData = true;
                  if (parsed.speed_kmh > this.maxSpeedKmh) {
                    this.maxSpeedKmh = parsed.speed_kmh;
                  }
                } else if (lastValid) {
                  this.telemetryCache.set(i, { ...lastValid });
                }
              }
              break;
            }
            p += nalLen;
          }
        }

        if (onProgress && (i % 256 === 0 || i === sampleCount - 1)) {
          const pct = Math.round(((i + 1) / sampleCount) * 100);
          onProgress(pct, i + 1, sampleCount);
        }
      }

      this.sortedKeys = Array.from(this.telemetryCache.keys()).sort((a, b) => a - b);
      return true;
    } catch (e) {
      console.warn('[SEIDecoder] In-memory parse failed:', e);
      return false;
    }
  }

  async parseMp4Sei(
    file: AsyncFileHandle,
    onProgress?: (pct: number, parsedFrames: number, totalFrames: number) => void,
  ): Promise<void> {
    // Keep single-read I/O for small clips without allocating an entire dashcam segment.
    if (file.size > 0 && file.size <= 8 * 1024 * 1024) {
      try {
        let wholeBytes: Uint8Array | null = null;
        if (file.readAll) {
          wholeBytes = await file.readAll();
        } else {
          wholeBytes = await file.read(0, file.size);
        }

        if (wholeBytes && wholeBytes.length === file.size) {
          const ok = this.parseMp4Buffer(wholeBytes, onProgress);
          if (ok) return;
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        console.warn('[SEIDecoder] In-memory parse failed, falling back:', err);
      }
    }

    // 2. Fallback to sample table chunk reading
    const ok = await this.parseMp4SeiSampleTable(file, onProgress);
    if (!ok) {
      await this.parseMp4SeiSequential(file, onProgress);
    }
  }

  getFrameTelemetry(frameIdx: number): TelemetryData {
    if (this.hasSeiData && this.telemetryCache.has(frameIdx)) {
      return this.telemetryCache.get(frameIdx)!;
    }

    if (this.hasSeiData && this.sortedKeys.length > 0) {
      const keys = this.sortedKeys;
      let low = 0;
      let high = keys.length - 1;

      while (low <= high) {
        const mid = (low + high) >>> 1;
        if (keys[mid] === frameIdx) return this.telemetryCache.get(keys[mid])!;
        if (keys[mid] < frameIdx) low = mid + 1;
        else high = mid - 1;
      }

      const pos = low;
      let closestIdx = keys[0];
      if (pos >= keys.length) {
        closestIdx = keys[keys.length - 1];
      } else if (pos === 0) {
        closestIdx = keys[0];
      } else {
        const before = keys[pos - 1];
        const after = keys[pos];
        closestIdx = frameIdx - before <= after - frameIdx ? before : after;
      }
      return this.telemetryCache.get(closestIdx) || DEFAULT_TELEMETRY;
    }

    return DEFAULT_TELEMETRY;
  }
}
