import { z } from 'zod';

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);
const color = z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/);
const coord = z.number().min(-4096).max(4096);
const size = z.number().min(1).max(4096);
const unit = z.number().min(0).max(1);
const layout = z.enum(['single', 'front-focus', 'quad']);
const numberField = z.enum([
  'speed_kmh',
  'speed_mph',
  'steering_deg',
  'accel_pct',
  'brake_pct',
  'heading',
  'media_time',
]);
const field = z.union([
  numberField,
  z.enum([
    'recorded_date',
    'recorded_time',
    'ap_mode',
    'left_blinker',
    'right_blinker',
    'brake_applied',
    'has_telemetry',
    'is_fsd',
    'blink_phase',
  ]),
]);
const condition = z.strictObject({
  bind: field,
  op: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte']).default('eq'),
  value: z.union([z.boolean(), coord, z.string().max(64)]),
});
const transform = z.union([
  coord,
  z.strictObject({
    bind: numberField,
    multiply: coord.default(1),
    offset: coord.default(0),
    min: coord.default(-4096),
    max: coord.default(4096),
  }),
]);
const common = {
  id,
  x: coord,
  y: coord,
  color: z.union([color, z.literal('accent')]).default('accent'),
  visible: z.boolean().default(true),
  opacity: unit.default(1),
  rotation: transform.default(0),
  dx: transform.default(0),
  dy: transform.default(0),
  layouts: z.array(layout).min(1).max(3).optional(),
  when: z.array(condition).max(6).optional(),
  glow: z.number().min(0).max(20).default(0),
  animation: z
    .strictObject({
      property: z.enum(['x', 'y', 'rotation', 'opacity', 'scale']),
      durationMs: z.number().min(100).max(60000),
      values: z.array(coord).min(2).max(32),
      trigger: z.enum(['assisted', 'fsd', 'brake', 'loop']).default('loop'),
    })
    .optional(),
};
const box = { width: size, height: size };
const gauge = {
  bind: numberField,
  min: coord.default(0),
  max: coord.default(100),
  track: color.default('#293343'),
};
const element = z.discriminatedUnion('type', [
  z.strictObject({
    ...common,
    type: z.literal('rect'),
    ...box,
    radius: z.number().min(0).max(2048).default(0),
  }),
  z.strictObject({ ...common, type: z.literal('circle'), radius: size }),
  z.strictObject({
    ...common,
    type: z.literal('polygon'),
    points: z
      .array(z.tuple([coord, coord]))
      .min(3)
      .max(64),
  }),
  z.strictObject({
    ...common,
    type: z.literal('text'),
    bind: field.optional(),
    text: z.string().max(100).default(''),
    suffix: z.string().max(16).default(''),
    fontSize: size,
    width: size.default(400),
    font: id.default('sans'),
    weight: z.enum(['400', '600', '700', '900']).default('700'),
    digits: z.int().min(0).max(3).default(0),
  }),
  z.strictObject({
    ...common,
    type: z.literal('bar'),
    ...box,
    ...gauge,
    segments: z.int().min(1).max(64).default(1),
  }),
  z.strictObject({
    ...common,
    type: z.literal('arc'),
    ...gauge,
    radius: size,
    thickness: size,
    start: coord.default(135),
    end: coord.default(405),
    needle: z.boolean().default(false),
  }),
  z.strictObject({ ...common, type: z.literal('wheel'), diameter: size }),
  z.strictObject({ ...common, type: z.literal('map'), ...box, curvature: unit.optional() }),
  z.strictObject({
    ...common,
    type: z.literal('image'),
    ...box,
    asset: id,
    pivot: z.tuple([unit, unit]).default([0.5, 0.5]),
  }),
]);
export const manifestSchema = z.strictObject({
  format: z.literal('ctmod'),
  formatVersion: z.literal('1.0'),
  id,
  name: z.string().trim().min(1).max(64),
  version: z.string().regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/),
  author: z.string().max(80).optional(),
  description: z.string().max(256).optional(),
  license: z.string().max(80).optional(),
  reservedBottom: z.int().min(0).max(432).default(228),
  accent: z
    .string()
    .regex(/^#[a-fA-F0-9]{6}$/)
    .default('#45eace'),
  settings: z
    .array(
      z.strictObject({
        target: id,
        label: z.string().trim().min(1).max(48),
        property: z.enum(['visible', 'opacity', 'color', 'text']),
        choices: z.array(z.string().min(1).max(80)).min(2).max(12).optional(),
      }),
    )
    .max(20)
    .default([]),
  assets: z.record(id, z.string().regex(/^assets\/[a-zA-Z0-9_-]+\.(png|webp)$/)).default({}),
  fonts: z.record(id, z.string().regex(/^fonts\/[a-zA-Z0-9_-]+\.woff2$/)).default({}),
});
export const layoutSchema = z.strictObject({ elements: z.array(element).min(1).max(200) });
export const modSchema = z.strictObject({ manifest: manifestSchema, layout: layoutSchema });
export type ModSpec = z.infer<typeof modSchema>;
export type ModElement = ModSpec['layout']['elements'][number];
export type ModField = z.infer<typeof field>;
export type ModTransform = z.infer<typeof transform>;

export const validateSpec = (input: unknown) => {
  const result = modSchema.safeParse(input);
  if (!result.success)
    throw new Error(
      result.error.issues
        .slice(0, 6)
        .map((issue) => issue.path.join('.') + ' · ' + issue.message)
        .join('\n'),
    );
  const { manifest, layout } = result.data;
  const ids = new Set<string>();
  let maps = 0;
  for (const [index, item] of layout.elements.entries()) {
    const fail = (detail: string) => {
      throw new Error('layout.elements.' + index + ' · ' + detail);
    };
    if (ids.has(item.id)) fail('duplicate id ' + item.id);
    ids.add(item.id);
    if (item.type === 'map' && ++maps > 1) fail('map limit 1');
    if ((item.type === 'arc' || item.type === 'bar') && item.min >= item.max) fail('min >= max');
    if (item.type === 'image' && !Object.hasOwn(manifest.assets, item.asset))
      fail('missing asset ' + item.asset);
    if (
      item.type === 'text' &&
      !['sans', 'mono', 'serif'].includes(item.font) &&
      !Object.hasOwn(manifest.fonts, item.font)
    )
      fail('missing font ' + item.font);
    if (item.type === 'text' && !item.bind && !item.text) fail('text or bind required');
    for (const value of [item.dx, item.dy, item.rotation])
      if (typeof value !== 'number' && value.min > value.max) fail('min > max');
  }
  const controls = new Set<string>();
  for (const setting of manifest.settings) {
    const element = layout.elements.find((e) => e.id === setting.target);
    const key = setting.target + ':' + setting.property;
    if (!element || controls.has(key)) throw new Error('manifest.settings · ' + key);
    if (
      setting.property === 'text' &&
      (element.type !== 'text' ||
        element.bind ||
        (setting.choices && !setting.choices.includes(element.text)))
    )
      throw new Error('manifest.settings · text · ' + key);
    if (setting.property !== 'text' && setting.choices)
      throw new Error('manifest.settings · choices · ' + key);
    controls.add(key);
  }
  return result.data;
};
