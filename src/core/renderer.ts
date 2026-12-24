// Ported & precisely matched to core/renderer.py (OverlayRenderer) using Canvas 2D
import { drawCockpit, FEDERATION_PILLAR_FRACTION } from './cockpit';
import { boosterMotion } from './formula-boost';
import { drawFormulaTelemetry, formulaReady } from './formula-telemetry';
import { OpenStreetMapTileLoader } from './map-loader';
import { drawMod } from './mod/render';
import { pegasusMotion } from './overlay-transition';
import { previewAssetReady } from './preview-assets';
import { drawQRCode } from './qr-code';
import { correctRearFrame } from './rear-correction';
import {
  drawRoadsterCockpit,
  drawRoadsterTelemetry,
  ROADSTER_PORTRAIT_WIDTH,
  ROADSTER_UNIT_WIDTH,
} from './roadster-cockpit';
import { drawSignatureTelemetry, SIGNATURE_WEIGHTS } from './signature-telemetry';
import { CLASSIC_COLORS, drawSteeringPath, smoothSteering } from './steering-path';
import { drawStudioTelemetry } from './studio-telemetry';
import {
  type CardPalette,
  computeModernTelemetryBoxes,
  DEFAULT_CARD_PALETTE,
  driveModeLabel,
  drawModernTelemetry,
  isCockpit,
  type TelemetryStyle,
} from './telemetry-style';

import type { ClipItem } from './clip-scanner';
import type { CameraKey } from './constants';
import type { LoadedMod } from './mod/package';
import type { TelemetryData, RealTeslaSEIDecoder } from './sei-decoder';

const REAR_BOTTOM_CROP = 0.15;

export interface RenderOptions {
  layout: 'front-focus' | 'quad' | 'single';
  single_cam: CameraKey;
  pillar_pip: boolean;
  map: boolean;
  speed: boolean;
  fsd: boolean;
  turn_signal: boolean;
  steering: boolean;
  steering_path: boolean;
  pedal: boolean;
  timestamp: boolean;
  qr: boolean;
  rear_crop: boolean;
  rear_correction: boolean;
  brightness: number; // -100 ~ 100, default 0
  contrast: number; // 0.5 ~ 2.0, default 1.0
  playbackSpeed: number;
  exportSpeed?: number;
  telemetryStyle?: TelemetryStyle;
  mod?: LoadedMod;
  newDriveModeLabels?: boolean;
  cardPalette?: CardPalette;
  telemetryOrder?: string[];
  signatureOrder?: string[];
  draggingCol?: string | null;
}

export const DEFAULT_TELEMETRY_ORDER = [
  'timestamp',
  'steering',
  'turn_signal',
  'speed',
  'pedal',
  'fsd',
];

export const COL_WIDTH_BASE: Record<string, number> = {
  timestamp: 185,
  speed: 162,
  pedal: 176,
  steering: 118,
  turn_signal: 118,
  fsd: 156,
};

export const DEFAULT_RENDER_OPTIONS: RenderOptions = {
  layout: 'front-focus',
  single_cam: 'front',
  pillar_pip: true,
  map: true,
  speed: true,
  fsd: true,
  turn_signal: true,
  steering: true,
  steering_path: false,
  pedal: true,
  timestamp: true,
  qr: true,
  rear_crop: true,
  rear_correction: true,
  brightness: 0,
  contrast: 1.0,
  playbackSpeed: 1.0,
  exportSpeed: 1.0,
  telemetryOrder: [...DEFAULT_TELEMETRY_ORDER],
  draggingCol: null,
};

export const exportRenderOptions = (options: RenderOptions): RenderOptions => ({
  ...options,
  playbackSpeed: 1,
});

const adjustPixels = (
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  brightness: number,
  contrast: number,
) => {
  const pixels = ctx.getImageData(0, 0, width, height);
  const multiplier = (1 + brightness / 100) * contrast;
  const offset = 127.5 * (1 - contrast);
  const lookup = Uint8ClampedArray.from({ length: 256 }, (_, value) => value * multiplier + offset);
  const { data } = pixels;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = lookup[data[i]];
    data[i + 1] = lookup[data[i + 1]];
    data[i + 2] = lookup[data[i + 2]];
  }
  ctx.putImageData(pixels, 0, 0);
};

export class OverlayRenderer {
  private static steeringImg: HTMLImageElement | null = null;

  static {
    if (typeof window !== 'undefined') {
      const img = new Image();
      const baseUrl = import.meta.env?.BASE_URL || '/';
      img.src = `${baseUrl.endsWith('/') ? baseUrl : baseUrl + '/'}models/steering_hud.png`;
      img.onload = () => {
        this.steeringImg = img;
        previewAssetReady();
      };
    }
  }

  static drawSubSlotCover(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    source: CanvasImageSource | null | undefined,
    label: string,
    scale = 1.0,
    bottomCrop = 0,
    correctDistortion = false,
    labelInset = 0,
  ): void {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();

    ctx.fillStyle = '#0b0d10';
    ctx.fillRect(x, y, w, h);

    if (source) {
      try {
        const dimensions = source as {
          videoWidth?: number;
          videoHeight?: number;
          width?: number;
          height?: number;
        };
        const sw = dimensions.videoWidth || dimensions.width || w;
        const sh = dimensions.videoHeight || dimensions.height || h;

        if (sw > 0 && sh > 0) {
          const sRatio = sw / sh;
          const dRatio = w / h;
          let sx = 0,
            sy = 0,
            sCropW = sw,
            sCropH = sh;

          if (sRatio > dRatio) {
            sCropW = sh * dRatio;
            sx = (sw - sCropW) / 2;
          } else {
            sCropH = sw / dRatio;
            sy = (sh - sCropH) / 2;
          }

          // Keep the top of the cover crop fixed and zoom uniformly into it.
          sx += (sCropW * bottomCrop) / 2;
          sCropW *= 1 - bottomCrop;
          sCropH *= 1 - bottomCrop;
          const corrected = correctDistortion
            ? correctRearFrame(source, sw, sh, sx, sy, sCropW, sCropH, w, h)
            : null;
          if (corrected) ctx.drawImage(corrected, x, y, w, h);
          else ctx.drawImage(source, sx, sy, sCropW, sCropH, x, y, w, h);
        }
      } catch {
        // Fallback if video frame not ready
      }
    }

    // Subtle dark slate border
    ctx.strokeStyle = '#1e2430';
    ctx.lineWidth = Math.max(1, Math.round(scale));
    ctx.strokeRect(x, y, w, h);

    // Label Badge - matching PC version: bright yellow background with black bold text
    if (label) {
      this.drawSlotBadge(ctx, x + labelInset, y, label, scale);
    }

    ctx.restore();
  }

  // Matches PC version: small yellow badge in the top-left corner
  static drawSlotBadge(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    label: string,
    scale = 1.0,
  ): void {
    ctx.save();
    const fontSize = Math.max(9, Math.round(11 * scale));
    ctx.font = `bold ${fontSize}px sans-serif`;
    const metrics = ctx.measureText(label);
    const tw = metrics.width;
    const th = fontSize;

    const padX = 6 * scale;
    const padY = 2 * scale;
    const bw = tw + padX * 2;
    const bh = th + padY * 2;

    // Bright yellow badge background
    ctx.fillStyle = 'rgba(250, 204, 21, 0.95)';
    ctx.fillRect(x, y, bw, bh);

    // Black text
    ctx.fillStyle = '#000000';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(label, x + padX, y + padY);

    ctx.restore();
  }

  static drawTurnSignals(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    leftOn: boolean,
    rightOn: boolean,
    frameIdx: number,
    fps = 36.0,
    scale = 1.0,
  ): void {
    const isBlinkPhase = Math.floor((frameIdx / fps) * 3.5) % 2 === 0;
    const lActive = leftOn && isBlinkPhase;
    const rActive = rightOn && isBlinkPhase;

    const lFill = lActive ? '#55f500' : '#262c36';
    const rFill = rActive ? '#55f500' : '#262c36';
    const lEdge = lActive ? '#c8ffd2' : '#444c5a';
    const rEdge = rActive ? '#c8ffd2' : '#444c5a';

    const thick = Math.max(1, Math.round(1.8 * scale));
    const lTipX = cx - Math.round(48 * scale);
    const lHeadX = cx - Math.round(22 * scale);
    const lStemEndX = cx - Math.round(8 * scale);

    const rTipX = cx + Math.round(48 * scale);
    const rHeadX = cx + Math.round(22 * scale);
    const rStemEndX = cx + Math.round(8 * scale);

    const headY = Math.round(17 * scale);
    const stemY = Math.round(7 * scale);

    ctx.save();

    // Left Arrow polygon
    ctx.beginPath();
    ctx.moveTo(lTipX, cy);
    ctx.lineTo(lHeadX, cy - headY);
    ctx.lineTo(lHeadX, cy - stemY);
    ctx.lineTo(lStemEndX, cy - stemY);
    ctx.lineTo(lStemEndX, cy + stemY);
    ctx.lineTo(lHeadX, cy + stemY);
    ctx.lineTo(lHeadX, cy + headY);
    ctx.closePath();
    ctx.fillStyle = lFill;
    ctx.fill();
    ctx.strokeStyle = lEdge;
    ctx.lineWidth = thick;
    ctx.stroke();

    // Right Arrow polygon
    ctx.beginPath();
    ctx.moveTo(rTipX, cy);
    ctx.lineTo(rHeadX, cy - headY);
    ctx.lineTo(rHeadX, cy - stemY);
    ctx.lineTo(rStemEndX, cy - stemY);
    ctx.lineTo(rStemEndX, cy + stemY);
    ctx.lineTo(rHeadX, cy + stemY);
    ctx.lineTo(rHeadX, cy + headY);
    ctx.closePath();
    ctx.fillStyle = rFill;
    ctx.fill();
    ctx.strokeStyle = rEdge;
    ctx.lineWidth = thick;
    ctx.stroke();

    ctx.restore();
  }

  static drawRotatedSteering(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    angleDeg: number,
    scale = 1.0,
    wheelPx = 96,
  ): void {
    const size = Math.round(wheelPx * scale);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((angleDeg * Math.PI) / 180);

    if (this.steeringImg && this.steeringImg.complete && this.steeringImg.naturalWidth > 0) {
      ctx.drawImage(this.steeringImg, -size / 2, -size / 2, size, size);
    } else {
      // Fallback clean vector steering wheel
      ctx.beginPath();
      ctx.arc(0, 0, size / 2, 0, Math.PI * 2);
      ctx.lineWidth = Math.max(2, Math.round(7 * scale));
      ctx.strokeStyle = '#d0d7de';
      ctx.stroke();

      // Center cap
      ctx.beginPath();
      ctx.arc(0, 0, size / 4.5, 0, Math.PI * 2);
      ctx.fillStyle = '#262c36';
      ctx.fill();
      ctx.strokeStyle = '#d0d7de';
      ctx.lineWidth = Math.max(1, Math.round(2 * scale));
      ctx.stroke();

      // Spokes
      ctx.beginPath();
      ctx.moveTo(-size / 2 + 3, 0);
      ctx.lineTo(-size / 4.5, 0);
      ctx.moveTo(size / 2 - 3, 0);
      ctx.lineTo(size / 4.5, 0);
      ctx.moveTo(0, size / 4.5);
      ctx.lineTo(0, size / 2 - 3);
      ctx.lineWidth = Math.max(2, Math.round(4 * scale));
      ctx.strokeStyle = '#8b949e';
      ctx.stroke();
    }
    ctx.restore();
  }

  static computeTelemetryLayout(options: RenderOptions, outW = 1920, outH = 1080) {
    const scale = outW / 1920.0;
    const roadster = options.telemetryStyle === 'roadster';
    const hasBottomHud =
      roadster ||
      options.map ||
      options.timestamp ||
      options.speed ||
      options.fsd ||
      options.turn_signal ||
      options.steering ||
      options.pedal;
    const cockpit = isCockpit(options.telemetryStyle);
    const reserved = options.mod?.spec.manifest.reservedBottom ?? (cockpit ? 228 : 180);
    const bottomH = options.mod || hasBottomHud ? Math.round(reserved * scale) : 0;
    const frontH = outH - bottomH;
    const formula = options.telemetryStyle === 'formula';
    const mapW = options.map ? Math.round((formula ? 357 : roadster ? 330 : 410) * scale) : 0;
    const offsetX = mapW + (roadster ? Math.round(ROADSTER_UNIT_WIDTH * scale) : 0);
    const availW = outW - offsetX;

    // Only reserve the QR area while the overlay is enabled.
    const qrPx = Math.round(140 * scale);
    const qrPadR = Math.round(16 * scale);
    const qrZoneW = options.qr ? qrPx + qrPadR + Math.round(18 * scale) : 0;
    const decorRight = outW - qrZoneW;
    const decorW = roadster ? Math.round(ROADSTER_PORTRAIT_WIDTH * scale) : 0;
    const colsAvailW = Math.max(Math.round(200 * scale), availW - qrZoneW - decorW);
    const telemetryScale = roadster ? 0.85 * scale : scale;

    const modern = options.telemetryStyle === 'strip' || options.telemetryStyle === 'cards';
    const signature = options.telemetryStyle === 'signature';
    const defaults: string[] =
      formula || cockpit || options.mod
        ? []
        : signature
          ? Object.keys(SIGNATURE_WEIGHTS)
          : modern
            ? ['speed', ...DEFAULT_TELEMETRY_ORDER.filter((key) => key !== 'speed')]
            : DEFAULT_TELEMETRY_ORDER;
    const rawOrder = (signature ? options.signatureOrder : options.telemetryOrder) ?? defaults;
    const order = [...new Set(rawOrder.filter((k) => defaults.includes(k)))];
    for (const k of defaults) {
      if (!order.includes(k)) order.push(k);
    }

    const activeCols = order
      .filter((k) =>
        signature && k === 'speed'
          ? options.speed || options.turn_signal
          : options[k as keyof RenderOptions],
      )
      .map((k) => {
        if (signature) return [k, SIGNATURE_WEIGHTS[k]] as [string, number];
        const wideMode =
          roadster || options.telemetryStyle === 'studio' || options.newDriveModeLabels;
        const width = wideMode && k === 'fsd' ? 232 : COL_WIDTH_BASE[k];
        return [k, Math.round(width * telemetryScale)] as [string, number];
      });

    const numActive = activeCols.length;
    const totalColW = activeCols.reduce((acc, [, w]) => acc + w, 0);

    const colBoxMap: Record<string, [number, number]> = {};
    const fsdDividers: number[] = [];

    if ((roadster || signature) && numActive > 0) {
      const availableWidth = signature ? colsAvailW : colsAvailW - Math.round(14 * scale);
      let baseWidth = 0;
      let boundary = 0;
      for (const [key, width] of activeCols) {
        baseWidth += width;
        const nextBoundary = Math.round((baseWidth / totalColW) * availableWidth);
        colBoxMap[key] = [boundary, nextBoundary - boundary];
        boundary = nextBoundary;
      }
    } else if (!modern && numActive > 0) {
      const fsdIndices = activeCols.map(([k], i) => (k === 'fsd' ? i : -1)).filter((i) => i >= 0);
      let numDivs = 0;
      if (fsdIndices.length > 0 && numActive >= 2) {
        const fi = fsdIndices[0];
        if (fi > 0) numDivs++;
        if (fi < numActive - 1) numDivs++;
      }
      const divUnit = Math.round(12 * scale);
      const divExtra = numDivs * divUnit;

      if (options.map && numActive === 6) {
        const sidePadL = Math.round(32 * scale);
        const sidePadR = Math.round(20 * scale);
        const innerGap = Math.max(
          Math.round(14 * scale),
          (colsAvailW - sidePadL - sidePadR - totalColW - divExtra) / 5.0,
        );
        let currX = sidePadL;

        for (let i = 0; i < activeCols.length; i++) {
          const [k, wCol] = activeCols[i];
          if (k === 'fsd' && i > 0) {
            fsdDividers.push(Math.round(currX - innerGap / 2.0 + divUnit / 2.0));
            currX += divUnit;
          }
          colBoxMap[k] = [Math.round(currX), wCol];
          currX += wCol + innerGap;
          if (k === 'fsd' && i < numActive - 1) {
            fsdDividers.push(Math.round(currX - innerGap / 2.0 + divUnit / 2.0));
            currX += divUnit;
          }
        }
      } else {
        const freeW = Math.max(Math.round(20 * scale), colsAvailW - totalColW - divExtra);
        const gap = freeW / (numActive + 1);
        let currX = gap;

        for (let i = 0; i < activeCols.length; i++) {
          const [k, wCol] = activeCols[i];
          if (k === 'fsd' && i > 0) {
            fsdDividers.push(Math.round(currX - gap / 2.0 + divUnit / 2.0));
            currX += divUnit;
          }
          colBoxMap[k] = [Math.round(currX), wCol];
          currX += wCol + gap;
          if (k === 'fsd' && i < numActive - 1) {
            fsdDividers.push(Math.round(currX - gap / 2.0 + divUnit / 2.0));
            currX += divUnit;
          }
        }
      }
    }

    const boxes = modern
      ? computeModernTelemetryBoxes(
          activeCols.map(([key]) => key),
          offsetX,
          frontH,
          colsAvailW,
          bottomH,
          scale,
          options.telemetryStyle === 'strip',
        )
      : Object.entries(colBoxMap).map(([key, [x, width]]) => ({
          key,
          x: offsetX + x,
          y: frontH,
          width,
          height: bottomH,
        }));
    return {
      order,
      boxes,
      colBoxMap,
      fsdDividers,
      offsetX,
      availW,
      frontH,
      decorRight,
      mapW,
      bottomH,
      qrPx,
      qrPadR,
    };
  }

  static render(
    canvas: HTMLCanvasElement,
    frames: Partial<Record<CameraKey, CanvasImageSource | null>>,
    telemetry: TelemetryData,
    baseDateStr: string, // YYYY-MM-DD
    currentTimeSec: number,
    frameIdx: number,
    fps: number,
    options: RenderOptions,
    decoder?: RealTeslaSEIDecoder | null,
    clip?: ClipItem,
  ): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const outW = canvas.width;
    const outH = canvas.height;
    const scale = outW / 1920.0;

    const { brightness, contrast } = options;
    const adjusted = brightness !== 0 || contrast !== 1;
    const canvasFilter = typeof ctx.filter === 'string';
    if (canvasFilter) {
      ctx.filter = adjusted
        ? `brightness(${100 + brightness}%) contrast(${contrast * 100}%)`
        : 'none';
    }

    const {
      boxes,
      colBoxMap,
      fsdDividers,
      offsetX,
      frontH,
      decorRight,
      mapW,
      bottomH,
      qrPx,
      qrPadR,
    } = this.computeTelemetryLayout(options, outW, outH);
    const rearCrop = options.rear_crop ? REAR_BOTTOM_CROP : 0;
    const hasBottomHud = bottomH > 0 && !options.mod;

    // Clear background
    ctx.fillStyle = '#080b10';
    ctx.fillRect(0, 0, outW, outH);

    // 1. Layout Rendering
    if (options.layout === 'quad') {
      const halfW = Math.floor(outW / 2);
      const halfH = Math.floor(frontH / 2);

      this.drawSubSlotCover(ctx, 0, 0, halfW, halfH, frames.front, 'FRONT', scale);
      this.drawSubSlotCover(
        ctx,
        0,
        halfH,
        halfW,
        frontH - halfH,
        frames.back,
        'REAR',
        scale,
        rearCrop,
        options.rear_correction,
        // Keep the rear label clear of the open left Pegasus rail.
        hasBottomHud && options.telemetryStyle === 'pegasus' ? Math.round(36 * scale) : 0,
      );
      this.drawSubSlotCover(
        ctx,
        halfW,
        0,
        outW - halfW,
        halfH,
        frames.left_repeater,
        'LEFT REPEATER',
        scale,
      );
      this.drawSubSlotCover(
        ctx,
        halfW,
        halfH,
        outW - halfW,
        frontH - halfH,
        frames.right_repeater,
        'RIGHT REPEATER',
        scale,
      );

      // Grid dividers
      ctx.strokeStyle = '#373c46';
      ctx.lineWidth = Math.max(2, Math.round(2.5 * scale));
      ctx.beginPath();
      ctx.moveTo(halfW, 0);
      ctx.lineTo(halfW, frontH);
      ctx.moveTo(0, halfH);
      ctx.lineTo(outW, halfH);
      ctx.stroke();
    } else if (options.layout === 'single') {
      const key = options.single_cam || 'front';
      const labelMap: Record<string, string> = {
        front: 'FRONT MAIN',
        back: 'REAR',
        left_repeater: 'LEFT REPEATER',
        right_repeater: 'RIGHT REPEATER',
        left_pillar: 'LEFT PILLAR',
        right_pillar: 'RIGHT PILLAR',
      };
      this.drawSubSlotCover(
        ctx,
        0,
        0,
        outW,
        frontH,
        frames[key],
        labelMap[key] || key.toUpperCase(),
        scale,
        key === 'back' ? rearCrop : 0,
        key === 'back' && options.rear_correction,
        hasBottomHud && options.telemetryStyle === 'federation'
          ? Math.ceil(outW * FEDERATION_PILLAR_FRACTION)
          : 0,
      );
    } else {
      // front-focus
      const subW = Math.round(480 * scale);
      const frontW = outW - subW;

      this.drawSubSlotCover(ctx, 0, 0, frontW, frontH, frames.front, 'FRONT MAIN', scale);

      const subH = Math.floor(frontH / 3);
      this.drawSubSlotCover(
        ctx,
        frontW,
        0,
        subW,
        subH,
        frames.back,
        'REAR',
        scale,
        rearCrop,
        options.rear_correction,
      );
      this.drawSubSlotCover(
        ctx,
        frontW,
        subH,
        subW,
        subH,
        frames.left_repeater,
        'LEFT REPEATER',
        scale,
      );
      this.drawSubSlotCover(
        ctx,
        frontW,
        subH * 2,
        subW,
        frontH - subH * 2,
        frames.right_repeater,
        'RIGHT REPEATER',
        scale,
      );
    }

    if (
      options.steering_path &&
      frames.front &&
      (options.layout !== 'single' || options.single_cam === 'front')
    ) {
      const quad = options.layout === 'quad';
      const width =
        options.layout === 'front-focus'
          ? outW - Math.round(480 * scale)
          : quad
            ? Math.floor(outW / 2)
            : outW;
      drawSteeringPath(
        ctx,
        width,
        quad ? Math.floor(frontH / 2) : frontH,
        telemetry,
        options.telemetryStyle,
        smoothSteering(decoder, currentTimeSec, fps, telemetry.steering_deg),
      );
    }

    // B-Pillar PIP
    if (options.pillar_pip) {
      const is2x2 = options.layout === 'quad';
      const pw = Math.round((is2x2 ? 236 : 320) * scale);
      const ph = Math.round((is2x2 ? 132 : 180) * scale);

      if (frames.left_pillar) {
        this.drawSubSlotCover(
          ctx,
          Math.round(8 * scale),
          frontH - ph - Math.round(8 * scale),
          pw,
          ph,
          frames.left_pillar,
          'LEFT PILLAR',
          scale,
        );
      }
      if (frames.right_pillar) {
        const is2x2 = options.layout === 'quad';
        const isSingle = options.layout === 'single';
        let px = outW - pw - Math.round(8 * scale);
        if (!is2x2 && !isSingle) {
          // 1:3 layout: position at the bottom-right of the main front camera slot
          const frontW = outW - Math.round(480 * scale);
          px = frontW - pw - Math.round(8 * scale);
        }
        this.drawSubSlotCover(
          ctx,
          px,
          frontH - ph - Math.round(8 * scale),
          pw,
          ph,
          frames.right_pillar,
          'RIGHT PILLAR',
          scale,
        );
      }
    }

    if (adjusted && !canvasFilter) {
      adjustPixels(ctx, outW, frontH, brightness, contrast);
    }

    // Speed Badge on Top-Right if non-1.0x
    const pSpeed = options.playbackSpeed || 1.0;
    const eSpeed = options.exportSpeed || 1.0;
    let speedBadgeText: string | null = null;
    if (Math.abs(pSpeed - 1.0) > 0.01 && Math.abs(eSpeed - 1.0) > 0.01) {
      speedBadgeText = `VIEW ${pSpeed.toFixed(1)}x | SAVE ${eSpeed.toFixed(1)}x`;
    } else if (Math.abs(pSpeed - 1.0) > 0.01) {
      speedBadgeText = `VIEW ${pSpeed.toFixed(1)}x`;
    } else if (Math.abs(eSpeed - 1.0) > 0.01) {
      speedBadgeText = `SAVE ${eSpeed.toFixed(1)}x SPEED`;
    }

    if (speedBadgeText) {
      ctx.save();
      const sFont = Math.max(10, Math.round(13 * scale));
      ctx.font = `bold ${sFont}px sans-serif`;
      const sMetrics = ctx.measureText(speedBadgeText);
      const sbw = sMetrics.width + 16 * scale;
      const sbh = sFont + 8 * scale;
      const sbx =
        (options.layout === 'front-focus' ? outW - Math.round(480 * scale) : outW) -
        sbw -
        10 * scale;
      const sby = 10 * scale;

      ctx.fillStyle = 'rgba(12, 16, 24, 0.85)';
      ctx.strokeStyle = '#00e6ff';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(sbx, sby, sbw, sbh, 4 * scale);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#00e6ff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(speedBadgeText, sbx + sbw / 2, sby + sbh / 2);
      ctx.restore();
    }

    // Reset filter for HUD
    if (canvasFilter) ctx.filter = 'none';
    const cardPalette =
      options.telemetryStyle === 'cards'
        ? (options.cardPalette ?? DEFAULT_CARD_PALETTE)
        : undefined;

    if (options.mod)
      drawMod(
        ctx,
        options.mod,
        telemetry,
        baseDateStr,
        currentTimeSec,
        options,
        decoder,
        fps,
        clip,
      );
    // 2. Bottom HUD Bar
    if (hasBottomHud && isCockpit(options.telemetryStyle)) {
      drawCockpit(
        ctx,
        options.telemetryStyle,
        telemetry,
        baseDateStr,
        currentTimeSec,
        options,
        Math.floor(currentTimeSec * 3.5) % 2 === 0,
        options.telemetryStyle === 'pegasus'
          ? pegasusMotion(decoder, currentTimeSec, fps, telemetry.ap_mode, clip)
          : undefined,
      );
      return;
    }
    if (hasBottomHud && options.telemetryStyle === 'formula' && formulaReady()) {
      drawFormulaTelemetry(
        ctx,
        telemetry,
        baseDateStr,
        currentTimeSec,
        options,
        scale,
        Math.floor((frameIdx / fps) * 3.5) % 2 === 0,
        options.speed
          ? boosterMotion(decoder, currentTimeSec, fps, telemetry.speed_kmh, clip).openingSec
          : 0,
      );
      return;
    }
    if (hasBottomHud) {
      const hudY = frontH;
      const hudW = outW;

      // Dark Navy Gradient Background (matching PC version: rgb(17,21,28) -> rgb(10,12,16))
      const grad = ctx.createLinearGradient(0, hudY, 0, outH);
      grad.addColorStop(0, '#11151c');
      grad.addColorStop(1, '#0a0c10');
      const style = options.telemetryStyle;
      const modern = style === 'cards' || style === 'strip';
      if (style === 'roadster') {
        drawRoadsterCockpit(ctx, mapW, decorRight, hudW, hudY, bottomH, scale);
      } else {
        ctx.fillStyle =
          style === 'studio'
            ? '#000'
            : cardPalette
              ? cardPalette.background
              : style === 'strip'
                ? '#112326'
                : grad;
        ctx.fillRect(0, hudY, hudW, bottomH);
      }

      if (!style || style === 'classic') {
        // Top separator line
        ctx.strokeStyle = '#3a3228';
        ctx.lineWidth = Math.max(1, Math.round(1.5 * scale));
        ctx.beginPath();
        ctx.moveTo(0, hudY);
        ctx.lineTo(outW, hudY);
        ctx.stroke();
      }

      const mapInsetX = style === 'roadster' ? Math.round(17 * scale) : 0;
      const mapInsetY = style === 'roadster' ? Math.round(21 * scale) : 0;

      // OpenStreetMap Minimap
      if (options.map && mapW > 0) {
        OpenStreetMapTileLoader.drawMinimap(
          ctx,
          mapInsetX,
          hudY + mapInsetY,
          mapW - 2 * mapInsetX,
          bottomH - 2 * mapInsetY,
          telemetry.lat,
          telemetry.lon,
          telemetry.heading,
        );

        // Right separator line of map
        ctx.strokeStyle = '#3a3228';
        ctx.beginPath();
        ctx.moveTo(mapW, hudY);
        ctx.lineTo(mapW, outH);
        ctx.stroke();
      }

      if (mapW > 0 && style && style !== 'classic') {
        ctx.save();
        ctx.font = `600 ${12 * scale}px sans-serif`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        const attribution = '© OpenStreetMap contributors';
        const labelW = ctx.measureText(attribution).width + 12 * scale;
        ctx.fillStyle = '#11151c';
        ctx.fillRect(mapInsetX, outH - mapInsetY - 19 * scale, labelW, 19 * scale);
        ctx.fillStyle = '#fff';
        ctx.fillText(attribution, mapInsetX + 6 * scale, outH - mapInsetY - 3 * scale);
        ctx.restore();
      }

      if (style === 'signature') {
        drawSignatureTelemetry(
          ctx,
          boxes,
          telemetry,
          baseDateStr,
          currentTimeSec,
          options,
          scale,
          Math.floor((frameIdx / fps) * 3.5) % 2 === 0,
          (x, y, angle, size) => this.drawRotatedSteering(ctx, x, y, angle, scale, size / scale),
        );
      } else if (modern) {
        drawModernTelemetry(
          ctx,
          boxes,
          telemetry,
          baseDateStr,
          currentTimeSec,
          options,
          scale,
          (x, y, angle, size) => this.drawRotatedSteering(ctx, x, y, angle, scale, size / scale),
          (x, y, signalScale) =>
            this.drawTurnSignals(
              ctx,
              x,
              y,
              telemetry.left_blinker,
              telemetry.right_blinker,
              frameIdx,
              fps,
              signalScale,
            ),
        );
      } else if (style === 'roadster') {
        drawRoadsterTelemetry(
          ctx,
          colBoxMap,
          offsetX,
          hudY,
          scale,
          telemetry,
          baseDateStr,
          currentTimeSec,
          Math.floor((frameIdx / fps) * 3.5) % 2 === 0,
          options.newDriveModeLabels,
        );
      } else if (style === 'studio') {
        drawStudioTelemetry(
          ctx,
          colBoxMap,
          offsetX,
          hudY,
          bottomH,
          scale,
          telemetry,
          baseDateStr,
          currentTimeSec,
          frameIdx,
          fps,
          options,
        );
      } else {
        // Vertical alignment grid constants
        const hdrY = hudY + Math.round(16 * scale);
        const iconCenterY = hudY + Math.round(103 * scale);

        // Draw Header Dots and Titles
        const headerMeta: Record<string, [string, string]> = {
          speed: ['SPEED', '#ffc800'],
          pedal: ['PEDALS', '#82eb50'],
          steering: ['STEERING', '#ffd700'],
          turn_signal: ['BLINKER', '#78f03c'],
          timestamp: ['TIME', '#00e6ff'],
        };

        const dotR = Math.max(3, Math.round(4.2 * scale));

        for (const [k, [cx1]] of Object.entries(colBoxMap)) {
          if (k === 'fsd') continue;
          const [titleTxt, dotColor] = headerMeta[k] || [k.toUpperCase(), '#ffd700'];
          const dotCx = offsetX + cx1 + dotR;
          const dotCy = hdrY + Math.round(6 * scale);

          ctx.save();
          ctx.fillStyle = dotColor;
          ctx.beginPath();
          ctx.arc(dotCx, dotCy, dotR, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = '#ded4ca';
          ctx.font = `bold ${Math.round(16 * scale)}px sans-serif`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(titleTxt, dotCx + Math.round(9 * scale), dotCy);
          ctx.restore();
        }

        // FSD Dividers
        ctx.strokeStyle = '#483c32';
        ctx.lineWidth = Math.max(1, Math.round(1.5 * scale));
        const divY1 = hudY + Math.round(16 * scale);
        const divY2 = outH - Math.round(24 * scale);
        for (const divX of fsdDividers) {
          ctx.beginPath();
          ctx.moveTo(offsetX + divX, divY1);
          ctx.lineTo(offsetX + divX, divY2);
          ctx.stroke();
        }

        // Highlight Dragging Column in Preview
        if (options.draggingCol && colBoxMap[options.draggingCol]) {
          const [dcx1, dcw] = colBoxMap[options.draggingCol];
          const padHl = Math.round(8 * scale);
          ctx.save();
          ctx.strokeStyle = '#ffd700';
          ctx.lineWidth = Math.max(1, Math.round(2 * scale));
          ctx.beginPath();
          ctx.roundRect(
            offsetX + Math.max(2, dcx1 - padHl),
            hudY + Math.round(8 * scale),
            dcw + padHl * 2,
            bottomH - Math.round(18 * scale),
            Math.round(8 * scale),
          );
          ctx.stroke();
          ctx.restore();
        }

        // 1. TIME Column (날짜 옐로우/골드 + 수평 분리선 + 큰 시각 화이트)
        if ('timestamp' in colBoxMap) {
          const [cx1] = colBoxMap.timestamp;
          const tPosX = offsetX + cx1;

          // Calculate accurate date/time using baseDateStr + currentTimeSec
          let dateStr = baseDateStr;
          let timeStr = '00:00:00';
          try {
            const parts = baseDateStr.split(' ');
            const datePart = parts[0] || '2026-10-07';
            const timePart = parts[1] || '00:00:00';
            const [yy, mo, dd] = datePart.split('-').map(Number);
            const [hh, mi, ss] = timePart.split(':').map(Number);
            const d = new Date(yy, (mo || 1) - 1, dd || 1, hh || 0, mi || 0, ss || 0);
            d.setSeconds(d.getSeconds() + currentTimeSec);

            dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
          } catch {
            dateStr = baseDateStr;
          }

          ctx.save();
          // Date text
          ctx.fillStyle = '#f5ca73';
          ctx.font = `bold ${Math.round(21 * scale)}px sans-serif`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          ctx.fillText(dateStr, tPosX, hudY + Math.round(52 * scale));

          // Horizontal separator line
          ctx.strokeStyle = '#423830';
          ctx.lineWidth = Math.max(1, Math.round(1.2 * scale));
          ctx.beginPath();
          ctx.moveTo(tPosX, hudY + Math.round(84 * scale));
          ctx.lineTo(tPosX + Math.round(155 * scale), hudY + Math.round(84 * scale));
          ctx.stroke();

          // Time text (Large, white, bold)
          ctx.fillStyle = '#ffffff';
          ctx.font = `bold ${Math.round(33 * scale)}px monospace`;
          ctx.fillText(timeStr, tPosX, hudY + Math.round(94 * scale));

          // OpenStreetMap credit (time 밑 빈공간에 배경 박스 없이 옅은 회색으로 은은하게 텍스트만 배치)
          if (options.map) {
            ctx.fillStyle = 'rgba(165, 172, 182, 0.55)';
            ctx.font = `${Math.round(11 * scale)}px sans-serif`;
            ctx.fillText('Map: OpenStreetMap', tPosX, hudY + Math.round(145 * scale));
          }
          ctx.restore();
        }

        // 2. STEERING Column (중앙 정렬 휠 회전 이미지)
        if ('steering' in colBoxMap) {
          const [cx1] = colBoxMap.steering;
          const xWheel = offsetX + cx1 + Math.round(52 * scale);
          this.drawRotatedSteering(ctx, xWheel, iconCenterY, telemetry.steering_deg, scale, 96);
        }

        // 3. BLINKER Column (좌우 깜빡이 화살표)
        if ('turn_signal' in colBoxMap) {
          const [cx1] = colBoxMap.turn_signal;
          const xBlinker = offsetX + cx1 + Math.round(52 * scale);
          this.drawTurnSignals(
            ctx,
            xBlinker,
            iconCenterY,
            telemetry.left_blinker,
            telemetry.right_blinker,
            frameIdx,
            fps,
            scale * 0.96,
          );
        }

        // 4. SPEED Column (상단 프로그레스 바 + 노란색 숫자와 km/h)
        if ('speed' in colBoxMap) {
          const [cx1] = colBoxMap.speed;
          const spdVal = Math.round(telemetry.speed_kmh);
          const barX1 = offsetX + cx1;
          const barW = Math.round(152 * scale);
          const barH = Math.max(4, Math.round(7 * scale));
          const barY1 = hudY + Math.round(62 * scale);
          const barR = Math.max(2, Math.round(3.5 * scale));

          ctx.save();
          // Progress track
          ctx.fillStyle = '#342922';
          ctx.beginPath();
          ctx.roundRect(barX1, barY1, barW, barH, barR);
          ctx.fill();

          // Progress fill (yellow)
          const spdPct = Math.max(0, Math.min(1.0, spdVal / 150.0));
          if (spdPct > 0.01) {
            ctx.fillStyle = '#0ae4ff'; // yellow-gold in BGR is #ffe40a
            ctx.fillStyle = '#ffe00a';
            ctx.beginPath();
            ctx.roundRect(barX1, barY1, Math.max(barR * 2, barW * spdPct), barH, barR);
            ctx.fill();
          }

          // Speed Number & Unit
          const spdStr = `${spdVal}`;
          ctx.fillStyle = '#ffe00a';
          ctx.font = `bold ${Math.round(48 * scale)}px sans-serif`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'alphabetic';
          const numMetrics = ctx.measureText(spdStr);
          const sW = numMetrics.width;

          ctx.font = `600 ${Math.round(17 * scale)}px sans-serif`;
          const uMetrics = ctx.measureText('km/h');
          const uW = uMetrics.width;

          const gapSu = Math.round(7 * scale);
          const totalW = sW + gapSu + uW;
          const startX = barX1 + Math.max(0, Math.round((barW - totalW) / 2));
          const baselineY = hudY + Math.round(128 * scale);

          // Draw Number
          ctx.fillStyle = '#ffe00a';
          ctx.font = `bold ${Math.round(48 * scale)}px sans-serif`;
          ctx.fillText(spdStr, startX, baselineY);

          // Draw Unit
          ctx.fillStyle = '#d7cdc3';
          ctx.font = `600 ${Math.round(17 * scale)}px sans-serif`;
          ctx.fillText('km/h', startX + sW + gapSu, baselineY);
          ctx.restore();
        }

        // 5. PEDALS Column (가속 세로 게이지 + ACC % / BRK ON/OFF)
        if ('pedal' in colBoxMap) {
          const [cx1] = colBoxMap.pedal;
          const accPct = Math.min(100, Math.max(0, Math.round(telemetry.accel_pct)));
          const brkOn = telemetry.brake_applied || telemetry.brake_pct > 0;

          const barW = Math.round(22 * scale);
          const by1 = hudY + Math.round(58 * scale);
          const by2 = hudY + Math.round(138 * scale);
          const barH = by2 - by1;
          const bx1 = offsetX + cx1;
          const bx2 = bx1 + barW;
          const br = Math.max(4, Math.round(barW / 2));

          ctx.save();
          // Track
          ctx.fillStyle = '#16120e';
          ctx.strokeStyle = '#5f5246';
          ctx.lineWidth = Math.max(1, Math.round(1.3 * scale));
          ctx.beginPath();
          ctx.roundRect(bx1, by1, barW, barH, br);
          ctx.fill();
          ctx.stroke();

          // Ticks
          for (const tFrac of [0.25, 0.5, 0.75]) {
            const ty = Math.round(by1 + barH * tFrac);
            ctx.strokeStyle = '#64584c';
            ctx.beginPath();
            ctx.moveTo(bx2 + Math.round(2 * scale), ty);
            ctx.lineTo(bx2 + Math.round(6 * scale), ty);
            ctx.stroke();
          }

          // Accel fill (Green)
          if (accPct > 0) {
            const fh = Math.max(br * 2, Math.round((barH - 2) * (accPct / 100.0)));
            const fy1 = Math.max(by1 + 1, by2 - fh);
            ctx.fillStyle = '#6eeb00';
            ctx.beginPath();
            ctx.roundRect(bx1 + 1, fy1, barW - 2, by2 - fy1 - 1, Math.max(2, br - 1));
            ctx.fill();
          }

          // Labels
          const accTx = bx2 + Math.round(10 * scale);
          const brkX = offsetX + cx1 + Math.round(96 * scale);

          ctx.fillStyle = '#d7cdc3';
          ctx.font = `bold ${Math.round(14 * scale)}px sans-serif`;
          ctx.fillText('ACC', accTx, by1 + Math.round(16 * scale));
          ctx.fillText('BRK', brkX, by1 + Math.round(16 * scale));

          // Accel % Text
          const accStr = `${accPct}%`;
          ctx.fillStyle = accPct > 0 ? '#96ff50' : '#a59b91';
          ctx.font = `bold ${Math.round(19 * scale)}px sans-serif`;
          ctx.fillText(accStr, accTx, by2 - Math.round(4 * scale));

          // Brake Lamp Badge
          const lampW = Math.round(64 * scale);
          const lampH = Math.round(27 * scale);
          const lampY1 = by2 - lampH;
          const lampR = Math.max(4, Math.round(6 * scale));

          ctx.fillStyle = brkOn ? '#381cc3' : '#1e1814';
          ctx.strokeStyle = brkOn ? '#955aff' : '#4b4037';
          ctx.lineWidth = Math.max(1, Math.round(1.3 * scale));
          ctx.beginPath();
          ctx.roundRect(brkX, lampY1, lampW, lampH, lampR);
          ctx.fill();
          ctx.stroke();

          // Brake Dot & State Text
          const ldR = Math.max(2, Math.round(4 * scale));
          const ldCx = brkX + Math.round(14 * scale);
          const ldCy = lampY1 + lampH / 2;

          ctx.fillStyle = brkOn ? '#8c8cff' : '#5a5048';
          ctx.beginPath();
          ctx.arc(ldCx, ldCy, ldR, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = brkOn ? '#ffffff' : '#9b9188';
          ctx.font = `bold ${Math.round(14 * scale)}px sans-serif`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(brkOn ? 'ON' : 'OFF', ldCx + Math.round(8 * scale), ldCy);
          ctx.restore();
        }

        // 6. FSD Mode Column (우측 끝 4단계 수직 목록)
        if ('fsd' in colBoxMap) {
          const [cx1] = colBoxMap.fsd;
          const fsdX = offsetX + cx1;
          const apRaw = telemetry.ap_mode || 'MANUAL';
          const activeKey = apRaw === 'FSD ACTIVE' ? 'FSD' : apRaw;

          const modesList = [
            {
              label: 'MANUAL',
              key: 'MANUAL',
              activeTxt: '#fcf8f8',
              activeDot: CLASSIC_COLORS.MANUAL,
              activeBg: '#30363e',
              activeBd: '#919ba5',
            },
            {
              label: 'TACC',
              key: 'TACC',
              activeTxt: '#5acdef',
              activeDot: CLASSIC_COLORS.TACC,
              activeBg: '#14304a',
              activeBd: '#2dafef',
            },
            {
              label: 'AUTOPILOT',
              key: 'AUTOPILOT',
              activeTxt: '#64ffa5',
              activeDot: CLASSIC_COLORS.AUTOPILOT,
              activeBg: '#164222',
              activeBd: '#32eb73',
            },
            {
              label: 'FSD',
              key: 'FSD',
              activeTxt: '#50eeff',
              activeDot: CLASSIC_COLORS.FSD,
              activeBg: '#0e384e',
              activeBd: '#00d2ff',
            },
          ];

          const startY = hdrY;
          const boxH = Math.round(27 * scale);
          const stepY = Math.round(31.5 * scale);
          const boxW = colBoxMap.fsd[1] - Math.round(11 * scale);
          const boxR = Math.max(3, Math.round(6 * scale));

          ctx.save();
          for (let i = 0; i < modesList.length; i++) {
            const item = modesList[i];
            const isAct = activeKey === item.key;
            const by1 = startY + Math.round(i * stepY);

            if (isAct) {
              ctx.fillStyle = item.activeBg;
              ctx.strokeStyle = item.activeBd;
              ctx.lineWidth = Math.max(1, Math.round(1.5 * scale));
              ctx.beginPath();
              ctx.roundRect(fsdX, by1, boxW, boxH, boxR);
              ctx.fill();
              ctx.stroke();
            }

            const dR = Math.max(2, Math.round((isAct ? 4.2 : 3.2) * scale));
            const dCx = fsdX + Math.round(12 * scale);
            const dCy = by1 + boxH / 2;

            ctx.fillStyle = isAct ? item.activeDot : '#5a5048';
            ctx.beginPath();
            ctx.arc(dCx, dCy, dR, 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = isAct ? item.activeTxt : '#8c847a';
            ctx.font = `bold ${Math.round(18 * scale)}px sans-serif`;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            const textX = dCx + Math.round(10 * scale);
            const label = driveModeLabel(item.key, item.label, options.newDriveModeLabels);
            if (options.newDriveModeLabels)
              ctx.fillText(label, textX, dCy, fsdX + boxW - textX - Math.round(6 * scale));
            else ctx.fillText(label, textX, dCy);
          }
          ctx.restore();
        }
      }

      // 7. Optional brand QR code (Bottom-Right of HUD).
      if (options.qr) {
        const qrX1 = outW - qrPadR - qrPx;
        const qrY1 = hudY + Math.round(10 * scale);
        drawQRCode(ctx, qrX1, qrY1, qrPx, cardPalette);

        // Watermark text below QR code
        ctx.save();
        ctx.fillStyle = cardPalette?.text ?? '#8a7c72';
        ctx.font = `600 ${Math.max(9, Math.round(11 * scale))}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText('CT Dashcam Studio', qrX1 + qrPx / 2, outH - Math.round(10 * scale));
        ctx.restore();
      }
    }

    // Unmovable Brand QR Code when Bottom HUD is turned off
    if (!hasBottomHud && options.qr) {
      const qx1 = outW - qrPadR - qrPx;
      const qy1 = outH - Math.round(28 * scale) - qrPx;

      ctx.save();
      ctx.fillStyle = cardPalette?.background ?? 'rgba(8, 11, 16, 0.75)';
      ctx.beginPath();
      ctx.roundRect(
        qx1 - Math.round(6 * scale),
        qy1 - Math.round(6 * scale),
        qrPx + Math.round(12 * scale),
        qrPx + Math.round(26 * scale),
        Math.round(8 * scale),
      );
      ctx.fill();

      drawQRCode(ctx, qx1, qy1, qrPx, cardPalette);

      ctx.fillStyle = cardPalette?.text ?? '#ded4ca';
      ctx.font = `600 ${Math.max(9, Math.round(11 * scale))}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText('CT Dashcam Studio', qx1 + qrPx / 2, qy1 + qrPx + Math.round(15 * scale));
      ctx.restore();
    }
  }
}
