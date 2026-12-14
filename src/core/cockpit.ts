import { clamp } from 'es-toolkit';

import { i18n } from '@/i18n';

import { OpenStreetMapTileLoader } from './map-loader';
import { armorPose, type PegasusMotion } from './overlay-transition';
import { drawPegasusParticles } from './pegasus-particles';
import { drawQRCode } from './qr-code';
import { DEFAULT_TELEMETRY, type TelemetryData } from './sei-decoder';
import {
  type CockpitStyle,
  drawSteeringWheel,
  driveModeLabel,
  TELEMETRY_FONT,
  timestampParts,
} from './telemetry-style';

import type { RenderOptions } from './renderer';

// Coordinates are in the native 1672 x 941 cockpit texture space.
type Context = CanvasRenderingContext2D;
type Frame = {
  shell: HTMLImageElement | HTMLCanvasElement;
  yoke?: HTMLImageElement;
  pillar?: HTMLCanvasElement;
  vents?: { clock: HTMLCanvasElement; pedals: HTMLCanvasElement };
  emitters?: Record<'red' | 'green', HTMLCanvasElement>;
};
const frames = new Map<CockpitStyle, Frame>();
const loading = new Map<CockpitStyle, Promise<void>>();

// Extract the illuminated recesses once. The enamel, engraved markings and
// exposed metal stay neutral in every mode, including during the pulse.
const pegasusFrame = (source: HTMLImageElement): Frame => {
  const w = source.naturalWidth,
    h = source.naturalHeight;
  const layer = () => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    return canvas.getContext('2d')!;
  };
  const shell = layer();
  shell.drawImage(source, 0, 0);
  const pixels = shell.getImageData(0, 0, w, h);
  const data = pixels.data;
  const red = layer(),
    green = layer();
  // Trace both halves of the crystal channels. The source also has red
  // reflections and printed stripes on the armor, which must stay white.
  const channels = new Path2D(
    [
      'M14 406 L28 413 68 561 49 553 Z',
      'M74 615 L87 617 108 673 96 669 Z',
      'M0 715 L32 683 76 693 0 761 Z',
      'M14 826 L19 825 40 865 35 863 Z',
      'M74 941 L81 904 87 903 81 941 Z',
      'M423 768 L439 756 456 755 468 749 525 761 530 769 Z',
      'M548 709 L584 709 592 723 604 724 642 817 601 801 558 719 Z',
      'M653 746 L684 804 712 838 708 839 681 808 651 748 Z',
      'M331 889 L357 888 402 847 501 847 529 865 547 906 607 932 611 941 534 941 498 877 481 868 419 868 370 915 349 915 Z',
    ].join(' '),
  );
  red.fill(channels);
  red.save();
  red.translate(w, 0);
  red.scale(-1, 1);
  red.fill(channels);
  red.restore();
  const ruby = red.getImageData(0, 0, w, h),
    emerald = green.createImageData(w, h);
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2];
    const coverage = ruby.data[i + 3] / 255;
    const gray = 0.28 * r + 0.58 * g + 0.14 * b;
    // White ceramic in light, graphite in shadow. Unlit channels are dark.
    const ceramic = gray + Math.min(28, gray * 0.16);
    const neutral = ceramic + coverage * (18 + gray * 0.21 - ceramic);
    if (coverage > 0) {
      ruby.data[i] = r;
      ruby.data[i + 1] = g;
      ruby.data[i + 2] = b;
      emerald.data[i] = g;
      emerald.data[i + 1] = r;
      emerald.data[i + 2] = g + 0.56 * (r - g);
      ruby.data[i + 3] = emerald.data[i + 3] = coverage * data[i + 3];
    }
    data[i] = data[i + 1] = data[i + 2] = neutral;
  }
  shell.putImageData(pixels, 0, 0);
  red.putImageData(ruby, 0, 0);
  green.putImageData(emerald, 0, 0);
  return { shell: shell.canvas, emitters: { red: red.canvas, green: green.canvas } };
};

const loadTexture = async (name: string) => {
  const image = new Image();
  image.src = import.meta.env.BASE_URL + 'models/cockpit-' + name + '.webp';
  await image.decode();
  return image;
};

const pillarWidth = 84;
const pillarHeight = 606;
export const FEDERATION_PILLAR_FRACTION = pillarWidth / 1672;

// Reuse the shell's painted panels and fasteners on both vertical monitor edges.
// Sample the angled pieces once, leaving the dashboard texture untouched.
const federationPillar = (shell: HTMLImageElement) => {
  const canvas = document.createElement('canvas');
  canvas.width = pillarWidth;
  canvas.height = pillarHeight;
  const c = canvas.getContext('2d')!;
  const strip = (
    from: number,
    to: number,
    top: number,
    bottom: number,
    skew: number,
    offset: number,
  ) => {
    c.save();
    c.translate(offset, top);
    c.transform(1, 0, skew, (bottom - top) / (to - from), 0, 0);
    c.drawImage(shell, 0, from, 148, to - from, 0, 0, 148, to - from);
    c.restore();
  };

  // Recessed metal surround, then the ceramic panels.
  strip(0, 130, 0, pillarHeight, 0.32, -45);
  strip(510, 600, 90, 0, -0.25, -21.75);
  strip(423, 510, 305, 90, -0.25, 0);
  strip(423, 510, 305, 495, -0.25, 0);
  strip(510, 621, 495, pillarHeight, -0.25, -21.75);

  // Red inset from the center of the original column.
  c.beginPath();
  c.rect(42, 288, 15, 34);
  c.clip();
  strip(315, 349, 288, 322, -0.25, 27);
  return canvas;
};

export const prepareCockpit = (style: CockpitStyle) => {
  const pending = loading.get(style);
  if (pending) return pending;
  const ready = Promise.all([
    loadTexture(style),
    style === 'pegasus' ? loadTexture('pegasus-yoke') : undefined,
  ])
    .then(([shell, yoke]) => {
      if (yoke) frames.set(style, { ...pegasusFrame(shell), yoke });
      else if (style === 'axis') frames.set(style, { shell, vents: axisVents(shell) });
      else frames.set(style, { shell, pillar: federationPillar(shell) });
    })
    .catch((error: unknown) => {
      loading.delete(style);
      throw error;
    });
  loading.set(style, ready);
  return ready;
};

const polygon = (c: Context, points: number[]) => {
  c.beginPath();
  c.moveTo(points[0], points[1]);
  for (let i = 2; i < points.length; i += 2) c.lineTo(points[i], points[i + 1]);
  c.closePath();
};

const plate = (c: Context, points: number[], color: string | CanvasGradient) => {
  polygon(c, points);
  c.fillStyle = color;
  c.fill();
};

const screen = (
  c: Context,
  x: number,
  y: number,
  w: number,
  h: number,
  r = 5,
  bg: string | CanvasGradient = '#080e14',
) => {
  c.fillStyle = bg;
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fill();
};

// The toggles are part of the Axis texture. Render the inset grilles once at
// native resolution and reuse them for every preview and export frame.
const axisVents = (shell: HTMLImageElement) => {
  const grille = (w: number, h: number, columns: number) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const c = canvas.getContext('2d')!;
    const rim = c.createLinearGradient(0, 0, 0, h);
    rim.addColorStop(0, '#484638');
    rim.addColorStop(0.08, '#292922');
    rim.addColorStop(0.92, '#1d1d19');
    rim.addColorStop(1, '#39382d');
    screen(c, 0, 0, w, h, 4, '#0c0b09');
    screen(c, 1, 1, w - 2, h - 2, 4, rim);
    const slot = (w - 28 - (columns - 1) * 5) / columns;
    for (let row = 0; row < 4; row++) {
      const top = h / 2 - 24 + row * 12;
      const slat = c.createLinearGradient(0, top, 0, top + 12);
      slat.addColorStop(0, '#10100d');
      slat.addColorStop(0.44, '#050503');
      slat.addColorStop(0.52, '#615b48');
      slat.addColorStop(0.65, '#39382e');
      slat.addColorStop(1, '#191914');
      for (let i = 0; i < columns; i++) {
        screen(c, 14 + i * (slot + 5), top, slot, 12, 2, slat);
      }
    }
    const shade = c.createLinearGradient(0, 0, w, 0);
    shade.addColorStop(0, '#0b08075c');
    shade.addColorStop(0.36, '#0b080700');
    shade.addColorStop(1, '#0b080774');
    screen(c, 1, 1, w - 2, h - 2, 4, shade);
    // The clock's original fasteners sit outside its inset.
    if (columns > 1) {
      for (const x of [4, w - 12]) {
        for (const v of [4, h - 12]) c.drawImage(shell, 1337, 871, 8, 8, x, v, 8, 8);
      }
    }
    return canvas;
  };
  return { clock: grille(130, 70, 1), pedals: grille(216, 65, 2) };
};

const text = (
  c: Context,
  value: string,
  x: number,
  y: number,
  size: number,
  width: number,
  color: string,
  slant = false,
) => {
  c.save();
  c.textBaseline = 'middle';
  c.textAlign = 'center';
  c.font = (slant ? 'italic 800 ' : '700 ') + size + 'px ' + TELEMETRY_FONT;
  c.shadowColor = color + '66';
  c.shadowBlur = 3;
  c.fillStyle = color;
  c.fillText(value, x, y, width);
  c.restore();
};

const radial = (c: Context, x: number, y: number, r: number, colors: string[]) => {
  const g = c.createRadialGradient(x, y, 0, x, y, r);
  colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
  c.fillStyle = g;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
};

// The source art includes a stationary lens, two pink hotspots and a painted
// steering pointer. Rebuild the visor and its two lips as one moving light source.
const drawAxisEye = (c: Context, angle: number, steering: boolean) => {
  const turn = steering ? Math.tanh(angle / 47) : 0;
  const eye = 836 + 163 * turn;
  const rise = turn * turn;
  // Keep the metal edge and the opening separate so the reflected light catches
  // the upper bevel and the narrower lower lip at different grazing angles.
  plate(
    c,
    [748, 721, 768, 716, 904, 716, 925, 721, 1000, 728, 1027, 736, 648, 736, 691, 728],
    '#261f19',
  );
  plate(
    c,
    [649, 735, 734, 725, 800, 720, 876, 720, 951, 725, 1026, 735, 1005, 740, 674, 740],
    '#47392a',
  );
  plate(c, [616, 801, 1054, 801, 1045, 809, 961, 817, 711, 817, 623, 809], '#29211b');
  plate(c, [622, 803, 1049, 803, 1045, 806, 933, 809, 740, 809, 625, 806], '#6a5746');
  // Recessed steering scale, with its pointer constrained to the arc.
  c.beginPath();
  c.moveTo(673, 817);
  c.lineTo(1000, 817);
  c.quadraticCurveTo(836, 919, 673, 817);
  c.fillStyle = '#110e0e';
  c.fill();
  c.beginPath();
  c.moveTo(673, 817);
  c.quadraticCurveTo(836, 921, 1000, 817);
  c.lineWidth = 4;
  c.strokeStyle = '#594d41';
  c.stroke();
  for (let i = -22; i <= 22; i++) {
    const u = i / 22;
    c.save();
    c.translate(836 + u * 132, 856 - 25 * u * u);
    c.rotate(-0.45 * u);
    const length = i % 5 === 0 ? 12 : 7;
    c.fillStyle = Math.abs(u - turn) < 0.09 && steering ? '#ffcf73' : '#88735e';
    c.fillRect(-0.9, -length, 1.8, length);
    c.restore();
  }
  if (steering) {
    c.save();
    c.translate(836 + 132 * turn, 856 - 25 * rise);
    c.rotate(-0.45 * turn);
    plate(c, [-3, 2, 0, -17 + 3 * rise, 3, 2], '#fff2ae');
    c.restore();
  }
  plate(
    c,
    [608, 776, 637, 737, 750, 731, 922, 731, 1036, 737, 1067, 776, 1046, 803, 626, 803],
    '#0c0911',
  );
  screen(c, 643, 769, 389, 3, 1, '#46122d');
  const sheen = (y: number, width: number, height: number, slope: number, colors: string[]) => {
    c.save();
    c.translate(eye, y);
    c.rotate(slope * turn);
    c.scale(width, height);
    radial(c, 0, 0, 1, colors);
    c.restore();
  };
  c.save();
  c.globalCompositeOperation = 'screen';
  const spill = ['#ff188a99', '#ff007536', '#ff007500'];
  const glint = ['#ffc2fa', '#ff37afdd', '#ff177d66', '#ff007700'];
  const upper = 726 + 6 * rise,
    lower = 806 - 1.2 * rise;
  sheen(upper, 91, 20, 0.07, spill);
  sheen(upper, 50, 6.5, 0.07, glint);
  sheen(lower, 105, 17, -0.015, spill);
  sheen(lower, 61, 4.8, -0.015, glint);
  sheen(824 - 5 * rise, 75, 17, -0.08, ['#ff348746', '#ff148100']);
  sheen(771, 92, 38, 0, ['#ff008790', '#ff008425', '#ff008400']);
  c.restore();
  radial(c, eye, 771, 49, ['#ffdcfa', '#ff1caa', '#ff008444', '#ff007700']);
  radial(c, eye, 771, 27, ['#fff3ff', '#ff98d8', '#ff25aa', '#aa0753']);
};

type ArmorPose = ReturnType<typeof armorPose>;

const drawAcrylicBadge = (c: Context, lift: number, light: string, green: boolean) => {
  c.save();
  c.beginPath();
  c.rect(710, 620, 252, 54);
  c.clip();
  c.translate(0, 37 * (1 - lift));

  const glass = c.createLinearGradient(0, 638, 0, 673);
  glass.addColorStop(0, '#ecffff80');
  glass.addColorStop(0.12, light + '33');
  glass.addColorStop(0.48, '#06152160');
  glass.addColorStop(0.9, '#05111b84');
  glass.addColorStop(1, light + '70');
  plate(c, [727, 673, 761, 638, 911, 638, 945, 673], glass);
  c.strokeStyle = light;
  c.lineWidth = 2;
  c.stroke();
  c.clip();

  // Reflections on the top bevel and front face of the acrylic.
  plate(c, [727, 673, 761, 638, 911, 638, 945, 673, 910, 640, 762, 640], '#f2ffffdc');
  plate(c, [761, 640, 910, 640, 918, 649, 746, 656], '#edffff24');
  plate(c, [792, 640, 813, 640, 789, 672, 768, 672], '#ffffff32');
  plate(c, [818, 640, 822, 640, 798, 672, 794, 672], '#ffffff42');
  plate(c, [732, 670, 940, 670, 943, 672, 729, 672], light + 'a8');

  c.shadowColor = '#00101cff';
  c.shadowBlur = 3;
  c.shadowOffsetY = 1;
  for (const side of [-1, 1]) {
    c.save();
    c.translate(836, 655);
    c.scale(side, 1);
    for (let i = 0; i < 3; i++) {
      const x = 53 + i * 8;
      plate(c, [x, -7, x + 4, -7, x + 14, 7, x + 10, 7], light);
    }
    c.restore();
  }
  c.textBaseline = 'middle';
  c.textAlign = 'center';
  c.font = 'italic 800 25px ' + TELEMETRY_FONT;
  c.fillStyle = green ? '#baffdf' : '#ffc2c8';
  const label = i18n.t('hud_destroy_mode');
  c.strokeStyle = '#03101ca6';
  c.lineWidth = 2;
  c.strokeText(label, 836, 655, 96);
  c.fillText(label, 836, 655, 96);
  c.restore();
};

// Lower the outer shoulders while keeping the instruments below y=708 fixed.
const shoulderDrop = 36;
const socketY = 644 + shoulderDrop;

// Cap the exposed sockets where the two narrower rails meet the dash.
const edgeSill = (c: Context) => {
  const steel = c.createLinearGradient(0, 631, 0, 670);
  ['#d9d9d9', '#757576', '#24242a', '#0d0d11'].forEach((color, i) =>
    steel.addColorStop(i / 3, color),
  );
  for (const s of [1, -1]) {
    c.save();
    if (s < 0) {
      c.translate(1672, 0);
      c.scale(-1, 1);
    }
    c.translate(0, socketY);
    c.scale(1, 0.72);
    c.translate(0, -644);
    plate(c, [0, 629, 44, 634, 68, 642, 110, 644, 126, 650, 102, 663, 0, 645], '#191a1f');
    plate(c, [0, 632, 44, 637, 69, 644, 109, 645, 124, 651, 100, 662, 0, 646], steel);
    plate(
      c,
      [0, 632, 43, 636, 70, 644, 109, 645, 124, 651, 105, 650, 67, 648, 40, 640, 0, 636],
      '#e6e6e7',
    );
    plate(c, [0, 640, 42, 645, 65, 651, 105, 653, 96, 661, 0, 643], '#282930');
    for (let i = 0; i < 4; i++) {
      const x = 47 + i * 10;
      plate(
        c,
        [x, 648 + i * 1.4, x + 6, 649 + i * 1.4, x + 10, 657 + i * 1.9, x + 4, 656 + i * 1.9],
        '#111116',
      );
    }
    c.restore();
  }
};

const armor = (c: Context, frame: Frame, pose: ArmorPose, motion: PegasusMotion) => {
  const { shell, emitters } = frame;
  const glow = motion.light && emitters?.[motion.light];
  const region = (x: number, y: number, w: number, h: number, phase: number, active: boolean) => {
    c.drawImage(shell, x, y, w, h, x, y, w, h);
    if (!glow || !active) return;
    const t = motion.elapsed;
    c.save();
    c.globalAlpha = 0.87 + 0.095 * Math.sin(3.6 * t - phase) + 0.035 * Math.sin(6.1 * t + phase);
    c.drawImage(glow, x, y, w, h, x, y, w, h);
    c.restore();
  };
  // Rotate the two rigid rails about their sockets, behind the stationary dash.
  c.save();
  c.beginPath();
  c.rect(0, 0, 1672, socketY);
  c.clip();
  for (const side of [-1, 1]) {
    const pivot = 836 + side * 726;
    c.save();
    // Anchor the rails at the outer edges without scaling the dashboard.
    const edge = side < 0 ? 0 : 1672;
    c.translate(edge, socketY);
    // Extend the rails to the lowered sockets, retaining their tip height and width.
    c.transform(0.58, 0, side * 0.043, 1 + shoulderDrop / 400, side * 20, 0);
    c.translate(pivot - edge, 0);
    c.rotate(side * 0.88 * (1 - pose.rail));
    c.translate(-pivot, -644);
    region(side < 0 ? 0 : 1532, 0, 140, 644, 0, pose.rail > 0);
    c.restore();
  }
  c.restore();
  for (const x of [0, 1332]) {
    c.save();
    c.translate(0, socketY);
    c.scale(1, (708 - socketY) / 64);
    c.translate(0, -644);
    region(x, 644, 340, 64, 0.8, pose.rail > 0);
    c.restore();
    region(x, 708, 340, 233, 0.8, pose.rail > 0);
  }
  region(340, 644, 992, 198, 1.65, pose.center > 0);
  region(340, 842, 992, 99, 1.65, pose.lower > 0);
  // Interlocking shutters slide away from the luminous core on both sides.
  for (const side of [-1, 1]) {
    c.save();
    if (side === 1) {
      c.translate(1672, 0);
      c.scale(-1, 1);
    }
    const metal = c.createLinearGradient(0, 690, 0, 842);
    ['#ffffff', '#cccccc', '#eeeeee', '#939393'].forEach((v, i) => metal.addColorStop(i / 3, v));
    c.save();
    polygon(c, [517, 701, 627, 703, 686, 840, 572, 830]);
    c.clip();
    c.translate(-pose.center, 0);
    plate(c, [503, 701, 608, 706, 664, 844, 540, 819], '#292929');
    plate(c, [507, 700, 604, 706, 658, 838, 543, 818], metal);
    plate(c, [521, 709, 602, 709, 627, 776, 595, 720], '#ffffff');
    plate(c, [526, 712, 552, 719, 594, 810, 641, 830, 586, 818], '#696969');
    plate(c, [531, 711, 550, 717, 596, 808, 640, 827, 599, 802, 560, 718], '#f8f8f885');
    plate(c, [557, 724, 577, 727, 616, 809, 596, 798], '#5d5d5d');
    for (let j = 0; j < 5; j++) {
      const x = 563 + j * 6,
        y = 733 + j * 13;
      plate(c, [x, y, x + 14, y + 2, x + 17, y + 8, x + 3, y + 6], '#242424');
    }
    plate(c, [588, 735, 598, 735, 631, 817, 624, 811], '#f7f7f7');
    c.restore();
    c.save();
    polygon(c, [330, 884, 400, 842, 523, 842, 610, 941, 350, 941]);
    c.clip();
    c.translate(0, pose.lower);
    const enamel = c.createLinearGradient(460, 845, 478, 943);
    ['#ffffff', '#eaeaea', '#d8d8d8', '#ababab'].forEach((v, i) => enamel.addColorStop(i / 3, v));
    plate(c, [327, 904, 397, 845, 517, 845, 552, 909, 598, 930, 603, 954, 315, 954], '#343434');
    plate(c, [332, 905, 400, 848, 514, 848, 550, 912, 595, 933, 600, 954, 316, 954], enamel);
    plate(c, [351, 893, 400, 848, 514, 848, 519, 856, 406, 856], '#f2f2f2');
    plate(c, [348, 898, 406, 856, 420, 859, 377, 903, 358, 934], '#828282');
    plate(c, [514, 848, 550, 912, 595, 933, 590, 946, 537, 920, 505, 856], '#757575');
    plate(
      c,
      [446, 858, 449, 858, 464, 886, 508, 896, 534, 944, 530, 944, 506, 898, 462, 888],
      '#515151',
    );
    plate(c, [371, 916, 432, 916, 453, 945, 449, 945, 430, 919, 371, 919], '#4e4e4e');
    for (let j = 0; j < 4; j++) {
      const x = 405 + j * 8;
      plate(c, [x, 887, x + 7, 878, x + 12, 878, x + 5, 887], '#858585');
    }
    c.restore();
    c.restore();
  }
};

// The 124 x 67 yoke sweeps a 71px radius between the speed bar and the bottom edge.
const drawPegasusYoke = (c: Context, yoke: HTMLImageElement, angle: number, light: string) => {
  c.save();
  c.translate(836, 868);
  // Fixed bearing and alignment marks sit behind the moving grips.
  radial(c, 0, 0, 70, ['#101319', '#252b35', '#303742', '#07090d']);
  const arc = (radius: number, start: number, end: number, width: number, color: string) => {
    c.beginPath();
    c.arc(0, 0, radius, start, end);
    c.strokeStyle = color;
    c.lineWidth = width;
    c.stroke();
  };
  arc(67, 0, 2 * Math.PI, 2, '#474c53');
  arc(63, -2.08, -1.062, 3, light);
  arc(63, 1.062, 2.08, 2, '#69707b');
  for (let i = -3; i <= 3; i++) {
    c.save();
    c.rotate(i * 0.15);
    c.fillStyle = i === 0 ? light : '#828893';
    c.fillRect(-1, -58, 2, i === 0 ? 7 : 3);
    c.restore();
  }
  radial(c, 0, 0, 32, ['#020305', '#232731', '#080a0e']);
  c.rotate((angle * Math.PI) / 180);
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = 'high';
  c.shadowColor = '#000d';
  c.shadowBlur = 4;
  c.shadowOffsetY = 2;
  c.drawImage(yoke, -62, -33.5, 124, 67);
  c.restore();
};

const drawMap = (c: Context, style: CockpitStyle, telemetry: TelemetryData, visible: boolean) => {
  const [x, y, w, h] =
    style === 'federation'
      ? [131, 763, 196, 131]
      : style === 'axis'
        ? [147, 752, 216, 160]
        : [51, 727, 354, 166];
  c.save();
  if (style === 'pegasus')
    polygon(c, [52, 783, 107, y, 334, Math.max(y, 744), 405, 837, 353, 893, 99, 887]);
  else {
    c.beginPath();
    c.roundRect(x, y, w, h, style === 'axis' ? 23 : 15);
  }
  c.clip();
  c.fillStyle = '#081117';
  c.fillRect(x, y, w, h);
  if (visible) {
    const k = style === 'pegasus' ? 0.77 : 0.63;
    c.save();
    c.translate(x, y);
    c.scale(k, k);
    if (style !== 'pegasus' && typeof c.filter === 'string')
      c.filter = 'grayscale(1) invert(1) brightness(1.75)';
    OpenStreetMapTileLoader.drawMinimap(
      c,
      0,
      0,
      w / k,
      h / k,
      telemetry.lat,
      telemetry.lon,
      telemetry.heading,
    );
    c.restore();
    if (style !== 'pegasus') {
      c.save();
      c.globalCompositeOperation = 'multiply';
      c.fillStyle = style === 'axis' ? '#66ff7d' : '#75ffd1';
      c.fillRect(x, y, w, h);
      c.restore();
    }
    if (telemetry.lat !== 0 || telemetry.lon !== 0) {
      const cy = y + h - (style === 'pegasus' ? 17 : 10);
      screen(c, x + w / 2 - 78, cy - 8, 156, 16, 2, '#040c16df');
      text(c, '© OpenStreetMap contributors', x + w / 2, cy, 10, 150, '#e6f5ff');
    }
  }
  c.restore();
};

const indicators = (
  c: Context,
  x: number,
  y: number,
  dist: number,
  sz: number,
  t: TelemetryData,
  blink: boolean,
) => {
  for (const d of [-1, 1]) {
    c.save();
    c.translate(x + d * dist, y);
    c.scale(sz * d, sz);
    const lit = blink && (d < 0 ? t.left_blinker : t.right_blinker);
    if (lit) {
      c.shadowBlur = 9;
      c.shadowColor = '#ffb322';
    }
    plate(c, [-17, -6, 0, -6, 0, -13, 18, 0, 0, 13, 0, 6, -17, 6], lit ? '#ffca48' : '#30353c');
    c.strokeStyle = lit ? '#fff1ab' : '#81868b';
    c.lineWidth = 1.2;
    c.stroke();
    c.restore();
  }
};

const bars = (
  c: Context,
  x: number,
  y: number,
  w: number,
  h: number,
  level: number,
  color: string,
) => {
  const n = 10;
  for (let i = 0; i < n; i++)
    screen(c, x + (i * w) / n, y, w / n - 1.4, h, 1, level > i * 10 ? color : '#33383c');
};

const dial = (c: Context, x: number, y: number, r: number) => {
  radial(c, x, y, r, ['#28211b', '#181717', '#100e0b']);
  for (let i = -12; i <= 12; i++) {
    c.save();
    c.translate(x, y);
    c.rotate(i * 0.17);
    screen(c, -0.9, -r + 2, 1.8, i % 3 === 0 ? 7 : 3, 0, '#f0cc94');
    c.restore();
  }
};

// Keep the sides below the video boundary when the camera feeds share the frame.
const clipCockpit = (c: Context, style: Exclude<CockpitStyle, 'pegasus'>) => {
  const side = style === 'federation' ? 422 : 572;
  const bevel = side + 62;
  polygon(c, [
    0,
    743,
    side,
    743,
    bevel,
    693,
    695,
    693,
    723,
    660,
    949,
    660,
    977,
    693,
    1672 - bevel,
    693,
    1672 - side,
    743,
    1672,
    743,
    1672,
    941,
    0,
    941,
  ]);
  c.clip();
  return side;
};

const compactShell = (c: Context, shell: CanvasImageSource, style: CockpitStyle) => {
  // Compress only the decorative crest, preserving dial and lens geometry.
  const top = style === 'federation' ? 648 : 673;
  c.drawImage(shell, 0, top, 1672, 717 - top, 0, 687, 1672, 30);
  c.drawImage(shell, 0, 717, 1672, 224, 0, 717, 1672, 224);
  if (style === 'axis') {
    // Fit the crest into the remaining panel above the pedal readout.
    c.drawImage(shell, 1361, 739, 42, 33, 1411, 747, 66, 30);
    c.drawImage(shell, 1416, 716, 56, 57, 1432, 751, 24, 24);
  }
};

export const drawCockpit = (
  c: Context,
  style: CockpitStyle,
  t: TelemetryData,
  baseDate: string,
  seconds: number,
  options: RenderOptions,
  blink: boolean,
  motion?: PegasusMotion,
) => {
  const frame = frames.get(style);
  const k = c.canvas.width / 1672;
  const present = t !== DEFAULT_TELEMETRY;
  const speed = present ? String(Math.round(t.speed_kmh)) : '—';
  const key = t.ap_mode === 'FSD ACTIVE' ? 'FSD' : t.ap_mode;
  const mode = present && key ? driveModeLabel(key, key, options.newDriveModeLabels) : '—';
  const [date, time] = timestampParts(baseDate, seconds);
  const gas = clamp(t.accel_pct, 0, 100);
  const brake = t.brake_applied || t.brake_pct > 0;
  const amber = '#ffcf73',
    cyan = '#62ebff',
    white = '#edf6ff';
  const pose = motion && armorPose(motion.progress);
  c.save();
  c.translate(0, c.canvas.height - 941 * k);
  c.scale(k, k);
  const compact = style !== 'pegasus' && options.layout !== 'single';
  const side = compact ? clipCockpit(c, style) : 0;
  screen(c, 0, 741, 1672, 200, 0, '#09101a');
  if (frame) {
    if (style === 'pegasus' && motion && pose) armor(c, frame, pose, motion);
    else if (compact) compactShell(c, frame.shell, style);
    else if (frame.pillar) {
      c.drawImage(frame.pillar, 0, 0);
      c.save();
      c.translate(1672, 0);
      c.scale(-1, 1);
      c.drawImage(frame.pillar, 0, 0);
      c.restore();
      // Keep the different left and right sockets aligned with the original dashboard.
      for (const side of [-1, 1]) {
        const x = side < 0 ? 0 : 1492;
        c.save();
        c.translate(48 * side, pillarHeight - 1);
        c.transform(1, 0, -2 * side, 39 / 24, 0, 0);
        c.drawImage(frame.shell, x, 620, 180, 24, x, 0, 180, 24);
        c.restore();
      }
      c.drawImage(frame.shell, 0, 644, 1672, 297, 0, 644, 1672, 297);
    } else c.drawImage(frame.shell, 0, 0);
  }
  if (compact) {
    const trim = style === 'federation' ? '#394565' : '#484431';
    for (const x of [0, 1672 - side]) {
      c.fillStyle = '#0a0b0f';
      c.fillRect(x, 743, side, 8);
      c.fillStyle = trim;
      c.fillRect(x, 744, side, 5);
      c.fillStyle = '#ffffff4d';
      c.fillRect(x, 744, side, 1);
    }
  }
  drawMap(c, style, t, options.map);
  if (style === 'federation') {
    screen(c, 347, 782, 133, 41, 4, '#19130d');
    if (options.timestamp) {
      text(c, date, 413, 792, 14, 126, amber);
      text(c, time, 413, 812, 21, 126, amber);
    }
    dial(c, 617, 811, 78);
    if (options.steering) {
      for (let i = -2; i <= 2; i++) {
        const a = i * 0.73;
        text(
          c,
          String(Math.abs(i * 15)),
          617 + Math.sin(a) * 59,
          810 - Math.cos(a) * 57,
          13,
          26,
          '#ffe1b2',
        );
      }
      c.save();
      c.translate(617, 817);
      c.rotate(clamp(t.steering_deg / 30, -1, 1) * 1.46);
      plate(c, [-4, 1, 0, -54, 4, 1], '#ff5b40');
      c.restore();
      drawSteeringWheel(c, 617, 845, t.steering_deg, 0.6, '#dfcba4');
    }
    screen(c, 743, 747, 223, 66, 5, '#211308');
    if (options.speed) {
      text(c, speed, 830, 781, 61, 138, amber);
      text(c, 'km/h', 934, 792, 18, 53, amber);
    }
    screen(c, 774, 828, 160, 42, 4, '#181614');
    if (options.turn_signal) indicators(c, 854, 848, 44, 1, t, blink);
    dial(c, 1088, 811, 76);
    if (options.pedal) {
      text(c, 'ACC', 1088, 767, 16, 74, white);
      bars(c, 1036, 782, 104, 13, gas, '#a7ff63');
      text(c, 'BRK', 1088, 826, 16, 74, white);
      bars(c, 1036, 841, 104, 13, brake ? 100 : 0, '#ff6244');
    }
    screen(c, 1284, 768, 244, 60, 4);
    if (options.fsd) {
      screen(c, 1301, 781, 199, 37, 6, '#153441');
      text(c, mode, 1400, 801, 26, 186, cyan, true);
    }
  } else if (style === 'axis') {
    if (frame?.vents) {
      c.drawImage(frame.vents.clock, 410, 846);
      c.drawImage(frame.vents.pedals, 1267, 867);
    }
    screen(c, 405, 790, 137, 45, 4, '#18130d');
    if (options.timestamp) {
      text(c, date, 474, 801, 14, 130, amber);
      text(c, time, 474, 822, 22, 130, amber);
    }
    drawAxisEye(c, t.steering_deg, options.steering);
    // The original wheel extends past the display. Continue the neighboring metal trim over it.
    if (frame) {
      c.drawImage(frame.shell, 726, 873, 57, 11, 800, 873, 74, 11);
      c.drawImage(frame.shell, 726, 923, 57, 9, 800, 923, 74, 9);
    }
    for (const x of [753, 837, 921]) screen(c, x - 38, 883, 76, 41, 4, '#21170e');
    text(c, i18n.t('hud_axis_model'), 837, 904, 21, 64, amber);
    if (options.turn_signal) indicators(c, 837, 904, 84, 1, t, blink);
    screen(c, 1078, 788, 169, 88, 9, '#1c130c');
    if (options.speed) {
      text(c, speed, 1145, 832, 54, 111, amber);
      text(c, 'km/h', 1220, 855, 15, 46, amber);
    }
    screen(c, 1272, 785, 145, 76, 4, '#181c15');
    if (options.pedal) {
      text(c, 'ACC', 1300, 798, 15, 50, white);
      bars(c, 1285, 808, 112, 10, gas, '#beff94');
      text(c, 'BRK', 1300, 835, 15, 50, white);
      bars(c, 1285, 845, 112, 10, brake ? 100 : 0, '#ff644c');
    }
    screen(c, 1431, 804, 117, 58, 6);
    if (options.fsd) text(c, mode, 1489, 832, 25, 107, cyan);
  } else {
    const green = motion?.light === 'green';
    const light = green ? '#43ff9a' : motion?.light === 'red' ? '#ff4159' : white;
    plate(c, [379, 769, 525, 769, 557, 838, 406, 838], '#101319');
    if (options.timestamp) {
      text(c, date, 459, 787, 17, 143, white, true);
      text(c, time, 466, 816, 25, 142, white, true);
    }
    plate(c, [640, 722, 705, 680, 965, 680, 1031, 722, 966, 839, 707, 839], '#0e1016');
    const lift = options.steering ? 34 : 0;
    if (options.turn_signal) {
      if (options.steering) indicators(c, 836, 734, 135, 0.95, t, blink);
      else indicators(c, 836, 708, 32, 0.88, t, blink);
    }
    if (options.speed) {
      text(
        c,
        speed,
        options.steering ? 810 : 815,
        766 - lift,
        73,
        options.steering ? 140 : 205,
        white,
        true,
      );
      text(c, 'km/h', options.steering ? 910 : 931, 781 - lift, 19, 58, white, true);
      for (let i = 0; i < 28; i++) {
        const q = (i / 27) * 2 - 1;
        c.save();
        c.translate(836 + 130 * q, 823 - lift - 24 * Math.abs(q) ** 5);
        c.rotate(-0.68 * q ** 5);
        screen(c, -3.7, -6, 7.4, 11, 0.6, t.speed_kmh > (i * 200) / 28 ? light : '#353a40');
        c.restore();
      }
    }
    plate(c, [752, 881, 782, 853, 890, 853, 920, 881, 898, 941, 774, 941], '#090c11');
    if (options.steering && frame?.yoke) drawPegasusYoke(c, frame.yoke, t.steering_deg, light);
    plate(c, [1146, 770, 1558, 770, 1599, 793, 1551, 842, 1115, 839], '#0c0f14');
    if (options.pedal) {
      text(c, 'ACC', 1189, 791, 15, 43, white, true);
      bars(c, 1222, 785, 107, 11, gas, cyan);
      text(c, 'BRK', 1189, 817, 15, 43, white, true);
      bars(c, 1222, 811, 107, 11, brake ? 100 : 0, '#ff535a');
    }
    if (options.fsd) {
      const right = options.qr ? 1530 : 1563;
      polygon(c, [
        1379,
        801,
        1399,
        779,
        right - 17,
        779,
        right + 3,
        801,
        right - 17,
        824,
        1399,
        824,
      ]);
      c.fillStyle = '#14171b';
      c.fill();
      c.strokeStyle = light;
      c.lineWidth = 1.7;
      c.stroke();
      text(c, mode, (1379 + right) / 2, 803, 28, right - 1391, light, true);
    }
    if (pose?.badge && motion?.light) drawAcrylicBadge(c, pose.badge, light, green);
  }
  if (options.qr) {
    screen(c, 1546, 811, 118, 128, 7, '#0a1019');
    drawQRCode(c, 1552, 816, 106, { background: '#d5e0e6', text: '#090c15' });
    text(c, 'CT Dashcam Studio', 1605, 931, 10, 112, '#becad3');
  }
  if (style === 'pegasus' && frame && motion) {
    edgeSill(c);
    drawPegasusParticles(c, motion);
  }
  c.restore();
};
