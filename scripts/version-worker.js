// Bind VERSIONS to KV and PUBLISH_KEY_HASH to the SHA-256 hex digest of
// the GitHub Actions secret CT_DASHCAM_VERSION_KEY.
const headers = {
  'Access-Control-Allow-Origin': 'https://mhsong282828221212123123123.github.io',
  'Cache-Control': 'no-store',
};

const authorized = async (request, expected) => {
  const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('Authorization') ?? '')?.[1];
  if (!token || !expected) return false;
  const encoder = new TextEncoder();
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(token));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
  return crypto.subtle.timingSafeEqual(encoder.encode(hex), encoder.encode(expected));
};

export default {
  fetch: async (request, env) => {
    if (new URL(request.url).pathname !== '/version') return new Response(null, { status: 404 });
    if (request.method === 'POST') {
      if (!(await authorized(request, env.PUBLISH_KEY_HASH)))
        return new Response(null, { status: 401 });
      const version = (await request.json().catch(() => null))?.version;
      if (!Number.isSafeInteger(version) || version <= 0)
        return new Response(null, { status: 400 });
      if (version > Number(await env.VERSIONS.get('production'))) {
        await env.VERSIONS.put('production', String(version));
      }
      return Response.json({ version }, { headers });
    }
    if (request.method !== 'GET') return new Response(null, { status: 405 });
    try {
      const version = Number(await env.VERSIONS.get('production'));
      if (Number.isSafeInteger(version) && version > 0)
        return Response.json({ version }, { headers });
    } catch {
      // An unavailable binding must never advertise an update.
    }
    return new Response(null, { status: 503, headers });
  },
};
