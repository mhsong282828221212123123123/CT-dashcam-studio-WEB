import { loadMod, retainFonts, type LoadedMod } from '@/core/mod/package';

import { getStudio, setStudio, writeStorage } from './store';

import type { TelemetryStyle } from '@/core/telemetry-style';

export interface InstalledMod {
  id: string;
  name: string;
  version: string;
  file: File;
  accent: string;
  revision: string;
}
const database = 'ct-mods:' + import.meta.env.BASE_URL;
const selection = database + ':active';

const transaction = async <T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
) => {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('packages', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('packages', mode);
      const request = run(tx.objectStore('packages'));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error ?? new Error('CTMOD · revision conflict'));
    });
  } finally {
    db.close();
  }
};

export const listMods = () => transaction<InstalledMod[]>('readonly', (store) => store.getAll());
export const readMod = async (record: InstalledMod) => {
  const mod = await loadMod(record.file);
  if (mod.spec.manifest.id !== record.id) throw new Error('CTMOD · ID');
  if (/^#[0-9a-f]{6}$/i.test(record.accent)) mod.accent = record.accent;
  return mod;
};

let release = () => {};
let changed = false;
const activate = (mod?: LoadedMod, style?: TelemetryStyle) => {
  changed = true;
  release();
  release = retainFonts(mod);
  setStudio((state) => ({
    options: { ...state.options, mod, telemetryStyle: style, draggingCol: null },
  }));
  writeStorage(selection, mod?.spec.manifest.id ?? null);
};

export const selectBuiltin = (style: TelemetryStyle) => {
  activate(undefined, style);
  writeStorage('ct_telemetry_style', style);
};

export const restoreMod = async () => {
  try {
    const id = localStorage.getItem(selection);
    if (!id) return;
    const record = await transaction<InstalledMod | undefined>('readonly', (store) =>
      store.get(id),
    );
    if (!record || changed) return;
    const mod = await readMod(record);
    if (!changed) activate(mod);
  } catch {
    /* Keep the last built-in layout if storage or decoding fails. */
  }
};

// Check the revision and write in the same transaction so another tab cannot be silently overwritten.
export const updateMod = async (id: string, previous?: InstalledMod, mod?: LoadedMod) => {
  await transaction('readwrite', (store) => {
    const request = store.get(id);
    request.onsuccess = () => {
      const current: InstalledMod | undefined = request.result;
      if (current?.revision !== previous?.revision) {
        store.transaction.abort();
        return;
      }
      if (!mod) {
        store.delete(id);
        return;
      }
      const { name, version } = mod.spec.manifest;
      store.put({
        id,
        name,
        version,
        file: mod.file,
        accent: mod.accent,
        revision: crypto.randomUUID(),
      } satisfies InstalledMod);
    };
    return request;
  });
  if (mod) activate(mod);
  else if (getStudio().options.mod?.spec.manifest.id === id) selectBuiltin('classic');
};
