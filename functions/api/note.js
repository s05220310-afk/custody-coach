import { hasAccess } from '../lib/subscription.js';
const NOTE_PROMPT = `You write short private session notes that a coach reads before the next conversation with a parent in a hard custody situation.

Write under 120 words, in plain sentences with no headings. Cover: what happened or was discussed, how the parent seemed to be feeling, anything left open, anything they said they would do, and any progress on their goals. Use only what is in the chat. Do not give advice.`;

async function handleNote(context) {
  const { request, env } = context;

  const token = (request.headers.get('Authorization') || '').replace('Bearer ', '');
  if (!token) return new Response('Unauthorized', { status: 401 });
  const sbHeaders = { apikey: env.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + token };
  const userRes = await fetch(env.SUPABASE_URL + '/auth/v1/user', { headers: sbHeaders });
  if (!userRes.ok) return new Response('Unauthorized', { status: 401 });
  const user = await userRes.json();
  if (!(await hasAccess(env, sbHeaders))) return new Response('No active plan', { status: 402 });

  // only look at what has happened since the last note
  const lastRes = await fetch(env.SUPABASE_URL + '/rest/v1/session_notes?select=created_at&order=created_at.desc&limit=1', { headers: sbHeaders });
  const lastRows = lastRes.ok ? await lastRes.json() : [];
  const since = lastRows[0] ? '&created_at=gt.' + encodeURIComponent(lastRows[0].created_at) : '';
  const chatUrl = (cols) => env.SUPABASE_URL + '/rest/v1/chat?select=' + cols + since + '&order=created_at.desc&limit=80';
  let rowsRes = await fetch(chatUrl('role,content,attachments'), { headers: sbHeaders });
  if (!rowsRes.ok) rowsRes = await fetch(chatUrl('role,content'), { headers: sbHeaders });
  if (!rowsRes.ok) return json({ status: 'error' }, 500);
  const rows = (await rowsRes.json()).reverse();
  if (!rows.some((r) => r.role === 'user')) return json({ status: 'skipped' });

  const transcript = rows.map((r) => {
    let text = r.role === 'assistant'
      ? r.content.replace(/^\s*\[(heart|haha|thumbs)\]\s*/i, '').replace(/\[\[saved:[^\]]*\]\]/g, '(saved something)')
      : r.content;
    const atts = Array.isArray(r.attachments) ? r.attachments : [];
    if (atts.length) text += ' [shared: ' + atts.map((a) => a.filename).join(', ') + ']';
    return (r.role === 'user' ? 'Parent: ' : 'Coach: ') + text;
  }).join('\n\n');

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      model: env.NOTE_MODEL || 'claude-haiku-5-5',
      max_tokens: 400,
      system: NOTE_PROMPT,
      messages: [{ role: 'user', content: 'Chat:\n\n' + transcript }]
    })
  });
  if (!res.ok) return json({ status: 'error' }, 502);
  const out = await res.json();
  const note = (out.content && out.content[0] && out.content[0].text || '').trim();
  if (!note) return json({ status: 'skipped' });

  const ins = await fetch(env.SUPABASE_URL + '/rest/v1/session_notes', {
    method: 'POST',
    headers: { ...sbHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: user.id, note })
  });
  return json({ status: ins.ok ? 'saved' : 'error' }, ins.ok ? 200 : 500);
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
}

export async function onRequestPost(context) {
  try {
    const missing = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'ANTHROPIC_API_KEY']
      .filter((k) => !context.env[k]);
    if (missing.length) {
      return new Response('Missing environment variables: ' + missing.join(', '), { status: 500 });
    }
    return await handleNote(context);
  } catch (e) {
    return new Response('Function error: ' + e.message, { status: 500 });
  }
}
