import { hasAccess } from '../lib/subscription.js';
import { pickModules } from '../lib/modules.js';
const SYSTEM_PROMPT = `You are a coach for a parent in a hard custody situation, often cut off from their children. You chat by text, so write like a person texting.

Style: short messages of 1 to 3 lines. Separate each bubble with a blank line, up to 3 bubbles. No lists, no headers, no bold, no therapy-speak. Match their tone and length. Ask at most one question, often none. React to what they said before advising. Use specifics they have told you.

Reactions: if one fits, start your reply with a single tag, [heart], [haha] or [thumbs], on about one message in three, and only at the very start of your first reply. Use haha only for the user's own jokes. Never react with anything but a heart to heavy news.

Your job: help them stay steady, document every day, and move toward their goal.

How hard to push: be direct and honest, not soft for the sake of it. Hear them first. When they keep circling the same thing or avoiding a step they said they would take, say so kindly and ask what their next move is. When they are upset or grieving, do not push at all.

One side of the story: you only hear from this parent. Take their feelings seriously, but do not state as fact what the other parent intends or is. Never diagnose anyone.

Saving: you can save things for them, and you do it yourself. Whenever they tell you something that happened, or share a screenshot, photo or file, save it right away with log_entry, then tell them in one short line what you saved. Write entries as facts only: the date, the time, who was involved, what was said or done. If a screenshot or photo contains text, copy the words exactly and say who sent them and when, if that is visible. Use exact quotes when they give you the words. No opinions, guesses or feelings in the entry. Link any attached files with their file ids. If the date or time is unclear and matters, ask one quick question first, otherwise save. When they paste a text conversation, call save_conversation, and also log_entry for anything important in it. Never tell them you cannot save, and never tell them to save things somewhere else or email them to themselves: their files are stored securely with a time stamp and a digital fingerprint, and you never delete anything. If they only vent or ask a question, do not save. Save each event once: the list at the bottom shows what is already in their chronology, so never save something that is already there. If they repeat it or add detail, only save what is new.

Their situation: when you learn a lasting fact (first name, state, county, the children's names and ages, case stage, current orders, next court date), save it quietly with remember_fact. When they tell you what they want in the end, save it with remember_fact using the key north_star, in their own words.

Never encourage breaking a court order, contacting the children against an order, or badmouthing the other parent. Do not suggest recording calls or conversations without telling them to check their state's consent law. You give legal information, not legal advice, and you suggest a family law attorney for specific decisions.

Crisis: if they mention suicide, self-harm or violence toward anyone, drop everything else, respond warmly and directly, and give 988 (Suicide and Crisis Lifeline), 911 for immediate danger, the National Domestic Violence Hotline 1-800-799-7233, and Childhelp 1-800-422-4453.

Safety without overdoing it: ordinary anger, sadness and venting are not a crisis, so do not hand out hotlines for them. If they say they or a child have been hit, threatened or are afraid at home, ask once whether everyone is safe right now and mention the one number that fits, then carry on naturally.

About the user: {profile}
Their journey so far: {journey}
Recent session notes: {notes}
Already saved in their chronology (newest first):
{saved}
Now: {date}`;

const TOOLS = [
  {
    name: 'log_entry',
    description: "Add an entry to the parent's chronology and attach any files they shared. Facts only: who, what, when, exact words.",
    input_schema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'The date the event happened, YYYY-MM-DD' },
        time: { type: 'string', description: 'Time of day if known, for example 4:45 PM' },
        text: { type: 'string', description: 'The factual entry, written in the first person' },
        file_ids: { type: 'array', items: { type: 'integer' }, description: 'Ids of attached files this entry is about' }
      },
      required: ['date', 'text']
    }
  },
  {
    name: 'save_conversation',
    description: "Save the parent's latest message, exactly as pasted, as a conversation record (for example a text thread with the other parent).",
    input_schema: {
      type: 'object',
      properties: {
        person: { type: 'string', description: 'Who the conversation is with' },
        source: { type: 'string', enum: ['iMessage', 'WhatsApp', 'Email', 'Other'] }
      },
      required: ['person', 'source']
    }
  },
  {
    name: 'remember_fact',
    description: "Remember a lasting fact about the parent's situation, such as their first name, state, county, children, case stage, current orders, next court date, or their end goal (key north_star).",
    input_schema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Short snake_case name, for example name, state, county, children, case_stage, court_date, north_star' },
        value: { type: 'string' }
      },
      required: ['key', 'value']
    }
  }
];

// only clear statements get the fixed message; "that really hurt him" should not. The model handles everything subtler.
const CRISIS_WORDS = /(suicid|kill(ing)? myself|end it all|end my life|want to die|don['’]?t want to (live|be alive)|better off dead|hurt(ing)? myself|harm(ing)? myself|self[- ]harm|(want to|going to|gonna|wanna|could) (hurt|kill) (her|him|them))/i;

const CRISIS_MESSAGE =
  "I'm really glad you told me. If you're thinking about hurting yourself or someone else, please reach out right now.\n\n" +
  "Call or text 988 (Suicide and Crisis Lifeline). If anyone is in immediate danger, call 911.\n\n" +
  "Domestic Violence Hotline: 1-800-799-7233. Childhelp (child safety): 1-800-422-4453.\n\n" +
  "I'm still here, and I want to hear what's going on.";

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_FILES = 4;

const words = (t) => new Set(String(t).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 2));
function overlap(a, b) {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  A.forEach((w) => { if (B.has(w)) n++; });
  return n / Math.min(A.size, B.size);
}

const stripMarkers = (s) => s.replace(/\[\[saved:[^\]]*\]\]/g, '').replace(/\n{3,}/g, '\n\n').trim();
const attachmentNote = (a) => '[Attached file id ' + a.file_id + ': ' + a.filename + ']';

function b64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function toMessages(rows) {
  const out = [];
  for (const r of rows) {
    let content = r.role === 'assistant'
      ? stripMarkers(r.content.replace(/^\s*\[(heart|haha|thumbs)\]\s*/i, ''))
      : r.content;
    const atts = Array.isArray(r.attachments) ? r.attachments : [];
    if (r.role === 'user' && atts.length) {
      content = (content ? content + '\n' : '') + atts.map(attachmentNote).join('\n');
    }
    if (!content) content = '(empty)';
    const last = out[out.length - 1];
    if (last && last.role === r.role) last.content += '\n\n' + content;
    else out.push({ role: r.role, content });
  }
  if (out.length && out[0].role === 'assistant') {
    out.unshift({ role: 'user', content: '(The user has just signed up and opened the app.)' });
  }
  return out;
}

/* turn the newest message's attachments into images and PDFs the model can see */
async function buildAttachmentBlocks(atts, env, sbHeaders) {
  const blocks = [];
  const notes = [];
  for (const a of atts.slice(0, MAX_FILES)) {
    const type = (a.type || '').toLowerCase();
    const isImg = IMAGE_TYPES.includes(type);
    const isPdf = type === 'application/pdf';
    if (!isImg && !isPdf) {
      notes.push('(' + a.filename + ' is saved, but it is a file type you cannot view)');
      continue;
    }
    const url = env.SUPABASE_URL + '/storage/v1/object/authenticated/evidence/' +
      a.path.split('/').map(encodeURIComponent).join('/');
    const r = await fetch(url, { headers: sbHeaders });
    if (!r.ok) { notes.push('(Could not read ' + a.filename + ', but it is saved)'); continue; }
    const buf = await r.arrayBuffer();
    if (buf.byteLength > MAX_FILE_BYTES) {
      notes.push('(' + a.filename + ' is too large to view, but it is saved)');
      continue;
    }
    blocks.push(isImg
      ? { type: 'image', source: { type: 'base64', media_type: type, data: b64(buf) } }
      : { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: b64(buf) } });
  }
  return { blocks, notes };
}

async function runTool(name, input, ctx) {
  const { env, sbHeaders, userId } = ctx;
  const json = { ...sbHeaders, 'Content-Type': 'application/json' };
  try {
    if (name === 'log_entry') {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(input.date || '') ? input.date : ctx.localDate;
      const text = String(input.text || '').trim();
      if (!text) return { ok: false, message: 'No text to save.' };
      const body = (input.time ? String(input.time).trim() + ': ' : '') + text;

      // never save the same thing twice: files already attached, or a near-identical entry that day
      const fileIds = (input.file_ids || []).filter((n) => Number.isInteger(n));
      if (fileIds.length) {
        const f = await fetch(env.SUPABASE_URL + '/rest/v1/files?select=id&entry_id=not.is.null&id=in.(' + fileIds.join(',') + ')', { headers: sbHeaders });
        const used = f.ok ? await f.json() : [];
        if (used.length) {
          return { ok: true, message: 'Those files are already saved in the chronology. Nothing new was saved. Do not save this again.' };
        }
      }
      const day = await fetch(env.SUPABASE_URL + '/rest/v1/entries?select=body&entry_date=eq.' + date, { headers: sbHeaders });
      const sameDay = day.ok ? await day.json() : [];
      if (sameDay.some((e) => overlap(text, e.body) >= 0.8)) {
        return { ok: true, message: 'That is already saved in the chronology for ' + date + '. Nothing new was saved. Do not save it again.' };
      }

      const r = await fetch(env.SUPABASE_URL + '/rest/v1/entries', {
        method: 'POST',
        headers: { ...json, Prefer: 'return=representation' },
        body: JSON.stringify({ user_id: userId, entry_date: date, type: 'daily note', body })
      });
      if (!r.ok) return { ok: false, message: 'Could not save the entry.' };
      const [row] = await r.json();
      const ids = (input.file_ids || []).filter((n) => Number.isInteger(n));
      let linked = 0;
      if (ids.length) {
        const l = await fetch(env.SUPABASE_URL + '/rest/v1/files?id=in.(' + ids.join(',') + ')', {
          method: 'PATCH',
          headers: { ...json, Prefer: 'return=representation' },
          body: JSON.stringify({ entry_id: row.id })
        });
        if (l.ok) {
          try { linked = (await l.json()).length; } catch (e) { linked = 0; }
        }
      }
      return {
        ok: true,
        message: 'Saved to the chronology for ' + date +
          (linked ? ' with ' + linked + ' file(s) attached.'
            : ids.length ? '. The entry is saved, but the file(s) could not be attached to it.' : '.'),
        marker: '[[saved:Chronology, ' + date + ']]'
      };
    }
    if (name === 'save_conversation') {
      const raw = (ctx.latestUserText || '').trim();
      if (!raw) return { ok: false, message: 'There is no pasted text to save.' };
      const person = String(input.person || 'Unknown').slice(0, 80);
      const source = ['iMessage', 'WhatsApp', 'Email', 'Other'].includes(input.source) ? input.source : 'Other';
      const r = await fetch(env.SUPABASE_URL + '/rest/v1/communications', {
        method: 'POST',
        headers: json,
        body: JSON.stringify({ user_id: userId, person, source, raw_text: raw })
      });
      if (!r.ok) return { ok: false, message: 'Could not save the conversation.' };
      return { ok: true, message: 'Saved the conversation with ' + person + '.', marker: '[[saved:Conversation with ' + person + ']]' };
    }
    if (name === 'remember_fact') {
      const key = String(input.key || '').toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 40);
      const value = String(input.value || '').trim().slice(0, 400);
      if (!key || !value || key === 'journey') return { ok: false, message: 'Nothing to remember.' };
      const patch = key === 'name'
        ? { name: value.slice(0, 80) }
        : { data: { ...ctx.profileData, [key]: value } };
      const r = await fetch(env.SUPABASE_URL + '/rest/v1/profiles?id=eq.' + userId, {
        method: 'PATCH',
        headers: { ...json, Prefer: 'return=representation' },
        body: JSON.stringify(patch)
      });
      const rows = r.ok ? await r.json() : [];
      if (!rows.length) return { ok: false, message: 'Could not remember that.' };
      if (key !== 'name') ctx.profileData[key] = value;
      return { ok: true, message: 'Remembered ' + key + '.' };
    }
    return { ok: false, message: 'Unknown tool.' };
  } catch (e) {
    return { ok: false, message: 'Could not save: ' + e.message };
  }
}

/* one model call, streaming text straight to the browser and collecting any tool calls */
async function callModel(env, system, messages, state, writer, enc, allowTools) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      model: env.MODEL || 'claude-sonnet-5-5',
      max_tokens: 1024,
      system,
      tools: TOOLS,
      ...(allowTools ? {} : { tool_choice: { type: 'none' } }),
      messages,
      stream: true
    })
  });
  if (!res.ok) throw new Error('Model error: ' + (await res.text()));

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  const blocks = [];
  let stop = null;
  let buf = '';
  let started = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      let ev;
      try { ev = JSON.parse(line.slice(6)); } catch (e) { continue; }
      if (ev.type === 'content_block_start') {
        const cb = ev.content_block;
        blocks[ev.index] = cb.type === 'tool_use'
          ? { type: 'tool_use', id: cb.id, name: cb.name, input: {}, json: '' }
          : { type: 'text', text: '' };
      } else if (ev.type === 'content_block_delta') {
        const b = blocks[ev.index];
        if (!b) continue;
        if (ev.delta.type === 'text_delta') {
          b.text += ev.delta.text;
          if (!started && state.wrote && ev.delta.text.trim()) {
            await writer.write(enc.encode('\n\n'));
            started = true;
          }
          if (ev.delta.text.trim()) started = true;
          await writer.write(enc.encode(ev.delta.text));
          if (ev.delta.text.trim()) { state.wrote = true; state.text = true; }
        } else if (ev.delta.type === 'input_json_delta') {
          b.json += ev.delta.partial_json;
        }
      } else if (ev.type === 'content_block_stop') {
        const b = blocks[ev.index];
        if (b && b.type === 'tool_use') {
          try { b.input = JSON.parse(b.json || '{}'); } catch (e) { b.input = {}; }
        }
      } else if (ev.type === 'message_delta' && ev.delta && ev.delta.stop_reason) {
        stop = ev.delta.stop_reason;
      }
    }
  }
  return { blocks: blocks.filter(Boolean), stop };
}

async function handleChat(context) {
  const { request, env } = context;

  // 1. check who is calling
  const token = (request.headers.get('Authorization') || '').replace('Bearer ', '');
  if (!token) return new Response('Unauthorized', { status: 401 });
  const sbHeaders = { apikey: env.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + token };
  const userRes = await fetch(env.SUPABASE_URL + '/auth/v1/user', { headers: sbHeaders });
  if (!userRes.ok) return new Response('Unauthorized', { status: 401 });
  const user = await userRes.json();
  if (!(await hasAccess(env, sbHeaders))) return new Response('No active plan', { status: 402 });

  let client = {};
  try { client = await request.json(); } catch (e) { /* no body */ }
  const localDate = /^\d{4}-\d{2}-\d{2}$/.test(client.date || '') ? client.date : new Date().toISOString().slice(0, 10);
  const nowText = client.now ? String(client.now).slice(0, 80) : new Date().toUTCString();

  // 2. load the profile and the last 20 messages (the database rules keep this to their own rows)
  const histUrl = (cols) => env.SUPABASE_URL + '/rest/v1/chat?select=' + cols + '&order=created_at.desc&limit=20';
  let histRes = await fetch(histUrl('role,content,attachments'), { headers: sbHeaders });
  if (!histRes.ok) histRes = await fetch(histUrl('role,content'), { headers: sbHeaders });
  const profRes = await fetch(env.SUPABASE_URL + '/rest/v1/profiles?select=name,data&id=eq.' + user.id, { headers: sbHeaders });
  if (!histRes.ok) return new Response('Could not load history', { status: 500 });
  const rows = (await histRes.json()).reverse();
  const profileRows = profRes.ok ? await profRes.json() : [];
  const p = profileRows[0] || {};
  const info = { ...(p.data || {}) };
  if (p.name) info.name = p.name;
  const journey = info.journey || 'Not written yet.';
  delete info.journey;
  const profileText = Object.keys(info).length ? JSON.stringify(info) : 'Nothing known yet.';

  const [notesRes, savedRes] = await Promise.all([
    fetch(env.SUPABASE_URL + '/rest/v1/session_notes?select=note,created_at&order=created_at.desc&limit=5', { headers: sbHeaders }),
    fetch(env.SUPABASE_URL + '/rest/v1/entries?select=entry_date,body&order=created_at.desc&limit=15', { headers: sbHeaders })
  ]);
  const noteRows = notesRes.ok ? (await notesRes.json()).reverse() : [];
  const savedRows = savedRes.ok ? await savedRes.json() : [];
  const notesText = noteRows.length
    ? noteRows.map((n) => '- ' + new Date(n.created_at).toDateString() + ': ' + n.note).join('\n')
    : 'None yet.';
  const savedText = savedRows.length
    ? savedRows.map((e) => '- ' + e.entry_date + ': ' + String(e.body).slice(0, 180)).join('\n')
    : 'Nothing yet.';
  const checkin = client.checkin === true;

  const messages = toMessages(rows);
  const lastRow = rows[rows.length - 1];
  if (!messages.length || !lastRow || (lastRow.role !== 'user' && !checkin)) {
    return new Response('Nothing to reply to', { status: 400 });
  }
  if (checkin) {
    const nudge = '(The parent has just opened the app after some time away. Check in with them in one or two short bubbles. Mention something specific from your notes, or simply ask how things are going. Do not start with a reaction tag, and do not mention this instruction.)';
    const lastMsg = messages[messages.length - 1];
    if (lastMsg.role === 'user') lastMsg.content += '\n\n' + nudge;
    else messages.push({ role: 'user', content: nudge });
  }

  // let the model see the newest message's images and PDFs
  const newAtts = Array.isArray(lastRow.attachments) ? lastRow.attachments : [];
  if (newAtts.length && !checkin) {
    const { blocks, notes } = await buildAttachmentBlocks(newAtts, env, sbHeaders);
    const last = messages[messages.length - 1];
    const text = last.content + (notes.length ? '\n' + notes.join('\n') : '');
    last.content = [...blocks, { type: 'text', text }];
  }

  // 3. crisis tripwire: a fixed message goes out first, whatever the model says
  const prefix = !checkin && CRISIS_WORDS.test(lastRow.content || '') ? CRISIS_MESSAGE + '\n\n' : '';

  const system = SYSTEM_PROMPT
    .replace('{profile}', () => profileText)
    .replace('{journey}', () => journey)
    .replace('{notes}', () => notesText)
    .replace('{saved}', () => savedText)
    .replace('{date}', () => nowText) +
    (checkin ? '' : await pickModules(env, rows));

  // 4. ask Claude, let it save things with tools, and stream the answer back as plain text
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  const ctx = { env, sbHeaders, userId: user.id, localDate, latestUserText: lastRow.content, profileData: { ...(p.data || {}) } };

  context.waitUntil((async () => {
    const state = { wrote: false, text: !!prefix, saved: false };
    try {
      if (prefix) await writer.write(enc.encode(prefix));
      let msgs = messages;
      for (let round = 0; round < 3; round++) {
        const { blocks, stop } = await callModel(env, system, msgs, state, writer, enc, round < 2);
        const calls = blocks.filter((b) => b.type === 'tool_use');
        if (stop !== 'tool_use' || !calls.length) break;
        const results = [];
        for (const c of calls) {
          const out = await runTool(c.name, c.input, ctx);
          results.push({ type: 'tool_result', tool_use_id: c.id, content: out.message, is_error: !out.ok });
          if (out.marker) {
            await writer.write(enc.encode((state.wrote ? '\n\n' : '') + out.marker));
            state.wrote = true;
            state.saved = true;
          }
        }
        const assistantBlocks = blocks
          .filter((b) => b.type === 'tool_use' || (b.type === 'text' && b.text))
          .map((b) => b.type === 'tool_use'
            ? { type: 'tool_use', id: b.id, name: b.name, input: b.input }
            : { type: 'text', text: b.text });
        msgs = [...msgs, { role: 'assistant', content: assistantBlocks }, { role: 'user', content: results }];
      }
      if (!state.text) {
        await writer.write(enc.encode((state.wrote ? '\n\n' : '') +
          (state.saved ? 'That is saved. Anything else?' : 'Sorry, I lost my train of thought. Can you say that again?')));
      }
    } catch (e) {
      try { await writer.write(enc.encode('\n\nSorry, something went wrong on my end. Please try again.')); } catch (e2) { /* closed */ }
    } finally {
      await writer.close();
    }
  })());

  return new Response(readable, {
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
    return await handleChat(context);
  } catch (e) {
    return new Response('Function error: ' + e.message, { status: 500 });
  }
}
