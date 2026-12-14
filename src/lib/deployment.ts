import { delay } from 'es-toolkit';
import * as z from 'zod/mini';

const deployment = z.object({ version: z.int().check(z.positive()) });

// No verified newer release means the current page is up to date.
export const latestVersion = async (current: number): Promise<number> => {
  try {
    const response = await fetch('https://ct-dashcam-version.ddno2898.workers.dev/version', {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return current;
    const result = deployment.safeParse(await response.json());
    if (result.success && result.data.version > current) return result.data.version;
  } catch {
    // Offline, timeout or invalid JSON. Try again on the next scheduled check.
  }
  return current;
};

// Workbox serves the cached index on navigation. Give the new precache a
// chance to activate before the user-requested reload, even on long-lived tabs.
const updateAppCache = async () => {
  const registration = await navigator.serviceWorker?.getRegistration();
  if (!registration) return;
  await registration.update();
  const worker = registration.installing ?? registration.waiting;
  if (!worker) return;
  await new Promise<void>((resolve) => {
    const changed = () => {
      if (worker.state === 'activated' || worker.state === 'redundant') {
        worker.removeEventListener('statechange', changed);
        resolve();
      }
    };
    worker.addEventListener('statechange', changed);
    changed();
  });
};

export const refreshAppCache = async () => {
  try {
    await Promise.race([updateAppCache(), delay(5000)]);
  } catch {
    // A failed service worker update must not block a manual refresh.
  }
};
