// Ported & adapted from core/exporter.py (ExportWorker) using WebCodecs + mp4-muxer
import * as Mp4Muxer from 'mp4-muxer';

import { i18n } from '@/i18n';

import { ensureClipFiles, type ClipItem } from './clip-scanner';
import { clampSegmentToMedia } from './clip-timing';
import { prepareCockpit } from './cockpit';
import { RESOLUTIONS, type CameraKey } from './constants';
import { resolveVideoEncoderConfig } from './encoder-config';
import { linkBoosterClips } from './formula-boost';
import { prepareFormula } from './formula-telemetry';
import { retainFonts } from './mod/package';
import { linkPegasusClips } from './overlay-transition';
import { OverlayRenderer, type RenderOptions } from './renderer';
import { prepareRoadsterCockpit } from './roadster-cockpit';
import { DEFAULT_TELEMETRY } from './sei-decoder';
import { isCockpit } from './telemetry-style';

import type { RealTeslaSEIDecoder, TelemetryData } from './sei-decoder';

// Background-safe event loop yield helper that prevents Chromium 1000ms timer throttling in hidden tabs
const fastYield = (): Promise<void> => {
  const { scheduler } = globalThis as typeof globalThis & {
    scheduler?: { yield: () => Promise<void> };
  };
  if (scheduler?.yield) return scheduler.yield();
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      resolve();
    };
    ch.port2.postMessage(null);
  });
};

// Each queued canvas snapshot can retain a full-resolution frame until the encoder accepts it.
const MAX_QUEUED_FRAMES = 4;

const waitForEncoder = async (encoder: VideoEncoder, signal: AbortSignal) => {
  const deadline = performance.now() + 30_000;
  while (encoder.encodeQueueSize > 1 && encoder.state === 'configured') {
    signal.throwIfAborted();
    if (performance.now() >= deadline) throw new Error(i18n.t('error_export_finalize_timeout'));
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

const encodeFrame = (encoder: VideoEncoder, frame: VideoFrame, keyFrame: boolean) => {
  try {
    encoder.encode(frame, { keyFrame });
  } finally {
    frame.close();
  }
};

export interface ExportClipSegment {
  clip: ClipItem;
  startSec: number;
  endSec: number;
  baseTimeStr: string;
}

export interface MultiClipExportConfig {
  segments: ExportClipSegment[];
  getClipDecoder: (clip: ClipItem) => Promise<RealTeslaSEIDecoder | null>;
  sourceFps: number;
  targetFps: number;
  exportSpeed: number;
  resolutionName: keyof typeof RESOLUTIONS;
  options: RenderOptions;
  signal: AbortSignal;
  onProgress: (percent: number, currentSegmentIdx: number, totalSegments: number) => void;
}

export class WebCodecsExporter {
  private signal?: AbortSignal;

  private get isCancelled() {
    return this.signal?.aborted ?? false;
  }

  private getActiveCamKeys(options: RenderOptions): CameraKey[] {
    if (options.layout === 'single') {
      return [options.single_cam || 'front'];
    }
    const keys: CameraKey[] = ['front', 'back', 'left_repeater', 'right_repeater'];
    if (options.pillar_pip) {
      keys.push('left_pillar', 'right_pillar');
    }
    return keys;
  }

  private seekVideoOnce(v: HTMLVideoElement, timeSec: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const targetSec = timeSec <= 0 ? 0.001 : timeSec;
      if (Math.abs(v.currentTime - targetSec) < 0.02 && v.readyState >= 2) {
        resolve();
        return;
      }
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        v.removeEventListener('seeked', onReady);
        v.removeEventListener('loadeddata', onReady);
        v.removeEventListener('canplay', onReady);
        resolve();
      };
      const onReady = () => {
        if (v.readyState >= 2) {
          finish();
        }
      };
      timer = setTimeout(finish, 800);
      v.addEventListener('seeked', onReady);
      v.addEventListener('loadeddata', onReady);
      v.addEventListener('canplay', onReady);
      try {
        v.currentTime = targetSec;
      } catch {
        finish();
      }
    });
  }

  private async warmupSegmentVideos(
    segVideos: Partial<Record<CameraKey, HTMLVideoElement>>,
    startSec: number,
    _isIOS: boolean,
  ): Promise<void> {
    const videos = Object.values(segVideos).filter((v): v is HTMLVideoElement => Boolean(v));
    if (videos.length === 0) return;

    // 1. Wait for metadata on all active segment videos
    await Promise.all(
      videos.map(
        (v) =>
          new Promise<void>((resolve) => {
            if (v.readyState >= 1 && v.videoWidth > 0) {
              resolve();
              return;
            }
            let settled = false;
            const done = () => {
              if (settled) return;
              settled = true;
              v.removeEventListener('loadedmetadata', done);
              v.removeEventListener('error', done);
              resolve();
            };
            const t = setTimeout(done, 2500);
            v.addEventListener(
              'loadedmetadata',
              () => {
                clearTimeout(t);
                done();
              },
              { once: true },
            );
            v.addEventListener(
              'error',
              () => {
                clearTimeout(t);
                done();
              },
              { once: true },
            );
          }),
      ),
    );

    // Helper: Verify on an offscreen 16x16 probe canvas that ctx.drawImage(v) actually paints decoded video pixels
    const probeCanvas = document.createElement('canvas');
    probeCanvas.width = 16;
    probeCanvas.height = 16;
    const probeCtx = probeCanvas.getContext('2d', { willReadFrequently: true });

    const isVideoPaintingValidFrame = (v: HTMLVideoElement): boolean => {
      if (v.readyState < 2 || v.videoWidth === 0 || v.videoHeight === 0 || !probeCtx) {
        return false;
      }
      try {
        probeCtx.clearRect(0, 0, 16, 16);
        probeCtx.drawImage(v, 0, 0, 16, 16);
        const data = probeCtx.getImageData(0, 0, 16, 16).data;
        // If drawImage failed to copy any texture, alpha (data[3]) remains 0
        if (data[3] === 0) return false;
        // Check that the texture is not an uninitialized all-black [0,0,0,255] CVPixelBuffer
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] > 2 || data[i + 1] > 2 || data[i + 2] > 2) {
            return true;
          }
        }
        return false;
      } catch {
        return false;
      }
    };

    const waitSeeked = (
      v: HTMLVideoElement,
      targetTime: number,
      timeoutMs = 800,
    ): Promise<void> => {
      return new Promise<void>((resolve) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          v.removeEventListener('seeked', onSeeked);
          resolve();
        };
        const onSeeked = () => {
          if (typeof v.requestVideoFrameCallback === 'function') {
            const rvfcTimer = setTimeout(finish, 60);
            v.requestVideoFrameCallback(() => {
              clearTimeout(rvfcTimer);
              finish();
            });
          } else {
            finish();
          }
        };
        timer = setTimeout(finish, timeoutMs);
        v.addEventListener('seeked', onSeeked, { once: true });
        try {
          const clamped = v.duration > 0 ? Math.min(v.duration, targetTime) : targetTime;
          v.currentTime = clamped;
        } catch {
          finish();
        }
      });
    };

    // 2. Prime hardware decoder (play -> decode 1st frame -> pause -> seek to startSec -> verify pixels on probeCanvas)
    const initTargetSec = startSec <= 0 ? 0.01 : startSec;

    await Promise.all(
      videos.map(async (v) => {
        try {
          v.muted = true;
          v.playsInline = true;
          v.playbackRate = 1.0;

          // Step A: Play briefly to force iOS WebKit AVPlayerItemVideoOutput / VideoToolbox allocation
          if (startSec > 0.05) {
            try {
              v.currentTime = Math.max(0, startSec - 0.04);
            } catch {}
          }

          await new Promise<void>((resolve) => {
            let done = false;
            const finishPrime = () => {
              if (done) return;
              done = true;
              v.removeEventListener('playing', onPlaying);
              v.removeEventListener('timeupdate', finishPrime);
              resolve();
            };
            const onPlaying = () => {
              if (typeof v.requestVideoFrameCallback === 'function') {
                const t = setTimeout(finishPrime, 120);
                v.requestVideoFrameCallback(() => {
                  clearTimeout(t);
                  finishPrime();
                });
              } else {
                setTimeout(finishPrime, 90);
              }
            };
            const timeout = setTimeout(finishPrime, 450);
            v.addEventListener('playing', onPlaying, { once: true });
            v.addEventListener(
              'timeupdate',
              () => {
                clearTimeout(timeout);
                finishPrime();
              },
              { once: true },
            );
            v.play().catch(() => {
              clearTimeout(timeout);
              finishPrime();
            });
          });

          try {
            v.pause();
          } catch {}

          // Step B: Seek to exact target startSec
          await waitSeeked(v, initTargetSec, 900);

          // Step C: Verify that ctx.drawImage(v) actually paints decoded non-black pixels before starting export
          const deadline = performance.now() + 1800;
          let attempt = 0;
          while (
            !isVideoPaintingValidFrame(v) &&
            performance.now() < deadline &&
            !this.isCancelled
          ) {
            attempt++;
            if (attempt % 2 === 1) {
              // Nudge currentTime by 1 frame (+0.035s) and back to force AVFoundation frame decode
              const nudgeSec = initTargetSec + 0.035 * attempt;
              await waitSeeked(v, nudgeSec, 350);
              if (isVideoPaintingValidFrame(v)) {
                await waitSeeked(v, initTargetSec, 350);
                break;
              }
            } else {
              // Brief play-pause pulse to wake decoder output
              try {
                await v.play();
                await new Promise((r) => setTimeout(r, 60));
                v.pause();
              } catch {}
              await waitSeeked(v, initTargetSec, 350);
            }
          }
        } catch {}
      }),
    );
  }

  /**
   * Android-exclusive Pause-free Continuous Streaming + Dynamic Soft-Sync Mode:
   * 1. Continuous low-speed forward playback (baseRate = 0.5x) with zero per-frame pause, avoiding MediaCodec restart stalls.
   * 2. Synchronous canvas rendering & encoding immediately upon frame arrival via requestVideoFrameCallback.
   * 3. For 1x exports: captures every newly presented master frame (> lastTime + 0.01) with true real-time PTS (zero 3:2 pulldown judder).
   * 4. For secondary cameras: zero seek calls; dynamically modulates playbackRate (P-Controller) to seamlessly lock sync.
   * 5. Conditional backpressure only if hardware encoder queue exceeds 4.
   */
  private async exportSegmentStreamingAndroid(
    segment: ExportClipSegment,
    segVideos: Partial<Record<CameraKey, HTMLVideoElement>>,
    videoKeys: CameraKey[],
    decoder: RealTeslaSEIDecoder | null,
    exportCanvas: HTMLCanvasElement,
    videoEncoder: VideoEncoder,
    config: MultiClipExportConfig,
    totalSourceSec: number,
    cumulativeCompletedSec: number,
    segIdx: number,
    onFrameEncoded: () => void,
    getOutputFrameCount: () => number,
    getLastOutputTimestampMicros: () => number,
    setLastOutputTimestampMicros: (t: number) => void,
  ): Promise<void> {
    const activeVideos = videoKeys
      .map((k) => segVideos[k])
      .filter((v): v is HTMLVideoElement => Boolean(v));
    const masterVideo = segVideos['front'] || activeVideos[0];
    if (!masterVideo) return;

    // 1. 세그먼트 시작점으로 최초 1회만 정밀 시크
    await Promise.all(activeVideos.map((v) => this.seekVideoOnce(v, segment.startSec)));

    // 2. 기본 저속 배속 설정 (baseRate = 0.5: 캔버스 합성 및 인코딩이 1프레임 시간 내에 안정적으로 끝나는 속도)
    const baseRate = 0.5;
    for (const v of activeVideos) {
      v.muted = true;
      v.playsInline = true;
      v.playbackRate = baseRate;
    }

    // 3. 모든 활성 비디오 연속 재생 시작 (매 프레임 pause 절대 하지 않고 연속 스트리밍 유지)
    await Promise.all(activeVideos.map((v) => v.play().catch(() => {})));

    const isOneX = config.exportSpeed === 1.0;
    const stepSec = (1.0 / config.targetFps) * config.exportSpeed;
    let nextTargetSourceSec = segment.startSec;
    let lastCapturedMediaTime = -1;
    let lastFrameWallTime = performance.now();

    while (!this.isCancelled) {
      // 브라우저 백그라운드 정책 등으로 일시정지되었을 경우 안전 재개 (백프레셔 상태가 아닐 때)
      if (masterVideo.paused && videoEncoder.encodeQueueSize < MAX_QUEUED_FRAMES) {
        for (const v of activeVideos) {
          if (v.paused) v.play().catch(() => {});
        }
      }

      // requestVideoFrameCallback을 통해 GPU 하드웨어 디코더가 새 프레임을 렌더할 때까지 대기
      const frameMeta = await new Promise<{ mediaTime: number }>((resolve) => {
        let settled = false;
        let timeoutId: ReturnType<typeof setTimeout> | null = null;

        const onFrame = (_now: number, metadata?: VideoFrameCallbackMetadata) => {
          if (settled) return;
          settled = true;
          if (timeoutId) clearTimeout(timeoutId);
          resolve({ mediaTime: metadata?.mediaTime ?? masterVideo.currentTime });
        };

        timeoutId = setTimeout(() => {
          if (settled) return;
          settled = true;
          resolve({ mediaTime: masterVideo.currentTime });
        }, 400);

        if (typeof masterVideo.requestVideoFrameCallback === 'function') {
          masterVideo.requestVideoFrameCallback(onFrame);
        } else {
          setTimeout(() => {
            if (settled) return;
            settled = true;
            resolve({ mediaTime: masterVideo.currentTime });
          }, 35);
        }
      });

      if (this.isCancelled) break;

      const mediaTime = frameMeta.mediaTime;

      // 영상 종료 조건 확인: 비디오가 끝났고 더 이상 새 프레임이 없으면 종료
      if (masterVideo.ended && mediaTime <= lastCapturedMediaTime) {
        break;
      }
      if (mediaTime >= segment.endSec + 0.1) {
        break;
      }

      // 직전 캡처 시간과 동일하면 새 비디오 프레임이 디코딩될 때까지 대기
      if (mediaTime <= lastCapturedMediaTime) {
        if (performance.now() - lastFrameWallTime > 5000) {
          console.warn('[Android Exporter] Video stalled for > 5s, ending segment');
          break;
        }
        continue;
      }
      lastFrameWallTime = performance.now();

      // 세그먼트 시작점 이전 프레임 또는 디코딩 미완료 프레임 무시 (블랙스크린 방지)
      if (
        mediaTime < segment.startSec - 0.03 ||
        masterVideo.readyState < 2 ||
        masterVideo.videoWidth === 0
      ) {
        continue;
      }

      // 4. 프레임 캡처 여부 판별:
      // - 1배속: 마스터 비디오에서 새 프레임이 올라올 때마다(> lastCapturedMediaTime + 0.01) 모두 캡처하여 풀다운 저더 0%
      // - 배속: nextTargetSourceSec 간격으로 건너뛰며 캡처
      const shouldCapture = isOneX
        ? mediaTime > lastCapturedMediaTime + 0.01
        : mediaTime >= nextTargetSourceSec - 0.005;

      if (shouldCapture) {
        lastCapturedMediaTime = mediaTime;
        if (!isOneX) {
          nextTargetSourceSec += stepSec;
        }

        // 5. 보조 카메라 시크 금지 -> playbackRate 비례 제어 (Soft Sync)
        for (const v of activeVideos) {
          if (v !== masterVideo) {
            const diff = masterVideo.currentTime - v.currentTime;
            if (Math.abs(diff) > 0.5) {
              // 0.5초 이상 완전히 벌어졌을 때만 예외적으로 시크
              v.currentTime = masterVideo.currentTime;
            } else {
              // diff > 0이면 보조 카메라가 느리므로 가속, diff < 0이면 감속
              const adjustedRate = Math.max(0.2, Math.min(1.0, baseRate + diff * 1.5));
              v.playbackRate = adjustedRate;
            }
          }
        }

        // 6. Canvas 렌더링
        const currentFrameIdx = Math.round(mediaTime * config.sourceFps);
        const telemetryFrameIdx = decoder
          ? decoder.getFrameIndexAtTime(mediaTime, config.sourceFps)
          : currentFrameIdx;
        const telemetry: TelemetryData = decoder
          ? decoder.getFrameTelemetry(telemetryFrameIdx)
          : config.options.mod ||
              config.options.telemetryStyle === 'formula' ||
              isCockpit(config.options.telemetryStyle)
            ? DEFAULT_TELEMETRY
            : { ...DEFAULT_TELEMETRY };

        const timestampText = segment.baseTimeStr;

        OverlayRenderer.render(
          exportCanvas,
          segVideos,
          telemetry,
          timestampText,
          mediaTime,
          currentFrameIdx,
          config.sourceFps,
          config.options,
          decoder,
          segment.clip,
        );

        // 7. 출력 타임스탬프 계산 및 VideoEncoder 인코딩
        const count = getOutputFrameCount();
        let timestampMicros: number;
        if (isOneX) {
          const relSec = Math.max(0, mediaTime - segment.startSec);
          timestampMicros = Math.round((cumulativeCompletedSec + relSec) * 1_000_000);
        } else {
          timestampMicros = Math.round((count * 1_000_000) / config.targetFps);
        }
        if (count === 0 && cumulativeCompletedSec === 0) {
          timestampMicros = 0;
        }

        const prevTimestamp = getLastOutputTimestampMicros();
        if (timestampMicros <= prevTimestamp) {
          timestampMicros = prevTimestamp + 1000;
        }
        setLastOutputTimestampMicros(timestampMicros);

        const durationMicros = Math.round(1_000_000 / config.targetFps);
        const keyIntervalFrames = Math.max(1, Math.round(config.targetFps * 4));
        const isKeyFrame = count === 0 || count % keyIntervalFrames === 0;

        const frame = new VideoFrame(exportCanvas, {
          timestamp: timestampMicros,
          duration: durationMicros,
        });

        encodeFrame(videoEncoder, frame, isKeyFrame);

        onFrameEncoded();

        // 8. 진행도(Progress) 계산: 실제 처리된 원본 영상 시간 기반으로 부드럽게 0% ~ 99% 증가
        const segDuration = Math.max(0.01, segment.endSec - segment.startSec);
        const segElapsed = Math.max(0, Math.min(segDuration, mediaTime - segment.startSec));
        const overallElapsedSec = cumulativeCompletedSec + segElapsed;
        const progressPct = Math.min(99, Math.round((overallElapsedSec / totalSourceSec) * 100));
        config.onProgress(progressPct, segIdx + 1, config.segments.length);

        // 9. 조건부 백프레셔: 하드웨어 인코더 큐가 한도에 도달하면 일시적으로 pause 후 큐가 1 이하로 빠지면 재생 재개
        if (videoEncoder.encodeQueueSize >= MAX_QUEUED_FRAMES && !this.isCancelled) {
          for (const v of activeVideos) {
            if (!v.paused) {
              try {
                v.pause();
              } catch {}
            }
          }
          await waitForEncoder(videoEncoder, config.signal);
          if (!this.isCancelled) {
            for (const v of activeVideos) {
              v.play().catch(() => {});
            }
          }
        }
      }

      if (mediaTime >= segment.endSec || masterVideo.ended) {
        break;
      }
    }

    // 세그먼트 종료 시 모든 비디오 정지 및 배속 원복
    for (const v of activeVideos) {
      try {
        v.pause();
        v.playbackRate = 1.0;
      } catch {}
    }
  }

  async exportMultiClip(config: MultiClipExportConfig): Promise<Blob> {
    if (isCockpit(config.options.telemetryStyle))
      await prepareCockpit(config.options.telemetryStyle);
    if (config.options.telemetryStyle === 'formula') await prepareFormula();
    if (config.options.telemetryStyle === 'roadster') await prepareRoadsterCockpit();
    this.signal = config.signal;
    config.signal.throwIfAborted();

    // Platform detection: Android (needs Samsung MediaCodec B-frame & buffer workarounds) vs iOS (native VideoToolbox)
    const isAndroid = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
    const isIOS =
      typeof navigator !== 'undefined' &&
      (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
    const isMobile =
      isAndroid ||
      isIOS ||
      (typeof window !== 'undefined' &&
        window.matchMedia(
          '(max-width: 850px), (pointer: coarse), ((orientation: landscape) and (max-height: 600px))',
        ).matches);

    const resConfig = RESOLUTIONS[config.resolutionName] || RESOLUTIONS['fhd'];
    const [targetW, targetH] = resConfig.size;

    // Render canvas setup
    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = targetW;
    exportCanvas.height = targetH;

    // mp4-muxer setup
    const muxer = new Mp4Muxer.Muxer({
      target: new Mp4Muxer.ArrayBufferTarget(),
      video: {
        codec: 'avc',
        width: targetW,
        height: targetH,
      },
      fastStart: 'in-memory',
      firstTimestampBehavior: 'offset',
    });

    let videoEncoder: VideoEncoder | null = null;
    let receivedChunkCount = 0;
    const encoding: { error?: DOMException; decoderConfig?: VideoDecoderConfig } = {};
    let decoderConfigSent = false;

    const releaseFonts = retainFonts(config.options.mod);
    try {
      const { encoderConfig } = await resolveVideoEncoderConfig(
        config.resolutionName,
        config.targetFps,
      );
      videoEncoder = new VideoEncoder({
        output: (chunk, meta) => {
          receivedChunkCount++;

          if (!decoderConfigSent) {
            const raw = meta?.decoderConfig;
            const safeDecoderConfig: VideoDecoderConfig = {
              codec: raw?.codec || encoderConfig.codec,
              codedWidth: raw?.codedWidth || targetW,
              codedHeight: raw?.codedHeight || targetH,
              ...(raw?.description ? { description: raw.description } : {}),
              colorSpace: {
                primaries: 'bt709',
                transfer: 'bt709',
                matrix: 'bt709',
                fullRange: false,
              },
            };
            encoding.decoderConfig = safeDecoderConfig;
            muxer.addVideoChunk(chunk, { decoderConfig: safeDecoderConfig });
            if (raw?.description || receivedChunkCount >= 3) {
              decoderConfigSent = true;
            }
          } else {
            muxer.addVideoChunk(chunk);
          }
        },
        error: (e) => {
          console.error('VideoEncoder error:', e);
          encoding.error = e;
        },
      });

      videoEncoder.configure(encoderConfig);

      config.onProgress(0, 1, config.segments.length);

      const frameStepSec = (1.0 / config.targetFps) * config.exportSpeed;
      let totalSourceSec = config.segments.reduce(
        (sum, seg) => sum + Math.max(0.01, seg.endSec - seg.startSec),
        0,
      );
      let totalFrames = Math.max(1, Math.ceil(totalSourceSec / frameStepSec));

      let outputFrameCount = 0;
      let cumulativeCompletedSec = 0;
      let lastOutputTimestampMicros = -1;

      for (let segIdx = 0; segIdx < config.segments.length; segIdx++) {
        if (this.isCancelled) break;
        let segment = config.segments[segIdx];

        // Prepare video elements for this clip's cameras
        await ensureClipFiles(segment.clip);
        const segVideos: Partial<Record<CameraKey, HTMLVideoElement>> = {};
        const objectUrls: string[] = [];
        try {
          const activeCamKeys = this.getActiveCamKeys(config.options);
          const camKeys = (Object.keys(segment.clip.cams) as CameraKey[]).filter((k) =>
            activeCamKeys.includes(k),
          );

          const hiddenContainer = document.getElementById('hidden-video-container');

          for (const k of camKeys) {
            const file = segment.clip.cams[k];
            if (!file) continue;
            const url = URL.createObjectURL(file);
            objectUrls.push(url);

            const v = document.createElement('video');
            v.src = url;
            v.muted = true;
            v.playsInline = true;
            v.setAttribute('playsinline', '');
            v.setAttribute('webkit-playsinline', '');
            v.preload = 'auto';
            v.style.width = '1px';
            v.style.height = '1px';
            v.style.opacity = '0.01';
            v.style.pointerEvents = 'none';
            if (hiddenContainer) {
              hiddenContainer.appendChild(v);
            }
            try {
              v.load();
            } catch {}
            segVideos[k] = v;
          }

          // Preload, prime hardware decoders, seek to segment.startSec, and verify actual canvas pixel output before encoding
          await this.warmupSegmentVideos(segVideos, segment.startSec, isIOS);

          // A SavedClip may end after only a few seconds. Never encode the scanner's
          // 60-second estimate after the master video has already ended.
          const masterVideo = segVideos.front || Object.values(segVideos).find(Boolean);
          const actualSegment = clampSegmentToMedia(segment, masterVideo?.duration ?? NaN);
          totalSourceSec +=
            actualSegment.endSec - actualSegment.startSec - (segment.endSec - segment.startSec);
          totalFrames = Math.max(1, Math.ceil(totalSourceSec / frameStepSec));
          segment = actualSegment;

          const decoder = await config.getClipDecoder(segment.clip);
          const videoKeys = Object.keys(segVideos) as CameraKey[];

          if (isAndroid) {
            // Android: Pause 없는 연속 저속 재생 + 동적 배속 싱크 (Soft Sync)
            await this.exportSegmentStreamingAndroid(
              segment,
              segVideos,
              videoKeys,
              decoder,
              exportCanvas,
              videoEncoder,
              config,
              totalSourceSec,
              cumulativeCompletedSec,
              segIdx,
              () => {
                outputFrameCount++;
              },
              () => outputFrameCount,
              () => lastOutputTimestampMicros,
              (t: number) => {
                lastOutputTimestampMicros = t;
              },
            );
          } else {
            // PC & iOS: Fast Step-Seek Mode (Apple VideoToolbox / NVENC at maximum hardware throughput)
            let currentSourceSec = segment.startSec;
            let isFirstSegmentFrame = true;

            while (currentSourceSec < segment.endSec - 1e-9 && !this.isCancelled) {
              if (videoEncoder.encodeQueueSize >= MAX_QUEUED_FRAMES) {
                await waitForEncoder(videoEncoder, config.signal);
              }
              if (encoding.error)
                throw new Error(i18n.t('error_encoder', { 0: encoding.error.message }));
              config.signal.throwIfAborted();
              if (isFirstSegmentFrame) {
                // Frame #0 is already pre-seeked and pixel-verified by warmupSegmentVideos
                isFirstSegmentFrame = false;
              } else {
                // Sync all camera videos to currentSourceSec and ensure frame data is decoded
                await Promise.all(
                  videoKeys.map((k) => {
                    const v = segVideos[k];
                    if (!v) return Promise.resolve();
                    return new Promise<void>((resolve) => {
                      const targetSec = currentSourceSec <= 0 ? 0.01 : currentSourceSec;
                      if (
                        Math.abs(v.currentTime - targetSec) < 0.002 &&
                        v.readyState >= 2 &&
                        v.videoWidth > 0
                      ) {
                        resolve();
                        return;
                      }

                      let settled = false;
                      let timeoutId: ReturnType<typeof setTimeout> | null = null;

                      const finish = () => {
                        if (settled) return;
                        settled = true;
                        if (timeoutId) clearTimeout(timeoutId);
                        v.removeEventListener('seeked', onSeeked);
                        v.removeEventListener('loadeddata', onSeeked);
                        v.removeEventListener('canplay', onSeeked);
                        resolve();
                      };

                      const onSeeked = () => {
                        if (v.readyState >= 2) {
                          finish();
                        }
                      };
                      timeoutId = setTimeout(finish, isMobile ? 800 : 400);
                      v.addEventListener('seeked', onSeeked);
                      v.addEventListener('loadeddata', onSeeked);
                      v.addEventListener('canplay', onSeeked);
                      try {
                        v.currentTime =
                          v.duration > 0 ? Math.min(v.duration, targetSec) : targetSec;
                      } catch {
                        finish();
                      }
                    });
                  }),
                );
              }

              const currentFrameIdx = Math.round(currentSourceSec * config.sourceFps);
              const telemetryFrameIdx = decoder
                ? decoder.getFrameIndexAtTime(currentSourceSec, config.sourceFps)
                : currentFrameIdx;
              const telemetry: TelemetryData = decoder
                ? decoder.getFrameTelemetry(telemetryFrameIdx)
                : config.options.mod ||
                    config.options.telemetryStyle === 'formula' ||
                    isCockpit(config.options.telemetryStyle)
                  ? DEFAULT_TELEMETRY
                  : { ...DEFAULT_TELEMETRY };

              const timestampText = segment.baseTimeStr;

              // Render overlay onto offscreen export canvas
              OverlayRenderer.render(
                exportCanvas,
                segVideos,
                telemetry,
                timestampText,
                currentSourceSec,
                currentFrameIdx,
                config.sourceFps,
                config.options,
                decoder,
                segment.clip,
              );

              // Feed to VideoEncoder
              const timestampMicros = Math.round((outputFrameCount * 1_000_000) / config.targetFps);
              const videoFrame = new VideoFrame(exportCanvas, {
                timestamp: timestampMicros,
                duration: Math.round(1_000_000 / config.targetFps),
              });

              const keyIntervalFrames = Math.max(1, Math.round(config.targetFps * 4));
              const keyFrame = outputFrameCount === 0 || outputFrameCount % keyIntervalFrames === 0;
              encodeFrame(videoEncoder, videoFrame, keyFrame);

              outputFrameCount++;
              currentSourceSec += frameStepSec;

              const progressPct = Math.min(100, Math.round((outputFrameCount / totalFrames) * 100));
              config.onProgress(progressPct, segIdx + 1, config.segments.length);

              // Yield event loop without triggering background timer throttling in hidden tabs
              if (outputFrameCount % 4 === 0) {
                await fastYield();
              }
            }
          }

          const next = config.segments[segIdx + 1];
          if (next && config.options.mod) {
            for (const motion of config.options.mod.motions.values())
              motion.linkClips(segment.clip, decoder, next.clip, config.sourceFps);
          }
          if (next && config.options.telemetryStyle === 'formula') {
            linkBoosterClips(segment.clip, decoder, next.clip, config.sourceFps);
          }
          if (next && config.options.telemetryStyle === 'pegasus') {
            linkPegasusClips(segment.clip, decoder, next.clip, config.sourceFps);
          }
          cumulativeCompletedSec += Math.max(0.01, segment.endSec - segment.startSec);
        } finally {
          // Cleanup this segment's video URLs and forcibly release hardware decoders
          for (const url of objectUrls) {
            URL.revokeObjectURL(url);
          }
          for (const k of Object.keys(segVideos) as CameraKey[]) {
            const v = segVideos[k];
            if (v) {
              v.pause();
              v.removeAttribute('src');
              v.load();
              v.remove();
              delete segVideos[k];
            }
          }
        }
      }

      if (this.isCancelled) {
        throw new Error(i18n.t('error_export_cancelled'));
      }

      if (outputFrameCount === 0) {
        throw new Error(i18n.t('error_no_frames'));
      }

      config.onProgress(100, config.segments.length, config.segments.length);

      await videoEncoder.flush();

      if (encoding.error) {
        throw new Error(i18n.t('error_encoder', { 0: encoding.error.message }));
      }

      if (receivedChunkCount === 0) {
        throw new Error(i18n.t('error_no_chunks'));
      }

      // 2. muxer.finalize() 직전 내부 트랙 강제 패치 (최후의 안전장치)
      const defaultSafeConfig: VideoDecoderConfig = {
        codec: encoderConfig.codec,
        codedWidth: targetW,
        codedHeight: targetH,
        description: new Uint8Array(),
        colorSpace: {
          primaries: 'bt709',
          transfer: 'bt709',
          matrix: 'bt709',
          fullRange: false,
        },
      };

      if (encoding.decoderConfig) {
        if (!encoding.decoderConfig.colorSpace) {
          encoding.decoderConfig.colorSpace = {
            primaries: 'bt709',
            transfer: 'bt709',
            matrix: 'bt709',
            fullRange: false,
          };
        }
      }

      try {
        const internals = muxer as unknown as Record<PropertyKey, unknown>;
        const candidates = [
          internals._videoTrack,
          internals.videoTrack,
          internals.track,
          internals._track,
          internals.tracks,
          internals._tracks,
        ];
        for (const sym of Object.getOwnPropertySymbols(internals)) {
          candidates.push(internals[sym]);
        }
        for (const key of Object.getOwnPropertyNames(internals)) {
          candidates.push(internals[key]);
        }
        for (const item of candidates) {
          if (item && typeof item === 'object') {
            type Track = { info?: { decoderConfig?: VideoDecoderConfig } };
            const container = item as Track & { videoTrack?: Track; _videoTrack?: Track };
            const track = container.info
              ? container
              : container.videoTrack || container._videoTrack;
            if (track?.info) {
              if (!track.info.decoderConfig) {
                track.info.decoderConfig = encoding.decoderConfig || defaultSafeConfig;
              } else if (!track.info.decoderConfig.colorSpace) {
                track.info.decoderConfig.colorSpace = {
                  primaries: 'bt709',
                  transfer: 'bt709',
                  matrix: 'bt709',
                  fullRange: false,
                };
              }
            }
          }
        }
      } catch (patchErr) {
        console.warn('[Exporter] Muxer internal track patch check:', patchErr);
      }

      muxer.finalize();

      const { buffer } = muxer.target;
      if (!buffer || buffer.byteLength === 0) {
        throw new Error(i18n.t('error_empty_output'));
      }
      return new Blob([buffer], { type: 'video/mp4' });
    } finally {
      releaseFonts();
      exportCanvas.width = 0;
      exportCanvas.height = 0;
      if (videoEncoder && videoEncoder.state !== 'closed') {
        videoEncoder.close();
      }
    }
  }
}
