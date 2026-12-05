// Private server-to-server bridge. The application authenticates its own owner/
// subscriber before using this key; the bridge never exposes the service-role key.
// __TOKEN_SHA256__ is replaced by the deployment script, never by a client value.
const tokenHash = '__TOKEN_SHA256__';
const functions: Record<string, string> = {
  search: 'ai_data_source_traders_v1', history: 'ai_data_source_trader_history_v1',
  facets: 'ai_data_source_trader_facets_v1', locate: 'ai_data_source_trader_locate_v1',
};
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
});
Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
  const token = /^Bearer ([A-Za-z0-9_-]{40,160})$/.exec(req.headers.get('authorization') || '')?.[1];
  if (!token) return json({ error: 'UNAUTHORIZED' }, 401);
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))].map((v) => v.toString(16).padStart(2, '0')).join('');
  let mismatch = digest.length ^ tokenHash.length;
  for (let i = 0; i < digest.length; i++) mismatch |= digest.charCodeAt(i) ^ tokenHash.charCodeAt(i);
  if (mismatch !== 0) return json({ error: 'UNAUTHORIZED' }, 401);
  try {
    const raw = await req.text();
    if (raw.length > 200_000) return json({ error: 'REQUEST_TOO_LARGE' }, 413);
    const body = JSON.parse(raw);
    const fn = functions[body.action];
    if (!fn || !body.params || typeof body.params !== 'object' || Array.isArray(body.params)) return json({ error: 'INVALID_REQUEST' }, 400);
    const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const url = Deno.env.get('SUPABASE_URL');
    if (!key || !url) return json({ error: 'SOURCE_NOT_CONFIGURED' }, 503);
    const result = await fetch(`${url}/rest/v1/rpc/${fn}`, {
      method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body.params), signal: AbortSignal.timeout(55_000),
    });
    if (!result.ok) {
      const detail = await result.json().catch(() => ({}));
      console.error('Trader source RPC failed', fn, result.status, detail.code);
      return json({ error: 'SOURCE_QUERY_FAILED', code: detail.code || null }, result.status === 400 ? 400 : 502);
    }
    return new Response(result.body, { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' } });
  } catch (e) {
    console.error('Trader source request failed', e instanceof Error ? e.name : 'Error');
    return json({ error: 'SOURCE_UNAVAILABLE' }, 502);
  }
});
