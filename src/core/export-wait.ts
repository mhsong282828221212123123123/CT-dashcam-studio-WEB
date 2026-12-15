import { i18n } from '@/i18n';

export const waitForExport = <T>(operation: Promise<T>, signal: AbortSignal, timeout = 30000) =>
  new Promise<T>((resolve, reject) => {
    const clear = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    };
    const abort = () => {
      clear();
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      clear();
      reject(new Error(i18n.t('error_export_finalize_timeout')));
    }, timeout);
    signal.addEventListener('abort', abort, { once: true });
    operation.then(
      (value) => {
        clear();
        resolve(value);
      },
      (error: unknown) => {
        clear();
        reject(error);
      },
    );
    if (signal.aborted) abort();
  });

export const seekDecoded = async (
  video: HTMLVideoElement,
  time: number,
  signal: AbortSignal,
  timeout: number,
) => {
  const target = video.duration > 0 ? Math.min(video.duration, time) : time;
  const ready = () =>
    !video.seeking &&
    video.readyState >= 2 &&
    video.videoWidth > 0 &&
    Math.abs(video.currentTime - target) < 0.002;
  for (let attempt = 0; attempt < 2; attempt++) {
    signal.throwIfAborted();
    if (ready()) return;
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        video.removeEventListener('seeked', check);
        video.removeEventListener('loadeddata', check);
        video.removeEventListener('canplay', check);
        resolve();
      };
      const check = () => {
        if (ready()) finish();
      };
      const timer = setTimeout(finish, timeout);
      signal.addEventListener('abort', finish, { once: true });
      video.addEventListener('seeked', check);
      video.addEventListener('loadeddata', check);
      video.addEventListener('canplay', check);
      try {
        video.currentTime = target;
      } catch {
        finish();
      }
    });
  }
  signal.throwIfAborted();
  if (!ready()) throw new Error(i18n.t('error_no_frames'));
};
