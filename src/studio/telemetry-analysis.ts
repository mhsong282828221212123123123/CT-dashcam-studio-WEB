import { BlobFileHandle, RealTeslaSEIDecoder } from '@/core/sei-decoder';

import type { SeiProgress } from './store';
import type { SeiWorkerRequest, SeiWorkerResponse } from '@/core/sei-worker';

const STALL_MS = 12_000;

const createWorker = () =>
  new Worker(new URL('../core/sei-worker.ts', import.meta.url), { type: 'module' });

export const createTelemetryAnalysis = (makeWorker = createWorker) => {
  let worker: Worker | null = null;
  let cancelCurrent: (() => void) | null = null;

  const discardWorker = () => {
    worker?.terminate();
    worker = null;
  };

  const cancel = () => cancelCurrent?.();

  const start = (
    request: SeiWorkerRequest,
    onProgress: (progress: SeiProgress) => void,
    onFinish: (decoder: RealTeslaSEIDecoder | null) => void,
  ) => {
    cancel();
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let retrying = false;
    let lastFrame = 0;

    const cleanup = () => {
      clearTimeout(timer);
      if (worker) {
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
      }
      cancelCurrent = null;
      controller.abort();
    };

    cancelCurrent = () => {
      cleanup();
      discardWorker();
    };

    const finish = (decoder: RealTeslaSEIDecoder | null) => {
      if (signal.aborted) return;
      cleanup();
      onFinish(decoder);
    };

    const fail = (error: unknown) => {
      if (signal.aborted) return;
      console.warn('[SEI] Local analysis failed', error);
      finish(null);
    };

    const armTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const error = new Error('SEI analysis stalled');
        if (retrying) fail(error);
        else retry(error);
      }, STALL_MS);
    };

    const progress = (pct: number, parsedFrames: number, totalFrames: number) => {
      if (signal.aborted || parsedFrames <= lastFrame) return;
      lastFrame = parsedFrames;
      armTimer();
      onProgress({ pct, parsedFrames, totalFrames });
    };

    const retry = (error: unknown) => {
      if (signal.aborted || retrying) return;
      retrying = true;
      discardWorker();
      console.warn('[SEI] Worker unavailable, retrying locally', error);
      lastFrame = 0;
      armTimer();
      onProgress({ pct: 0 });
      const decoder = new RealTeslaSEIDecoder();
      decoder
        .parseMp4Sei(new BlobFileHandle(request.file, signal), progress)
        .then(() => finish(decoder), fail);
    };

    armTimer();
    onProgress({ pct: 0 });
    try {
      worker ??= makeWorker();
      worker.onerror = retry;
      worker.onmessageerror = retry;
      worker.onmessage = ({ data }: MessageEvent<SeiWorkerResponse>) => {
        if (
          signal.aborted ||
          retrying ||
          data.generation !== request.generation ||
          data.clipId !== request.clipId
        )
          return;
        if (data.type === 'progress') {
          progress(data.pct, data.parsedFrames, data.totalFrames);
          return;
        }
        if (data.type === 'error') {
          retry(data.error);
          return;
        }
        const decoder = new RealTeslaSEIDecoder();
        try {
          decoder.telemetryCache = new Map(data.entries);
          decoder.sortedKeys = Array.from(decoder.telemetryCache.keys()).sort((a, b) => a - b);
          decoder.maxSpeedKmh = data.maxSpeedKmh;
          decoder.hasSeiData = data.hasSeiData;
          decoder.setSampleTimes(data.sampleTimesSec);
        } catch (error) {
          retry(error);
          return;
        }
        finish(decoder);
      };
      worker.postMessage(request);
    } catch (error) {
      retry(error);
    }
  };

  return {
    start,
    cancel,
    dispose: () => {
      cancel();
      discardWorker();
    },
  };
};
