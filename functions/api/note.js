import { hasAccess } from '../lib/subscription.js';
const NOTE_PROMPT = `You write private session notes about a parent in a custody situation. A coach reads them before the next conversation, and program administrators read them to follow progress. The parent may be a mother or a father.

Write the note with exactly these headings, one or two short plain sentences under each, or "None" if there is nothing:
Parent reported: what they said happened. Keep it as their account ("says", "reports"), not as established fact.
Mood: how they seemed, going by what they wrote.
Coach said: the main advice or information the coach gave.
Parent will do: anything they said they would do.
Progress: movement on their goal, or on things they said before they would do.
Open: what to pick up next time.
Safety: any mention of self-harm, violence, a child at risk or substance misuse, in their words, or "None".

Then write a line with only ---, and after it the updated journey summary: under 100 words on where they started, what they want, what has changed and what is still open. Build on the previous summary and keep earlier milestones.

Use only what is in the chat, the last note and the previous summary. No diagnoses, and no guesses about the other parent's motives.`;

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
  const lastRes = await fetch(env.SUPABASE_URL + '/rest/v1/session_notes?select=note,created_at&order=created_at.desc&limit=1', { headers: sbHeaders });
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

  const profUrl = env.SUPABASE_URL + '/rest/v1/profiles?id=eq.' + user.id;
  const readProfile = async () => {
    const r = await fetch(profUrl + '&select=data', { headers: sbHeaders });
    return r.ok ? ((await r.json())[0] || null) : null;
  };
  const before = await readProfile();
  const background = 'Previous journey summary: ' + ((before && before.data && before.data.journey) || 'None yet.') +
    '\n\nLast note: ' + ((lastRows[0] && lastRows[0].note) || 'None.') + '\n\n';

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      model: env.NOTE_MODEL || 'claude-haiku-5-5',
      max_tokens: 700,
      system: NOTE_PROMPT,
      messages: [{ role: 'user', content: background + 'Chat:\n\n' + transcript }]
    })
  });
  if (!res.ok) return json({ status: 'error' }, 502);
  const out = await res.json();
  const answer = ((out.content || []).find((c) => c.type === 'text') || {}).text || '';
  const [note, journey] = answer.split(/^\s*---\s*$/m).map((t) => (t || '').trim());
  if (!note) return json({ status: 'skipped' });

  const ins = await fetch(env.SUPABASE_URL + '/rest/v1/session_notes', {
    method: 'POST',
    headers: { ...sbHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: user.id, note })
  });
  // read the profile again so facts saved in the meantime are kept
  const now = ins.ok && journey ? await readProfile() : null;
  if (now) {
    await fetch(profUrl, {
      method: 'PATCH',
      headers: { ...sbHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: { ...(now.data || {}), journey: journey.slice(0, 900) } })
    });
  }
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
