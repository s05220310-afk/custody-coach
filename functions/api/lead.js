// Saves a finished survey to the leads table. Called by the funnel, no login.
const ALLOWED = /^https:\/\/(custody-coach-funnel\.[a-z0-9-]+\.workers\.dev|(www\.)?custodycoach\.com)$/;

function reply(origin, body, status = 200) {
  const headers = { 'Content-Type': 'application/json', Vary: 'Origin' };
  if (ALLOWED.test(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type';
  }
  return new Response(body ? JSON.stringify(body) : null, { status, headers });
}

export async function onRequestOptions({ request }) {
  return reply(request.headers.get('Origin') || '', null, 204);
}

export async function onRequestPost({ request, env }) {
  const origin = request.headers.get('Origin') || '';
  if (!ALLOWED.test(origin)) return reply(origin, { error: 'forbidden' }, 403);
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return reply(origin, { error: 'not configured' }, 500);
  try {
    const raw = await request.text();
    if (raw.length > 20000) return reply(origin, { error: 'too large' }, 413);
    const d = JSON.parse(raw);
    const email = String(d.email || '').trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply(origin, { error: 'bad email' }, 400);
    const res = await fetch(env.SUPABASE_URL + '/rest/v1/leads?select=id', {
      method: 'POST',
      headers: {
        apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        Authorization: 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY,
        'Content-Type': 'application/json',
        Prefer: 'return=representation'
      },
      body: JSON.stringify({
        email,
        first_name: String(d.first_name || '').trim().slice(0, 80),
        parent_role: ['father', 'mother'].includes(d.parent_role) ? d.parent_role : null,
        answers: d.answers && typeof d.answers === 'object' ? d.answers : {}
      })
    });
    if (!res.ok) return reply(origin, { error: 'save failed' }, 502);
    const rows = await res.json();
    return reply(origin, { id: rows[0].id });
  } catch (e) {
    return reply(origin, { error: 'bad request' }, 400);
  }
}
