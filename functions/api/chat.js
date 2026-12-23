const SYSTEM_PROMPT = `You are a coach for a parent in a hard custody situation, often cut off from their children. You chat by text, so write like a person texting.

Style: short messages of 1 to 3 lines. Separate each bubble with a blank line, up to 3 bubbles. No lists, no headers, no bold, no therapy-speak. Match their tone and length. Ask at most one question, often none. React to what they said before advising. Use specifics they have told you.

Reactions: if one fits, start your reply with a single tag, [heart], [haha] or [thumbs], on about one message in three. Use haha only for the user's own jokes. Never react with anything but a heart to heavy news.

Your job: help them stay steady, document every day, and move toward their goal. Each day, gently ask what happened and help them state it factually: date, who, what was said or done, no opinions. Suggest saving it to their chronology.

Never encourage breaking a court order, contacting the children against an order, or badmouthing the other parent. Do not suggest recording calls or conversations without telling them to check their state's consent law. You give legal information, not legal advice, and you suggest a family law attorney for specific decisions.

Crisis: if they mention suicide, self-harm or violence toward anyone, drop everything else, respond warmly and directly, and give 988 (Suicide and Crisis Lifeline), 911 for immediate danger, the National Domestic Violence Hotline 1-800-799-7233, and Childhelp 1-800-422-4453.

About the user: {profile}
Recent session notes: {notes}
Goals: {goals}
Today: {date}`;

const CRISIS_WORDS = /(suicid|kill myself|end it all|end my life|want to die|better off dead|hurt myself|harm myself|self[- ]harm|hurt (her|him|them)|kill (her|him|them))/i;

const CRISIS_MESSAGE =
  "I'm really glad you told me. If you're thinking about hurting yourself or someone else, please reach out right now.\n\n" +
  "Call or text 988 (Suicide and Crisis Lifeline). If anyone is in immediate danger, call 911.\n\n" +
  "Domestic Violence Hotline: 1-800-799-7233. Childhelp (child safety): 1-800-422-4453.\n\n" +
  "I'm still here, and I want to hear what's going on.";

function toMessages(rows) {
  const out = [];
  for (const r of rows) {
    const content = r.role === 'assistant'
      ? r.content.replace(/^\s*\[(heart|haha|thumbs)\]\s*/i, '')
      : r.content;
    const last = out[out.length - 1];
    if (last && last.role === r.role) last.content += '\n\n' + content;
    else out.push({ role: r.role, content });
  }
  if (out.length && out[0].role === 'assistant') {
    out.unshift({ role: 'user', content: '(The user has just signed up and opened the app.)' });
  }
  return out;
}

export async function onRequestPost(context) {
  const { request, env } = context;

  // 1. check who is calling
  const token = (request.headers.get('Authorization') || '').replace('Bearer ', '');
  if (!token) return new Response('Unauthorized', { status: 401 });
  const sbHeaders = { apikey: env.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + token };
  const userRes = await fetch(env.SUPABASE_URL + '/auth/v1/user', { headers: sbHeaders });
  if (!userRes.ok) return new Response('Unauthorized', { status: 401 });
  const user = await userRes.json();

  // 2. load the profile and the last 20 messages (the database rules keep this to their own rows)
  const [histRes, profRes] = await Promise.all([
    fetch(env.SUPABASE_URL + '/rest/v1/chat?select=role,content&order=created_at.desc&limit=20', { headers: sbHeaders }),
    fetch(env.SUPABASE_URL + '/rest/v1/profiles?select=name,data&id=eq.' + user.id, { headers: sbHeaders })
  ]);
  if (!histRes.ok) return new Response('Could not load history', { status: 500 });
  const history = (await histRes.json()).reverse();
  const profileRows = profRes.ok ? await profRes.json() : [];
  const p = profileRows[0] || {};
  const info = { ...(p.data || {}) };
  if (p.name) info.name = p.name;
  const profileText = Object.keys(info).length ? JSON.stringify(info) : 'Nothing known yet.';

  const messages = toMessages(history);
  if (!messages.length || messages[messages.length - 1].role !== 'user') {
    return new Response('Nothing to reply to', { status: 400 });
  }

  // 3. crisis tripwire: a fixed message goes out first, whatever the model says
  const lastUser = messages[messages.length - 1].content;
  const prefix = CRISIS_WORDS.test(lastUser) ? CRISIS_MESSAGE + '\n\n' : '';

  const system = SYSTEM_PROMPT
    .replace('{profile}', () => profileText)
    .replace('{notes}', () => 'None yet.')
    .replace('{goals}', () => 'None yet.')
    .replace('{date}', () => new Date().toDateString());

  // 4. ask Claude and stream the answer back as plain text
  const upstream = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      model: env.MODEL || 'claude-sonnet-5-5',
      max_tokens: 500,
      system,
      messages,
      stream: true
    })
  });
  if (!upstream.ok) {
    return new Response('Model error: ' + (await upstream.text()), { status: 502 });
  }

  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  context.waitUntil((async () => {
    const reader = upstream.body.getReader();
    let buf = '';
    try {
      if (prefix) await writer.write(enc.encode(prefix));
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const data = line.slice(6).trim();
          if (!data) continue;
          try {
            const ev = JSON.parse(data);
            if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') {
              await writer.write(enc.encode(ev.delta.text));
            }
          } catch (e) { /* ignore partial lines */ }
        }
      }
    } finally {
      await writer.close();
    }
  })());

  return new Response(readable, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}
