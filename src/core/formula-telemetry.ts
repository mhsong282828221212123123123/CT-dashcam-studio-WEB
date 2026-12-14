import { clamp } from 'es-toolkit';

import { i18n } from '@/i18n';

import {
  BOOST_THRESHOLDS,
  DIAL_SECTORS,
  DIAL_START_SEC,
  redDialSegments,
  speedZone,
} from './formula-boost';
import { OpenStreetMapTileLoader } from './map-loader';
import { drawQRCode } from './qr-code';
import { DEFAULT_TELEMETRY, type TelemetryData } from './sei-decoder';
import { driveModeLabel, timestampParts, TELEMETRY_FONT } from './telemetry-style';

import type { RenderOptions } from './renderer';

type Paint = string | CanvasGradient;
const loadTexture = async (name: string) => {
  const image = new Image();
  image.src = import.meta.env.BASE_URL + 'models/formula-' + name + '.webp';
  await image.decode();
  return image;
};
let textures: [HTMLImageElement, HTMLImageElement] | undefined;
let pending: Promise<void> | undefined;
export const formulaReady = () => Boolean(textures);
export const prepareFormula = () =>
  (pending ??= Promise.all([loadTexture('materials'), loadTexture('inserts')])
    .then((images) => {
      textures = images;
    })
    .catch((error: unknown) => {
      pending = undefined;
      throw error;
    }));
const ease = (fraction: number) => {
  const t = clamp(fraction, 0, 1);
  return t * t * (3 - 2 * t);
};

export const drawFormulaTelemetry = (
  c: CanvasRenderingContext2D,
  telemetry: TelemetryData,
  baseDate: string,
  seconds: number,
  options: RenderOptions,
  scale: number,
  blink: boolean,
  { progress, sweep, openingSec }: { progress: number; sweep: number; openingSec: number },
) => {
  if (!textures) return;
  const [materials, inserts] = textures;
  const present = telemetry !== DEFAULT_TELEMETRY && Number.isFinite(telemetry.speed_kmh);
  const mode = telemetry.ap_mode === 'FSD ACTIVE' ? 'FSD' : telemetry.ap_mode;
  const speed = present ? clamp(Math.round(telemetry.speed_kmh), 0, 999) : 0;
  const center = options.steering || options.speed;
  const pi = Math.PI,
    tau = 2 * pi;
  const ink = '#080f1c',
    ice = '#ecfbff',
    mint = '#70ffd8';
  c.save();
  c.translate(0, c.canvas.height - 1080 * scale);
  c.scale(scale, scale);
  c.lineJoin = 'round';
  const ramp = (g: CanvasGradient, a: string[]) => {
    a.forEach((v, i) => g.addColorStop(i / (a.length - 1), v));
    return g;
  };
  const gy = (a: number, b: number, ...cols: string[]) =>
    ramp(c.createLinearGradient(0, a, 0, b), cols);
  const rad = (x: number, y: number, r: number, ...cols: string[]) =>
    ramp(c.createRadialGradient(x, y, 0, x, y, r), cols);
  const finish = (f?: Paint | null, l?: Paint, w?: number) => {
    if (f) {
      c.fillStyle = f;
      c.fill();
    }
    if (l) {
      c.strokeStyle = l;
      c.lineWidth = w || 1;
      c.stroke();
    }
  };
  const trace = (p: number[]) => {
    c.beginPath();
    c.moveTo(p[0], p[1]);
    for (let j = 2; j < p.length; j += 2) c.lineTo(p[j], p[j + 1]);
  };
  const stroke = (p: number[], l: Paint, w: number) => {
    trace(p);
    finish(null, l, w);
  };
  const poly = (p: number[], f: Paint, l?: Paint, w?: number) => {
    trace(p);
    c.closePath();
    finish(f, l, w);
  };
  const box = (
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
    f: Paint,
    l?: Paint,
    b?: number,
  ) => {
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    finish(f, l, b);
  };
  const disk = (x: number, y: number, r: number, f?: Paint, l?: Paint, w?: number) => {
    c.beginPath();
    c.arc(x, y, r, 0, tau);
    finish(f, l, w);
  };
  const local = (x: number, y: number, angle: number, fn: () => void) => {
    c.save();
    c.translate(x, y);
    c.rotate(angle);
    fn();
    c.restore();
  };
  const glow = (col: string, n: number, fn: () => void) => {
    c.save();
    c.shadowBlur = n;
    c.shadowColor = col;
    fn();
    c.restore();
  };
  const txt = (
    str: string,
    x: number,
    y: number,
    size: number,
    col: string,
    max: number,
    weight = 700,
    italic = 0,
  ) => {
    local(x, y, 0, () => {
      c.transform(1, 0, -italic, 1, 0, 0);
      c.font = `${weight} ${size}px Bahnschrift,Arial,${TELEMETRY_FONT}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillStyle = col;
      c.fillText(str, 0, 0, max);
    });
  };
  const mirror = (fn: (side: number) => void) => {
    for (const d of [-1, 1]) {
      c.save();
      c.scale(d, 1);
      fn(d);
      c.restore();
    }
  };
  const casing = gy(851, 1060, '#778593', '#323941', '#18212b', '#2b3944');
  const metal = gy(904, 1068, '#35404a', '#101720', '#0d1116', '#262d35');
  const glass = gy(910, 1060, '#151d25', '#0c1117', '#0e141a');
  const carbon = (x: number, y: number, w: number, h: number, opacity: number) => {
    c.save();
    c.clip();
    c.globalAlpha = opacity;
    c.drawImage(materials, 40, 1172, w * 1.4, h * 1.4, x, y, w, h);
    c.restore();
  };
  const panel = (x: number, w: number) => {
    for (const [sx, sw, dx, dw] of [
      [2, 95, x, 46],
      [97, 574, x + 46, w - 92],
      [671, 95, x + w - 46, 46],
    ]) {
      c.drawImage(inserts, sx, 27, sw, 299, dx, 902, dw, 165);
    }
    box(x + 13, 917, w - 26, 135, 17, '#101b2640');
    carbon(x + 13, 917, w - 26, 135, 0.105);
  };

  box(0, 900, 1920, 180, 0, metal);
  local(960, 0, 0, () =>
    mirror(() => {
      poly(
        [
          -3,
          options.speed ? 841 : 888,
          158,
          options.speed ? 864 : 888,
          207,
          options.speed ? 879 : 887,
          308,
          879,
          330,
          891,
          585,
          891,
          609,
          901,
          960,
          901,
          960,
          1079,
          -3,
          1079,
        ],
        casing,
      );
      poly(
        [
          -3,
          options.speed ? 863 : 897,
          173,
          options.speed ? 879 : 897,
          207,
          options.speed ? 885 : 897,
          306,
          885,
          328,
          897,
          595,
          897,
          610,
          904,
          960,
          904,
          960,
          1068,
          -3,
          1068,
        ],
        gy(885, 1072, '#303843', '#1a2029', '#090c10', '#1a212b'),
      );
    }),
  );

  const leftEdge = options.map ? 363 : 0,
    rightEdge = options.qr ? 1741 : 1919;
  if (options.map) {
    panel(0, 357);
    c.save();
    box(14, 918, 329, 133, 18, ink);
    c.clip();
    OpenStreetMapTileLoader.drawMinimap(
      c,
      14,
      918,
      329,
      133,
      telemetry.lat,
      telemetry.lon,
      telemetry.heading,
    );
    box(14, 1030, 261, 21, 2, '#040c16e6');
    txt('© OpenStreetMap contributors', 147, 1041, 16, ice, 238, 500);
    c.restore();
  }
  if (options.qr) {
    panel(1747, 172);
    drawQRCode(c, 1777, 920, 112, { background: '#c1cbd3', text: '#06090d' });
    txt('CT Dashcam Studio', 1833, 1041, 11, '#b4bec7', 121, 600);
  }
  if (options.timestamp) {
    const w = (center ? 734 : 835) - leftEdge;
    panel(leftEdge, w);
    const tx = leftEdge + w / 2;
    const [date, time] = timestampParts(baseDate, seconds);
    txt(date.replaceAll('-', '.'), tx, 949, 28, '#adcedb', 247, 600);
    stroke([tx - 131, 971, tx + 131, 971], '#416074', 1.5);
    txt(time, tx, 1010, 53, ice, 290, 600, 0.065);
  }
  const pedalX = center ? 1186 : 1085;
  const modeX = options.pedal ? rightEdge - 270 : pedalX;
  if (options.fsd) {
    panel(modeX, rightEdge - modeX);
    const x = (modeX + rightEdge) / 2;
    const label = present ? driveModeLabel(mode, mode, options.newDriveModeLabels) : '—';
    const tints: Record<string, string> = {
      MANUAL: '#edefef',
      TACC: '#7dc6ff',
      AUTOPILOT: '#77f9a9',
      FSD: '#67ddff',
    };
    txt(i18n.t('hud_drive_mode').toUpperCase(), x, 949, 24, '#adcedb', 214, 600);
    stroke([x - 101, 971, x + 101, 971], '#416074', 1.5);
    txt(
      label,
      x,
      1010,
      Math.min(54, 355 / label.length),
      tints[mode] ?? ice,
      rightEdge - modeX - 48,
      750,
      0.075,
    );
  }
  if (options.pedal) {
    const end = options.fsd ? modeX - 7 : rightEdge;
    panel(pedalX, end - pedalX);
    const stop = telemetry.brake_applied || telemetry.brake_pct > 0;
    const gas = clamp(telemetry.accel_pct, 0, 100);
    for (let k = 0; k < 2; k++) {
      const y = 953 + 63 * k,
        level = k ? (stop ? 1 : 0) : stop ? 0 : gas / 100,
        col = k ? '#ff6256' : mint;
      txt(k ? 'BRK' : 'ACC', pedalX + 49, y, 24, '#bfd4e3', 55);
      const len = end - pedalX - 172;
      box(pedalX + 80, y - 14, len, 28, 4, '#000812', '#53637a', 1);
      for (let i = 0; i < 15; i++)
        box(
          pedalX + 84 + (i * (len - 8)) / 15,
          y - 10,
          (len - 8) / 15 - 2,
          20,
          1,
          i < level * 15 ? col : '#233e48',
        );
      txt(
        !present ? '—' : k ? (stop ? 'ON' : 'OFF') : Math.round(level * 100) + '%',
        end - 50,
        y,
        25,
        level ? col : ice,
        66,
      );
    }
  }
  if (options.speed)
    local(960, 916, 0, () =>
      mirror(() => {
        poly(
          [64, -54, 153, -28, 210, 2, 210, 104, 179, 126, 64, 126],
          gy(-28, 126, '#8a969e', '#46515c', '#202b38', '#10151b'),
          ink,
          3,
        );
        poly([75, -26, 155, -12, 196, 10, 196, 94, 163, 112, 75, 112], metal, ink, 3);
        carbon(75, -26, 121, 138, 0.92);
        if (inserts.naturalWidth) {
          c.save();
          c.clip();
          c.drawImage(inserts, 1, 553, 766, 205, 90, 9, 101, 73);
          c.restore();
        }
      }),
    );
  if (options.turn_signal)
    local(960, 0, 0, () =>
      mirror((sign) => {
        const lit = blink && (sign < 0 ? telemetry.left_blinker : telemetry.right_blinker);
        c.translate(center ? 0 : -165, center ? 0 : 111);
        if (inserts.naturalWidth)
          c.drawImage(inserts, lit ? 391 : 4, 344, 374, 189, 172, 845, 108, 54);
      }),
    );

  if (options.speed && progress > 0) {
    local(960, 916, 0, () => {
      const lock = ease((openingSec - 0.38) / 0.13) * ease((0.65 - openingSec) / 0.14);
      const lift = 0.6 + 0.4 * ease(progress) + 0.075 * lock;
      c.scale(lift, lift);
      c.beginPath();
      c.arc(0, 0, 175, -pi / 2 - 0.982, -pi / 2 + 0.982);
      c.arc(0, 0, 112, -pi / 2 + 0.982, -pi / 2 - 0.982, true);
      c.closePath();
      finish(rad(0, 0, 173, '#05080b', '#080a0e', '#0c1014', '#252930'));
      if (materials.naturalWidth)
        c.drawImage(materials, 7, 646, 1240, 482, -620 / 3, -219, 1240 / 3, 482 / 3);

      if (sweep > 0 && sweep < 1) {
        local(0, -18, 0, () => {
          const travel = ease(sweep / 0.74);
          const head = 1.09 * travel;
          const tail = 1.09 * ease((sweep - 0.36) / 0.64);
          c.globalCompositeOperation = 'lighter';
          c.globalAlpha = ease(sweep / 0.15) * ease((1 - sweep) / 0.36);
          c.lineCap = 'round';
          mirror(() => {
            const arc = (
              radius: number,
              start: number,
              end: number,
              paint: Paint,
              width: number,
            ) => {
              c.beginPath();
              c.arc(0, 0, radius, start - pi / 2, end - pi / 2);
              finish(null, paint, width);
            };
            const radius = 191;
            const x = radius * Math.sin(head),
              y = -radius * Math.cos(head);
            const trail = ramp(
              c.createLinearGradient(radius * Math.sin(tail), -radius * Math.cos(tail), x, y),
              ['#ff7e0000', '#ff940080', '#ffda37', '#ffffec'],
            );
            glow('#ffa200', 12 * scale, () => arc(radius, tail, head, trail, 4));
            arc(radius, tail, head, trail, 1.5);
            arc(radius + 6, tail, head * 0.94 + tail * 0.06, trail, 1);
            local(x, y, head, () => {
              c.globalAlpha *= ease((0.91 - sweep) / 0.25);
              disk(0, 0, 24, rad(0, 0, 24, '#fffbd4', '#ffb50066', '#ff8c0000'));
              c.scale(1, 0.075);
              disk(0, 0, 38, rad(0, 0, 38, '#ffffff', '#fff387a0', '#ff960000'));
            });
          });
        });
      }

      BOOST_THRESHOLDS.forEach((threshold, i) =>
        local(0, 0, (i - 8) * 0.071, () => {
          const red = speedZone(threshold) === 2,
            y = -187;
          const hue = red ? 8 - (9 * (threshold - 140)) / 60 : 53 - (13 * (threshold - 100)) / 40;
          const color = (l: number) => 'hsl(' + ((360 + hue) % 360) + ',100%,' + l + '%)';
          box(-5.36, y - 9.6, 10.72, 19.2, 2.3, '#000103', '#43464a', 0.8);
          box(-4.3, y - 8.5, 8.6, 17, 1.6, red ? '#45161a' : '#46391c');
          if (speed < threshold || progress < 0.45) return;
          c.globalAlpha = ease((progress - 0.45) / 0.4);
          const led = gy(y - 8.4, y + 8.4, color(70), color(54), color(50), color(39));
          glow(color(50), 5 * scale, () => box(-4.3, y - 8.4, 8.6, 16.8, 1.6, led));
          box(-3.7, y - 7.8, 7.4, 2.9, 1, '#ffffff61');
        }),
      );
    });
  }
  if (options.speed) {
    local(960, 916, 0, () => {
      if (materials.naturalWidth)
        c.drawImage(materials, 624, 18, 600, 611, -136.7, -139.1, 275, 277.7);
      else disk(0, 0, 135, glass);
      disk(0, 0, 119, rad(-28, -70, 192, '#10243822', '#07111b65', '#03081096'));
      const remaining = redDialSegments(openingSec);
      if (remaining > 0) {
        c.save();
        c.globalAlpha = ease((openingSec - DIAL_START_SEC) / 0.11);
        const red = rad(0, 0, 116, '#130611', '#350613', '#920312', '#fd1e16', '#b90813');
        disk(0, 0, 116, '#1d0a12');
        const gap = 0.71;
        const sector = (tau - gap) / DIAL_SECTORS;
        c.save();
        c.rotate(gap / 2);
        for (let i = 0; i < remaining; i++) {
          const a = Math.min(1, remaining - i) * sector;
          if (a <= 0.012) break;
          c.fillStyle = red;
          c.beginPath();
          c.arc(0, 0, 115, 0, a - 0.01);
          c.arc(0, 0, 44, a - 0.01, 0, true);
          c.closePath();
          c.fill();
          c.rotate(sector);
        }
        c.restore();
        disk(0, 0, 73, rad(0, 0, 73, '#100d1a', '#100e19', '#240812', '#26050f00'));
        const band = c.createLinearGradient(45, 0, 117, 0);
        band.addColorStop(0, '#ff370000');
        band.addColorStop(0.75, '#ff8400a0');
        band.addColorStop(1, '#ffdf47');
        for (const side of [-1, 1]) {
          c.save();
          c.scale(1, side);
          poly([47, 32, 62, 33, 93, 12, 89, 25, 60, 43], band);
          poly([36, 40, 60, 38, 93, 16, 92, 20, 60, 42, 39, 43], '#ffdd37');
          c.restore();
        }
        c.beginPath();
        c.arc(0, 0, 107, 0, tau);
        c.strokeStyle = '#160519a8';
        c.lineWidth = 18;
        c.stroke();
        c.restore();
      }
      const start = -2.26,
        sweep = 4.52,
        angle = start + (sweep * Math.min(speed, 200)) / 200;
      for (let i = 0; i < 80; i++)
        local(0, 0, start + (sweep * (i + 0.5)) / 80, () => {
          const filled = speed > 0 && i * 2.5 <= speed;
          const col = (
            filled ? ['#84cddc', '#ffda3a', '#ff392f'] : ['#34404b', '#695422', '#6b2424']
          )[speedZone(i * 2.5)];
          box(-1.85, -111, 3.7, 12, 0.65, col);
        });
      for (let j = 0; j <= 40; j++)
        local(0, 0, start + (sweep * j) / 40, () =>
          box(-0.85, -94, 1.7, j % 4 === 0 ? 9 : 4, 0, '#d0e5df'),
        );
      for (const j of [0, 2, 4, 5, 6, 7, 8, 10]) {
        const a = start + (sweep * j) / 10;
        txt(
          String(j * 20),
          Math.sin(a) * 76,
          -Math.cos(a) * 76,
          12,
          j === 5 ? '#ffda3a' : j === 7 ? '#ff6355' : '#becbd5',
          30,
          600,
        );
      }
      if (!present) {
        txt('—', 0, 0, 42, ice, 90);
        return;
      }
      local(0, 0, angle, () =>
        glow('#ff4829', 7, () => poly([-7, -113, 7, -113, 0, -86], '#ff412d', '#fff4d0', 1.4)),
      );
      const digits = String(speed);
      const digital = (d: string, x: number) => {
        const bits = [
          'abcdef',
          'bc',
          'abdeg',
          'abcdg',
          'bcfg',
          'acdfg',
          'acdefg',
          'abc',
          'abcdefg',
          'abcdfg',
        ][Number(d)];
        local(x, 0, 0, () => {
          c.transform(1, 0, -0.065, 1, 0, 0);
          for (const [key, xx, yy, v] of [
            ['a', 0, -29, 0],
            ['b', 17, -14.5, 1],
            ['c', 17, 14.5, 1],
            ['d', 0, 29, 0],
            ['e', -17, 14.5, 1],
            ['f', -17, -14.5, 1],
            ['g', 0, 0, 0],
          ] as const) {
            local(xx, yy, (v * pi) / 2, () => {
              const h = v ? 13.9 : 16.2;
              poly(
                [-h, 0, 4 - h, -4, h - 4, -4, h, 0, h - 4, 4, 4 - h, 4],
                bits.includes(key) ? '#f3faff' : '#151f28',
              );
            });
          }
        });
      };
      local(0, 0, 0, () => {
        if (digits.length === 3) c.scale(0.84, 0.94);
        glow('#b9ecff2a', 5, () =>
          digits
            .split('')
            .forEach((d, i) =>
              digital(d, (i - (digits.length - 1) / 2) * 48 - (digits[0] === '1' ? 9 : 0)),
            ),
        );
      });
      txt('km/h', 0, 54, 21, '#c9d1da', 76, 600, 0.05);
      c.save();
      disk(0, 0, 114);
      c.clip();
      poly([-130, -127, 120, -127, 49, -52, -132, 4], '#b3f0ff0c');
      c.restore();
    });
  }
  if (options.steering) {
    local(
      960,
      916,
      ((Number.isFinite(telemetry.steering_deg) ? telemetry.steering_deg : 0) * pi) / 180,
      () => {
        if (materials.naturalWidth) {
          c.shadowBlur = 4 * scale;
          c.shadowOffsetY = 2 * scale;
          c.shadowColor = '#000000bf';
          c.drawImage(materials, 24, 12, 599, 616, -165.4, -164.8, 326, 327);
        }
      },
    );
  }
  c.restore();
};
