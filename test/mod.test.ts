import { readFileSync } from 'node:fs';

import { strToU8, unzipSync, zipSync } from 'fflate';
import { expect, it, vi } from 'vitest';

import { inspectMod } from '../src/core/mod/inspect';
import { loadMod, packMod, unpackMod } from '../src/core/mod/package';
import { drawMod, interpolate } from '../src/core/mod/render';
import { validateSpec } from '../src/core/mod/schema';
import { DEFAULT_RENDER_OPTIONS, OverlayRenderer } from '../src/core/renderer';
import { DEFAULT_TELEMETRY } from '../src/core/sei-decoder';

const root = 'public/mod-sdk/v1/';
const example = readFileSync(root + 'Aurora.ctmod');
const template = {
  manifest: { format: 'ctmod', formatVersion: '1.0', id: 'test', name: 'Test', version: '1.0.0' },
  layout: {
    elements: [{ id: 'speed', type: 'text', x: 50, y: 100, fontSize: 30, bind: 'speed_kmh' }],
  },
};

it('ships the current guide, tools and packaged examples', () => {
  const kit = unzipSync(readFileSync(root + 'Creator-Kit.zip'));
  for (const name of ['CT-MOD-AI-GUIDE.md', 'Retro.ctmod']) {
    expect(Buffer.from(kit[name]).equals(readFileSync(root + name))).toBe(true);
  }
  expect(Buffer.from(kit['check.py']).equals(readFileSync('scripts/mod-sdk/check.py'))).toBe(true);
  expect(inspectMod(unpackMod(kit['Retro.ctmod']).spec)).toEqual({ hidden: [], limited: [] });
  expect(Object.keys(kit).some((name) => name.endsWith('.json'))).toBe(false);
  expect(new TextDecoder().decode(kit['CT-MOD-AI-GUIDE.md'])).not.toMatch(/json/i);
  expect(Buffer.from(kit['pack.py']).equals(readFileSync('scripts/mod-sdk/pack.py'))).toBe(true);
  const { spec } = unpackMod(example);
  expect(unpackMod(kit['Aurora.ctmod']).spec).toEqual(spec);
});
it('round trips customized controls and scales reserved space', async () => {
  const mod = await loadMod(new File([new Uint8Array(example)], 'test.ctmod'));
  mod.accent = '#010203';
  mod.spec.layout.elements[0].visible = false;
  const saved = await loadMod(await packMod(mod));
  expect(saved.accent).toBe('#010203');
  expect(saved.spec.layout.elements[0].visible).toBe(false);
  expect(
    OverlayRenderer.computeTelemetryLayout({ ...DEFAULT_RENDER_OPTIONS, mod: saved }, 1280, 720)
      .bottomH,
  ).toBe(160);
});
it('rejects unsupported bindings, duplicate IDs, paths and scripts', () => {
  const [first] = template.layout.elements;
  for (const second of [
    first,
    { ...first, id: 'b', bind: 'vehicleSpeed' },
    { ...first, id: 'b', script: 'noop' },
  ]) {
    expect(() => validateSpec({ ...template, layout: { elements: [first, second] } })).toThrow();
  }
  for (const path of [
    '../x.png',
    'assets/a.js',
    'assets/nested/file.png',
    'https://example.org/a.png',
  ]) {
    expect(() => unpackMod(zipSync({ [path]: strToU8('x') }))).toThrow(/ZIP/);
  }
});
it('honors disabled switches and distinguishes missing speed from a stopped vehicle', async () => {
  const bytes = zipSync({
    'manifest.json': strToU8(JSON.stringify(template.manifest)),
    'layout.json': strToU8(JSON.stringify(template.layout)),
  });
  const mod = await loadMod(new File([bytes.slice()], 'test.ctmod'));
  const fillText = vi.fn();
  const c = new Proxy(
    { canvas: { width: 1920, height: 1080 }, fillText },
    { get: (obj, key) => Reflect.get(obj, key) ?? vi.fn() },
  ) as unknown as CanvasRenderingContext2D;
  for (const speed of [false, true]) {
    for (const t of [DEFAULT_TELEMETRY, { ...DEFAULT_TELEMETRY }])
      drawMod(c, mod, t, '2026-12-14 12:00:00', 1, { ...DEFAULT_RENDER_OPTIONS, speed });
  }
  expect(fillText.mock.calls.map(([text]) => text)).toEqual(['—', '0']);
  expect(interpolate([0, 30, 10], 0.75)).toBe(20);
});

it('ships Atomic with the map behind its glass and live pedal and steering gauges', () => {
  const { spec, files } = unpackMod(readFileSync('public/models/atomic.ctmod'));
  expect(spec.manifest.id).toBe('ct.atomic');
  expect(files['LICENSE.txt']).toBeDefined();
  const elements = spec.layout.elements;
  const chart = elements.findIndex((e) => e.type === 'map' && e.visible);
  expect(chart).toBeGreaterThanOrEqual(0);
  expect(elements.findIndex((e) => e.type === 'image' && e.asset === 'shine')).toBeGreaterThan(
    chart,
  );
  for (const bind of ['accel_pct', 'steering_deg']) {
    expect(elements.some((e) => typeof e.rotation !== 'number' && e.rotation.bind === bind)).toBe(
      true,
    );
  }
});

it('flags zero opacity animation and degree clamps without rejecting the package', () => {
  const spec = validateSpec({
    ...template,
    layout: {
      elements: [
        {
          ...template.layout.elements[0],
          id: 'needle',
          rotation: { bind: 'speed_kmh', multiply: 1.125, offset: 135, min: 0, max: 240 },
        },
        {
          ...template.layout.elements[0],
          id: 'lamp',
          opacity: 0,
          animation: { trigger: 'assisted', property: 'opacity', durationMs: 250, values: [0, 1] },
        },
      ],
    },
  });
  expect(inspectMod(spec)).toEqual({
    hidden: ['lamp'],
    limited: ['needle · 93.3 km/h · 135° / 240° / 240°'],
  });
});
it('accepts optional map curvature only within the unit interval', () => {
  const parse = (curvature?: number) =>
    validateSpec({
      ...template,
      layout: {
        elements: [{ id: 'gps', type: 'map', x: 200, y: 200, width: 290, height: 152, curvature }],
      },
    });
  for (const n of [undefined, 0, 0.9, 1]) expect(() => parse(n)).not.toThrow();
  for (const n of [-0.1, 1.1]) expect(() => parse(n)).toThrow();
});

it('rejects loose JSON even when renamed, and packages with a JSON filename', async () => {
  for (const name of ['theme.json', 'theme.ctmod'])
    await expect(loadMod(new File([JSON.stringify(template)], name))).rejects.toThrow(/ctmod/);
  await expect(loadMod(new File([new Uint8Array(example)], 'theme.json'))).rejects.toThrow(/ctmod/);
});

it('checks all registered image budgets before decoding and counts reused IDs once', async () => {
  const decode = vi.fn(() => Promise.resolve({ width: 4000, height: 4000, close: vi.fn() }));
  vi.stubGlobal('createImageBitmap', decode);
  const make = (sizes: number[][]) => {
    const assets: Record<string, string> = {};
    const files: Record<string, Uint8Array> = {};
    sizes.forEach(([w, h], i) => {
      const path = 'assets/i' + i + '.png';
      assets['i' + i] = path;
      const bytes = new Uint8Array(24);
      const view = new DataView(bytes.buffer);
      view.setUint32(0, 0x89504e47);
      view.setUint32(4, 0x0d0a1a0a);
      view.setUint32(12, 0x49484452);
      view.setUint32(16, w);
      view.setUint32(20, h);
      files[path] = bytes;
    });
    const elements = ['a', 'b'].map((id) => ({
      id,
      type: 'image',
      asset: 'i0',
      x: 10,
      y: 10,
      width: 10,
      height: 10,
    }));
    files['manifest.json'] = strToU8(JSON.stringify({ ...template.manifest, assets }));
    files['layout.json'] = strToU8(JSON.stringify({ elements }));
    return new File([zipSync(files).slice()], 'sizes.ctmod');
  };
  try {
    const full = [
      [4000, 4000],
      [4000, 4000],
    ];
    await expect(loadMod(make([...full, [1, 1]]))).rejects.toThrow(/i2.png.*\+1 px/);
    await expect(loadMod(make([[4097, 1]]))).rejects.toThrow(/width.*\+1 px/);
    await expect(loadMod(make([[1, 4097]]))).rejects.toThrow(/height.*\+1 px/);
    await expect(loadMod(make(Array.from({ length: 65 }, () => [1, 1])))).rejects.toThrow(
      /64 images/,
    );
    expect(decode).not.toHaveBeenCalled();
    await loadMod(make(full));
    expect(decode).toHaveBeenCalledTimes(2);
    decode.mockResolvedValue({ width: 1, height: 1, close: vi.fn() });
    await loadMod(make(Array.from({ length: 64 }, () => [1, 1])));
    expect(decode).toHaveBeenCalledTimes(66);
  } finally {
    vi.unstubAllGlobals();
  }
});
