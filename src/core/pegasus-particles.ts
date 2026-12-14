import { clamp } from 'es-toolkit';

import type { PegasusMotion } from './overlay-transition';

type Context = CanvasRenderingContext2D;
const smooth = (value: number) => {
  const u = clamp(value, 0, 1);
  return u * u * (3 - 2 * u);
};

const plate = (c: Context, points: number[], color: string) => {
  c.beginPath();
  c.moveTo(points[0], points[1]);
  for (let i = 2; i < points.length; i += 2) c.lineTo(points[i], points[i + 1]);
  c.closePath();
  c.fillStyle = color;
  c.fill();
};

const glowAt = (
  c: Context,
  x: number,
  y: number,
  w: number,
  h: number,
  hue: string,
  alpha: number,
) => {
  c.save();
  c.translate(x, y);
  c.scale(w, h);
  c.globalAlpha *= alpha;
  const gradient = c.createRadialGradient(0, 0, 0, 0, 0, 1);
  gradient.addColorStop(0, hue);
  gradient.addColorStop(0.25, hue + '80');
  gradient.addColorStop(0.5, hue + '30');
  gradient.addColorStop(0.75, hue + '09');
  gradient.addColorStop(1, hue + '00');
  c.fillStyle = gradient;
  c.beginPath();
  c.arc(0, 0, 1, 0, 2 * Math.PI);
  c.fill();
  c.restore();
};

type Particle = {
  side: number;
  x: number;
  y: number;
  birth: number;
  life: number;
  dx: number;
  dy: number;
  radius: number;
  tilt: number;
  spin: number;
  phase: number;
  brightness: number;
};

// Seed once. Sampling by opening progress keeps scrubbing and export identical.
const makeParticles = () => {
  let state = 731;
  const rnd = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const particles: Particle[] = [];
  const spray = (
    start: number,
    end: number,
    path: (q: number) => [number, number],
    count: number,
    angle: number,
    fan: number,
    reach: number,
    duration: number,
  ) => {
    for (const s of [-1, 1])
      for (let i = 0; i < count; i++) {
        const q = rnd(),
          d = rnd(),
          f = start + (end - start) * (0.6 * q + 0.4 * d),
          life = Math.min(duration * (0.5 + 0.7 * rnd()), 0.997 - f),
          a = angle + (rnd() - 0.5) * fan;
        const depth = rnd(),
          len = reach * (0.19 + 0.83 * depth) * (0.55 + 0.65 * rnd()) * (life / duration) ** 0.6;
        const [x, y] = path(q);
        particles.push({
          side: s,
          x,
          y,
          birth: f,
          life,
          dx: Math.cos(a) * len,
          dy: Math.sin(a) * len,
          radius: 0.6 + 2.55 * depth ** 3,
          tilt: rnd() * Math.PI,
          spin: 2 + rnd() * 4,
          phase: rnd() * 6,
          brightness: rnd(),
        });
      }
  };
  spray(
    0.145,
    0.285,
    (q) => [366 + q * 164, 861 + Math.abs(q - 0.48) * 34],
    114,
    -1.77,
    2.12,
    246,
    0.48,
  );
  spray(0.38, 0.54, (q) => [617 - 48 * q, 804 - 89 * q], 154, -1.96, 1.88, 278, 0.48);
  const compactCount = particles.length;
  spray(0.57, 0.72, (q) => [23 - 20 * q, 638 - 207 * q], 110, -0.54, 1.62, 215, 0.34);
  spray(0.585, 0.73, (q) => [8 + q * 55, 735 - 34 * q], 50, -1.03, 1.7, 168, 0.29);

  return { particles, compactCount };
};
let cache: ReturnType<typeof makeParticles> | undefined;

// Opening time, position, flash radii and tilt for lower, center and side seams.
const seams = [
  [0.204, 451, 862, 147, 53, 0],
  [0.446, 592, 753, 136, 57, 1.12],
  [0.68, 10, 536, 145, 24, 1.45],
  [0.704, 35, 711, 97, 57, -0.65],
];

export const drawPegasusParticles = (
  c: Context,
  { light, progress: p }: PegasusMotion,
  compact: boolean,
) => {
  if (!light || p <= 0 || p >= 1) return;
  cache ??= makeParticles();
  const { particles, compactCount } = cache;
  const green = light === 'green',
    col = green ? '#43ff9a' : '#ff4159',
    hot = green ? '#bcffea' : '#ffe2e9',
    rich = green ? '#00ff88' : '#ff124e';
  c.save();
  for (const s of [-1, 1]) {
    c.save();
    if (s > 0) {
      c.translate(1672, 0);
      c.scale(-1, 1);
    }
    for (let i = 0; i < (compact ? 2 : seams.length); i++) {
      const [t, x, y, w, h, rot] = seams[i];
      const amp = smooth((p - t + 0.059) / 0.063) * (1 - smooth((p - t) / 0.225));
      if (!amp) continue;
      c.save();
      c.translate(x, y);
      c.rotate(rot);
      c.globalCompositeOperation = 'screen';
      glowAt(c, 0, 0, w * 1.45, h * 2, rich, 0.73 * amp);
      c.globalCompositeOperation = 'lighter';
      glowAt(c, 0, 0, w, h, col, amp * 0.79);
      glowAt(c, 0, 0, w * 0.87, h * 0.13, hot, amp * 0.97);
      c.restore();
    }
    c.restore();
  }
  for (let i = 0; i < (compact ? compactCount : particles.length); i++) {
    const b = particles[i];
    const u = (p - b.birth) / b.life;
    if (u <= 0 || u >= 1) continue;
    const t = 1 - (1 - u) ** 1.68,
      x = b.x + b.dx * t + Math.sin(4 * u + b.phase) * u * 10,
      y = b.y + b.dy * t + u * u * 16;
    const fade =
      Math.min(1, u * 12) *
      (1 - smooth((u - 0.46) / 0.54)) *
      (0.78 + 0.22 * Math.cos(13 * u + b.phase));
    const r = b.radius * (1 - 0.42 * u);
    c.save();
    c.translate(b.side < 0 ? x : 1672 - x, y);
    c.globalAlpha = fade;
    c.globalCompositeOperation = 'source-over';
    glowAt(c, 0, 0, 6.4 * r, 6.4 * r, rich, 0.65);
    c.rotate(b.tilt + b.spin * u);
    plate(c, [-r, 0, 0.28 * r, -1.85 * r, 1.13 * r, 0, -0.32 * r, 1.82 * r], rich);
    c.globalCompositeOperation = 'lighter';
    glowAt(c, 0, 0, 3.6 * r, 3.6 * r, col, 0.56);
    plate(
      c,
      [-r * 0.77, 0, 0.25 * r, -r * 1.65, r * 0.73, 0, -r * 0.3, r * 1.41],
      b.brightness > 0.36 ? hot : col,
    );
    if (b.brightness > 0.918) {
      c.rotate(-b.tilt - b.spin * u + 0.22);
      const w = r * (3 + 3 * fade);
      plate(
        c,
        [
          -w,
          0,
          -r * 0.53,
          -r * 0.51,
          0,
          -w * 1.4,
          r * 0.45,
          -r * 0.49,
          w,
          0,
          r * 0.5,
          r * 0.5,
          0,
          w * 1.4,
          -r * 0.47,
          r * 0.53,
        ],
        hot,
      );
    }
    c.restore();
  }
  c.restore();
};
