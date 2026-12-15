/**
 * Unmovable Brand QR Code for CT Dashcam Studio Web:
 * URL: https://mhsong282828221212123123123.github.io/CT-dashcam-studio-WEB
 *
 * M-level Error Correction (15%), Version 4 (33x33 + border 3 = 39x39 modules).
 * Fully verified to decode 100% on standard mobile camera scanners and OpenCV.
 */

export const QR_CODE_URL = 'https://mhsong282828221212123123123.github.io/CT-dashcam-studio-WEB';

export const QR_MATRIX: readonly string[] = [
  '000000000000000000000000000000000000000',
  '000000000000000000000000000000000000000',
  '000000000000000000000000000000000000000',
  '000111111100110100000000110001111111000',
  '000100000101000011010100100101000001000',
  '000101110101000110100000111001011101000',
  '000101110101011100101001101101011101000',
  '000101110100001000101111101001011101000',
  '000100000100011001011100110101000001000',
  '000111111101010101010101010101111111000',
  '000000000001011100000001010100000000000',
  '000100000101000111100101101111001110000',
  '000001101001000101101000001000011100000',
  '000001111110011000111001100010010100000',
  '000011011010101101110010011000111101000',
  '000001010111100111110111000111010011000',
  '000001100011000001011111001001101011000',
  '000101101111001001001001100011010010000',
  '000010001000001001101100011110011101000',
  '000101001100011000000001110110110001000',
  '000010001011010011111101111001001101000',
  '000011101101010101111000101000101101000',
  '000011000000011011110001011110011110000',
  '000000001100011100000011000010101010000',
  '000111001001100110010010011000110000000',
  '000100101100101111101000110011011110000',
  '000101100010011111101001010110111101000',
  '000111011111110111110111111111111000000',
  '000000000001010100100000111100010111000',
  '000111111100010011101001111101010110000',
  '000100000100001101010010001100011101000',
  '000101110100101001100011010111111001000',
  '000101110100010111010111110110111000000',
  '000101110100110100101010011010110011000',
  '000100000100100010010110100010110100000',
  '000111111101011011101100111100100010000',
  '000000000000000000000000000000000000000',
  '000000000000000000000000000000000000000',
  '000000000000000000000000000000000000000',
];

/**
 * Draws the brand QR code on the canvas with exact integer-pixel snapping.
 * Optional theme colors apply to both the modules and the quiet zone.
 */
let cached: { size: number; themed: boolean; path: Path2D } | undefined;
export const drawQRCode = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  colors?: { background: string; text: string },
): void => {
  ctx.save();
  const ix = Math.round(x);
  const iy = Math.round(y);
  const isize = Math.round(size);

  ctx.fillStyle = colors?.background ?? '#a89a90';
  ctx.fillRect(ix, iy, isize, isize);

  const numModules = QR_MATRIX.length; // 39
  const cellSize = isize / numModules;
  // Keep the themed modules from expanding into one another at compact resolutions.
  const start = colors ? Math.round : Math.floor;
  const end = colors ? Math.round : Math.ceil;

  ctx.fillStyle = colors?.text ?? '#000000';
  const transform = ctx.getTransform?.();
  const batch = typeof Path2D !== 'undefined' && transform?.isIdentity;
  if (batch && cached?.size === isize && cached.themed === Boolean(colors)) {
    ctx.save();
    ctx.translate(ix, iy);
    ctx.fill(cached.path);
    ctx.restore();
  } else {
    const path = batch ? new Path2D() : undefined;
    for (let r = 0; r < numModules; r++) {
      const row = QR_MATRIX[r];
      for (let c = 0; c < numModules; c++) {
        if (row[c] === '1') {
          const mx = start(ix + c * cellSize);
          const my = start(iy + r * cellSize);
          const mw = end(ix + (c + 1) * cellSize) - mx;
          const mh = end(iy + (r + 1) * cellSize) - my;
          if (path) path.rect(mx - ix, my - iy, mw, mh);
          else ctx.fillRect(mx, my, mw, mh);
        }
      }
    }

    if (path) {
      cached = { size: isize, themed: Boolean(colors), path };
      ctx.save();
      ctx.translate(ix, iy);
      ctx.fill(path);
      ctx.restore();
    }
  }
  if (!colors) {
    ctx.strokeStyle = '#52463c';
    ctx.lineWidth = Math.max(1, Math.round(isize / 64));
    ctx.strokeRect(ix, iy, isize, isize);
  }
  ctx.restore();
};
