const SUMMARY_PROMPT = `You turn a parent's chat with their coach into one factual chronology entry for a custody case.

Rules: use only what the parent said happened. Write in the first person ("I"). State dates, times, places, who was involved, and what was said or done, in the order it happened. Quote exact words only when the parent gave them. Leave out opinions, guesses, feelings, venting, and anything about what someone was thinking. If a date or time is unclear, say it is unclear. Keep it short: plain paragraphs, no headings, no bullet points.

If the chat contains no events worth recording, reply with exactly: NOTHING`;

async function handleSummary(context) {
  const { request, env } = context;

  const token = (request.headers.get('Authorization') || '').replace('Bearer ', '');
  if (!token) return new Response('Unauthorized', { status: 401 });
  const sbHeaders = { apikey: env.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + token };
  const userRes = await fetch(env.SUPABASE_URL + '/auth/v1/user', { headers: sbHeaders });
  if (!userRes.ok) return new Response('Unauthorized', { status: 401 });

  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const rowsRes = await fetch(
    env.SUPABASE_URL + '/rest/v1/chat?select=role,content&created_at=gte.' +
      encodeURIComponent(since) + '&order=created_at.asc&limit=80',
    { headers: sbHeaders }
  );
  if (!rowsRes.ok) return new Response('Could not load the chat', { status: 500 });
  const rows = await rowsRes.json();
  if (rows.length < 2) return new Response('', { status: 200 });

  const transcript = rows.map((r) => {
    const text = r.role === 'assistant'
      ? r.content.replace(/^\s*\[(heart|haha|thumbs)\]\s*/i, '')
      : r.content;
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
      max_tokens: 700,
      system: SUMMARY_PROMPT,
      messages: [{ role: 'user', content: 'Today is ' + new Date().toDateString() + '.\n\nChat:\n' + transcript }]
    })
  });
  if (!res.ok) return new Response('Model error: ' + (await res.text()), { status: 502 });
  const json = await res.json();
  const text = (json.content && json.content[0] && json.content[0].text || '').trim();
  return new Response(/^NOTHING/i.test(text) ? '' : text, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

export async function onRequestPost(context) {
  try {
    const missing = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'ANTHROPIC_API_KEY']
      .filter((k) => !context.env[k]);
    if (missing.length) {
      return new Response('Missing environment variables: ' + missing.join(', '), { status: 500 });
    }
    return await handleSummary(context);
  } catch (e) {
    return new Response('Function error: ' + e.message, { status: 500 });
  }
}
