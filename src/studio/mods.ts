import { toast } from 'sonner';

import { loadMod, disposeUnused, retainMod, type LoadedMod } from '@/core/mod/package';
import { i18n } from '@/i18n';

import { getStudio, savedStyle, setStudio, writeStorage } from './store';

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
  if (mod.spec.manifest.id !== record.id) {
    disposeUnused(mod);
    throw new Error('CTMOD · ID');
  }
  if (/^#[0-9a-f]{6}$/i.test(record.accent)) mod.accent = record.accent;
  return mod;
};

let release = () => {};
let generation = 0;
const activate = (mod?: LoadedMod, style?: TelemetryStyle) => {
  generation++;
  release();
  release = retainMod(mod);
  setStudio((state) => ({
    loadingAtomic: false,
    options: { ...state.options, mod, telemetryStyle: style, draggingCol: null },
  }));
  writeStorage(selection, style ? null : (mod?.spec.manifest.id ?? null));
  if (style) writeStorage('ct_telemetry_style', style);
};

// A later style choice must win even if the package is still decoding.
const loadAtomic = async () => {
  const { loadingAtomic, options } = getStudio();
  if (loadingAtomic || options.telemetryStyle === 'atomic') return;
  const request = ++generation;
  setStudio({ loadingAtomic: true });
  try {
    const response = await fetch(import.meta.env.BASE_URL + 'models/atomic.ctmod');
    if (!response.ok) throw new Error(response.statusText);
    const mod = await loadMod(new File([await response.blob()], 'Atomic.ctmod'));
    if (request === generation) activate(mod, 'atomic');
    else for (const image of mod.images.values()) image.close();
  } catch {
    if (request !== generation) return;
    setStudio({ loadingAtomic: false });
    toast.error(i18n.t('toast_atomic_error'));
  }
};

export const selectBuiltin = (style: TelemetryStyle) => {
  if (style === 'atomic') loadAtomic().catch(reportError);
  else activate(undefined, style);
};

export const restoreMod = async () => {
  try {
    const id = localStorage.getItem(selection);
    if (!id) {
      if (savedStyle === 'atomic' && !generation) await loadAtomic();
      return;
    }
    const record = await transaction<InstalledMod | undefined>('readonly', (store) =>
      store.get(id),
    );
    if (!record || generation) return;
    const mod = await readMod(record);
    if (!generation) activate(mod);
    else disposeUnused(mod);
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
  else if (!getStudio().options.telemetryStyle && getStudio().options.mod?.spec.manifest.id === id)
    selectBuiltin('classic');
};
