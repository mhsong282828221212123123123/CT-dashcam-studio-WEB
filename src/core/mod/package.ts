import { strToU8, unzipSync, zipSync } from 'fflate';

import { createOverlayTransition } from '../overlay-transition';
import { validateSpec, type ModElement } from './schema';

const MiB = 1024 * 1024;
const limit = (label: string, value: number, max: number, unit: string) => {
  if (value > max)
    throw new Error(`${label} · ${value} / ${max} ${unit} (+${value - max} ${unit})`);
};
const json = (data?: Uint8Array) => {
  if (!data || data.length > 512 * 1024) throw new Error('CTMOD · 512 KiB');
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)) as unknown;
};

export const unpackMod = (bytes: Uint8Array) => {
  limit('CTMOD', bytes.length, 50 * MiB, 'B');
  const names = new Set<string>();
  let total = 0;
  if (bytes[0] !== 80 || bytes[1] !== 75) throw new Error('Expected a .ctmod package');
  const files = unzipSync(bytes, {
    filter: ({ name, size, originalSize, compression }) => {
      if (
        names.size >= 80 ||
        names.has(name) ||
        !/^(manifest\.json|layout\.json|LICENSE\.txt|preview\.webp|assets\/(?:[\w-]+\.(?:png|webp))?|fonts\/(?:[\w-]+\.woff2)?)$/.test(
          name,
        )
      )
        throw new Error('ZIP · ' + name.slice(0, 100));
      names.add(name);
      total += Math.max(size, originalSize);
      if (
        !Number.isSafeInteger(total) ||
        !Number.isSafeInteger(originalSize) ||
        originalSize < 0 ||
        (compression === 0 && size !== originalSize)
      )
        throw new Error('ZIP · ' + name.slice(0, 100));
      limit(name.slice(0, 100), originalSize, 20 * MiB, 'B');
      limit('ZIP · ' + name.slice(0, 100), total, 100 * MiB, 'B');
      return !name.endsWith('/');
    },
  });
  const spec = validateSpec({
    manifest: json(files['manifest.json']),
    layout: json(files['layout.json']),
  });
  const { assets, fonts } = spec.manifest;
  limit('assets', Object.keys(assets).length, 64, 'images');
  limit('fonts', Object.keys(fonts).length, 3, 'fonts');
  for (const path of [...Object.values(assets), ...Object.values(fonts)])
    if (!files[path]) throw new Error('Missing · ' + path);
  return { spec, files };
};

// Check pixel dimensions before asking the browser to decode a compressed image.
const imageSize = (data: Uint8Array): [number, number] => {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tag = (offset: number) => view.getUint32(offset);
  if (tag(0) === 0x89504e47 && tag(4) === 0x0d0a1a0a && tag(12) === 0x49484452)
    return [tag(16), tag(20)];
  if (tag(0) === 0x52494646 && tag(8) === 0x57454250) {
    if (tag(12) === 0x56503858 && !(data[20] & 2))
      return [(view.getUint32(24, true) & 0xffffff) + 1, (view.getUint32(27, true) & 0xffffff) + 1];
    if (tag(12) === 0x56503820)
      return [view.getUint16(26, true) & 16383, view.getUint16(28, true) & 16383];
    if (tag(12) === 0x5650384c) {
      const bits = view.getUint32(21, true);
      return [(bits & 16383) + 1, ((bits >>> 14) & 16383) + 1];
    }
  }
  throw new Error('PNG / WebP');
};

type Animation = NonNullable<ModElement['animation']>;
export const motionKey = (a: Animation) => a.trigger + '/' + a.durationMs;

export const loadMod = async (file: File) => {
  if (!file.name.toLowerCase().endsWith('.ctmod')) throw new Error('Expected a .ctmod file');
  limit('CTMOD', file.size, 50 * MiB, 'B');
  const { spec, files } = unpackMod(new Uint8Array(await file.arrayBuffer()));
  const { assets, fonts, accent } = spec.manifest;
  const images = new Map<string, ImageBitmap>();
  const faces = new Map<string, FontFace>();
  const motions = new Map<string, ReturnType<typeof createOverlayTransition>>();
  for (const { animation } of spec.layout.elements) {
    if (!animation || animation.trigger === 'loop' || motions.has(motionKey(animation))) continue;
    if (motions.size >= 8) throw new Error('8 motion timelines');
    const { trigger, durationMs } = animation;
    const duration = durationMs / 1000;
    motions.set(
      motionKey(animation),
      createOverlayTransition(
        (t) => {
          if (trigger === 'brake') return t.brake_applied;
          return (
            t.ap_mode === 'FSD ACTIVE' || (trigger === 'assisted' && t.ap_mode === 'AUTOPILOT')
          );
        },
        duration,
        duration,
      ),
    );
  }
  let pixels = 0;
  const entries = Object.entries(assets).map(([id, path]) => {
    const data = files[path];
    const [width, height] = imageSize(data);
    if (!width || !height) throw new Error('PNG / WebP · ' + path);
    limit(path + ' · width', width, 4096, 'px');
    limit(path + ' · height', height, 4096, 'px');
    const count = width * height;
    pixels += count;
    limit(path + ' · total', pixels, 32_000_000, 'px');
    return { id, path, data, count };
  });
  try {
    for (const { id, path, data, count } of entries) {
      const image = await createImageBitmap(new Blob([data.slice()]));
      images.set(id, image);
      if (image.width * image.height !== count || image.width > 4096 || image.height > 4096)
        throw new Error('4096 px · ' + path);
    }
    for (const [id, path] of Object.entries(fonts)) {
      const data = files[path];
      const header = new DataView(data.buffer, data.byteOffset, data.length);
      if (header.getUint32(0) !== 0x774f4632 || header.getUint32(16) > 4 * MiB)
        throw new Error('WOFF2 · ' + path);
      const face = new FontFace('ctmod-' + crypto.randomUUID(), data.slice());
      faces.set(id, await face.load());
    }
    return { spec, images, faces, motions, accent, file };
  } catch (error) {
    for (const image of images.values()) image.close();
    throw error;
  }
};
export type LoadedMod = Awaited<ReturnType<typeof loadMod>>;

// Settings edits clone the mod but share the same bitmap collection.
const owners = new WeakMap<LoadedMod['images'], number>();
export const disposeUnused = (mod: LoadedMod) => {
  if (!owners.has(mod.images)) for (const image of mod.images.values()) image.close();
};
const users = new Map<FontFace, number>();
export const retainMod = (mod?: LoadedMod) => {
  if (mod) owners.set(mod.images, (owners.get(mod.images) ?? 0) + 1);
  const faces = mod ? [...mod.faces.values()] : [];
  for (const face of faces) {
    document.fonts.add(face);
    users.set(face, (users.get(face) ?? 0) + 1);
  }
  return () => {
    if (mod) {
      const count = (owners.get(mod.images) ?? 1) - 1;
      if (count) owners.set(mod.images, count);
      else {
        owners.delete(mod.images);
        // React may immediately remount the same preview.
        queueMicrotask(() => disposeUnused(mod));
      }
    }
    for (const face of faces) {
      const count = (users.get(face) ?? 1) - 1;
      if (count) users.set(face, count);
      else {
        users.delete(face);
        document.fonts.delete(face);
      }
    }
  };
};

// Preserve the original artwork and notices when saving edited settings.
export const packMod = async (mod: LoadedMod) => {
  const { files } = unpackMod(new Uint8Array(await mod.file.arrayBuffer()));
  const manifest = { ...mod.spec.manifest, accent: mod.accent };
  files['manifest.json'] = strToU8(JSON.stringify(manifest));
  files['layout.json'] = strToU8(JSON.stringify(mod.spec.layout));
  const packed = zipSync(files, { level: 1 });
  unpackMod(packed);
  return new File([packed.slice()], manifest.id + '.ctmod', { type: 'application/zip' });
};
