import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { BlobFileHandle, RealTeslaSEIDecoder } from '../src/core/sei-decoder';
import { createTelemetryAnalysis } from '../src/studio/telemetry-analysis';

import type { SeiWorkerRequest, SeiWorkerResponse } from '../src/core/sei-worker';

const request = (generation: number): SeiWorkerRequest => ({
  type: 'parse',
  generation,
  clipId: 'clip-' + generation,
  file: new File([new Uint8Array(9)], 'front.mp4'),
});

const complete = (generation: number): SeiWorkerResponse => ({
  ...request(generation),
  type: 'complete',
  entries: [],
  maxSpeedKmh: 50,
  hasSeiData: false,
  sampleTimesSec: new Float64Array([0, 0.05]),
});

const setup = () => {
  type TestWorker = Omit<Worker, 'terminate'> & { terminate: () => void };
  const workers: TestWorker[] = [];
  const analysis = createTelemetryAnalysis(() => {
    const worker = { terminate: vi.fn(), postMessage: vi.fn() } as unknown as TestWorker;
    workers.push(worker);
    return worker;
  });
  const finish = vi.fn();
  const progress = vi.fn();
  const start = (n: number) => analysis.start(request(n), progress, finish);
  const send = (data: SeiWorkerResponse) =>
    workers.at(-1)!.onmessage?.(new MessageEvent('message', { data }));
  return { analysis, workers, finish, progress, start, send };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('reuses an idle worker and drops obsolete clip messages', () => {
  const { analysis, workers, finish, start, send } = setup();
  for (let i = 1; i <= 100; i++) {
    start(i);
    send(complete(i - 1));
    send({ ...complete(i), clipId: 'wrong' });
    send(complete(i));
  }
  expect(workers).toHaveLength(1);
  expect(finish).toHaveBeenCalledTimes(100);
  expect(finish.mock.lastCall?.[0].getFrameIndexAtTime(0.05)).toBe(1);
  expect(vi.getTimerCount()).toBe(0);
  analysis.dispose();
  expect(workers[0].terminate).toHaveBeenCalledOnce();
});

it('cancels a busy worker and ignores queued results after switching clips', () => {
  const { workers, finish, start, send } = setup();
  start(1);
  const stale = workers[0].onmessage!.bind(workers[0]);
  start(2);
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  stale(new MessageEvent('message', { data: complete(1) }));
  expect(finish).not.toHaveBeenCalled();
  send(complete(2));
  expect(finish).toHaveBeenCalledOnce();
});

it.each(['error', 'messageerror', 'parse', 'postMessage'])(
  'recovers from %s once',
  async (event) => {
    const { workers, finish, start, send } = setup();
    const parse = vi.spyOn(RealTeslaSEIDecoder.prototype, 'parseMp4Sei').mockResolvedValue();
    start(1);
    if (event === 'postMessage') {
      send(complete(1));
      finish.mockClear();
      workers[0].postMessage = () => {
        throw new Error('cannot clone file');
      };
      start(2);
    } else if (event === 'parse') {
      send({ ...request(1), type: 'error', error: 'parse failed' });
    } else if (event === 'error') {
      workers[0].onerror?.(new Event('error') as ErrorEvent);
    } else {
      workers[0].onmessageerror?.(new MessageEvent('messageerror'));
    }
    await vi.advanceTimersByTimeAsync(25_000);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(parse).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledExactlyOnceWith(expect.any(RealTeslaSEIDecoder));
    start(3);
    send(complete(3));
    expect(workers).toHaveLength(2);
    expect(finish).toHaveBeenCalledTimes(2);
  },
);

it('only resets the deadline on real progress and exits even if the retry hangs', async () => {
  const { workers, finish, start, send } = setup();
  let resolve!: () => void;
  const pending = new Promise<void>((done) => {
    resolve = done;
  });
  vi.spyOn(RealTeslaSEIDecoder.prototype, 'parseMp4Sei').mockReturnValue(pending);
  start(1);
  const partial = {
    ...request(1),
    type: 'progress' as const,
    pct: 50,
    parsedFrames: 10,
    totalFrames: 20,
  };
  vi.advanceTimersByTime(10_000);
  send(partial);
  vi.advanceTimersByTime(10_000);
  expect(workers[0].terminate).not.toHaveBeenCalled();
  send(partial);
  vi.advanceTimersByTime(2_000);
  expect(workers[0].terminate).toHaveBeenCalledOnce();
  expect(finish).not.toHaveBeenCalled();
  vi.advanceTimersByTime(12_000);
  resolve();
  await vi.advanceTimersByTimeAsync(1);
  expect(finish).toHaveBeenCalledExactlyOnceWith(null);
  expect(vi.getTimerCount()).toBe(0);
});

it('stops fallback reads after a clip change', async () => {
  const { analysis, finish, start, send } = setup();
  const parse = vi.spyOn(RealTeslaSEIDecoder.prototype, 'parseMp4Sei');
  start(1);
  send({ ...request(1), type: 'error', error: 'failure' });
  analysis.cancel();
  const file = parse.mock.calls[0][0];
  expect(file).toBeInstanceOf(BlobFileHandle);
  await expect(file.read(0, 1)).rejects.toMatchObject({ name: 'AbortError' });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(finish).not.toHaveBeenCalled();
});

it('clears progress if neither the worker nor local reads are available', async () => {
  const analysis = createTelemetryAnalysis(() => {
    throw new Error('unavailable');
  });
  vi.spyOn(RealTeslaSEIDecoder.prototype, 'parseMp4Sei').mockRejectedValue(
    new Error('file unavailable'),
  );
  const finish = vi.fn();
  analysis.start(request(1), vi.fn(), finish);
  await vi.advanceTimersByTimeAsync(1);
  expect(finish).toHaveBeenCalledExactlyOnceWith(null);
  expect(vi.getTimerCount()).toBe(0);
});
