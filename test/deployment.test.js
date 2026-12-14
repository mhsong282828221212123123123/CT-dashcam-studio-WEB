import { createHash, timingSafeEqual } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import worker from '../scripts/version-worker.js';
import { latestVersion } from '../src/lib/deployment.ts';

afterEach(() => vi.unstubAllGlobals());

describe('production release checks', () => {
  it.each([undefined, null, '181', 180.5, 180, 179, 1e20])(
    'ignores invalid or older version %s',
    async (version) => {
      vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ version })));
      expect(await latestVersion(180)).toBe(180);
    },
  );

  it('requires a successful response with a newer version', async () => {
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Offline'))
      .mockRejectedValueOnce(new DOMException('Timeout', 'TimeoutError'))
      .mockResolvedValueOnce(Response.json({ version: 181 }, { status: 503 }))
      .mockResolvedValueOnce(new Response('not JSON'))
      .mockResolvedValueOnce(Response.json({ version: 181 }));
    vi.stubGlobal('fetch', fetch);
    for (let i = 0; i < 4; i++) expect(await latestVersion(180)).toBe(180);
    expect(await latestVersion(180)).toBe(181);
  });
});

describe('release worker', () => {
  const url = 'https://example.test/version';
  it('returns no version when KV is empty or unavailable', async () => {
    const get = vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('unavailable'));
    for (let i = 0; i < 2; i++) {
      expect((await worker.fetch(new Request(url), { VERSIONS: { get } })).status).toBe(503);
    }
  });

  it('only accepts authenticated positive integer releases and ignores stale retries', async () => {
    const key = 'a'.repeat(64);
    const data = new Map();
    const env = {
      PUBLISH_KEY_HASH: createHash('sha256').update(key).digest('hex'),
      VERSIONS: { get: (k) => data.get(k) ?? null, put: (k, v) => data.set(k, v) },
    };
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    vi.stubGlobal('crypto', { subtle: { digest, timingSafeEqual } });
    const post = (version, token = key) =>
      worker.fetch(
        new Request(url, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token },
          body: JSON.stringify({ version }),
        }),
        env,
      );
    expect((await post(200, 'b'.repeat(64))).status).toBe(401);
    expect((await post(-1)).status).toBe(400);
    expect((await post(181)).ok).toBe(true);
    await post(180);
    const result = await worker.fetch(new Request(url), env);
    expect(await result.json()).toEqual({ version: 181 });
    expect(result.headers.get('cache-control')).toBe('no-store');
  });
});
