const SUPABASE_URL = 'https://owqeswzxmbmjxhjllbyw.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im93cWVzd3p4bWJtanhoamxsYnl3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc5ODc3MDcsImV4cCI6MjExMzU2MzcwN30.o_jvOj_ApovNsw9uy8PJ526eBOd-n_Z4iUxjVdutm88';
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const REACTIONS = { heart: '❤️', haha: '😂', thumbs: '👍' };
const OPENING = [
  "Hey, I'm glad you're here.",
  "What should I call you, and what's going on with your kids right now?"
];

let user = null;
let sending = false;
let lastUserBubble = null;
let typingEl = null;

/* ---------- auth ---------- */
function showAuth(msg) {
  $('app').classList.add('hidden');
  $('auth').classList.remove('hidden');
  $('authError').textContent = msg || '';
}

async function handleAuth(kind) {
  const email = $('email').value.trim();
  const password = $('password').value;
  if (!email || password.length < 6) {
    $('authError').textContent = 'Enter your email and a password of 6 or more characters.';
    return;
  }
  $('authError').textContent = '';
  const { data, error } = kind === 'signup'
    ? await sb.auth.signUp({ email, password })
    : await sb.auth.signInWithPassword({ email, password });
  if (error) { $('authError').textContent = error.message; return; }
  if (!data.session) { $('authError').textContent = 'Check your email to confirm your account, then log in.'; return; }
  await startApp(data.session);
}

async function startApp(session) {
  user = session.user;
  $('auth').classList.add('hidden');
  $('app').classList.remove('hidden');
  await loadHistory();
  sb.from('profiles').update({ last_active_at: new Date().toISOString() }).eq('id', user.id).then(() => {});
}

/* ---------- chat display ---------- */
function scrollDown() { const m = $('messages'); m.scrollTop = m.scrollHeight; }

function addBubble(role, text) {
  const el = document.createElement('div');
  el.className = 'bubble ' + role;
  el.textContent = text;
  $('messages').appendChild(el);
  scrollDown();
  return el;
}

function addNote(text) {
  const el = document.createElement('div');
  el.className = 'note';
  el.textContent = text;
  $('messages').appendChild(el);
  scrollDown();
}

function showTyping() {
  if (typingEl) return;
  typingEl = document.createElement('div');
  typingEl.className = 'typing';
  typingEl.innerHTML = '<span></span><span></span><span></span>';
  $('messages').appendChild(typingEl);
  scrollDown();
}

function hideTyping() {
  if (typingEl) { typingEl.remove(); typingEl = null; }
}

function setReaction(tag) {
  if (!lastUserBubble || lastUserBubble.querySelector('.react')) return;
  const r = document.createElement('span');
  r.className = 'react';
  r.textContent = REACTIONS[tag];
  lastUserBubble.appendChild(r);
  lastUserBubble.classList.add('has-react');
}

/* A reply may start with [heart], [haha] or [thumbs]. Returns null while a tag is still arriving. */
function parseReply(raw, final) {
  let s = raw.replace(/^\s+/, '');
  let tag = null;
  const m = s.match(/^\[(heart|haha|thumbs)\]\s*/i);
  if (m) { tag = m[1].toLowerCase(); s = s.slice(m[0].length); }
  else if (!final && /^\[[a-z]{0,6}$/i.test(s)) return null;
  return { tag, body: s };
}

function splitBubbles(body) {
  return body.split(/\n\s*\n/).map((t) => t.trim()).filter(Boolean);
}

/* ---------- history ---------- */
async function loadHistory() {
  $('messages').innerHTML = '';
  lastUserBubble = null;
  const { data, error } = await sb.from('chat').select('role,content')
    .order('created_at', { ascending: false }).limit(200);
  if (error) { addNote('Could not load your chat.'); return; }
  if (!data.length) { await openingMessage(); return; }
  data.reverse();
  for (const row of data) {
    if (row.role === 'user') {
      lastUserBubble = addBubble('user', row.content);
    } else {
      const p = parseReply(row.content, true);
      if (p.tag) setReaction(p.tag);
      splitBubbles(p.body).forEach((t) => addBubble('assistant', t));
    }
  }
}

async function openingMessage() {
  showTyping();
  await sleep(700);
  for (let i = 0; i < OPENING.length; i++) {
    hideTyping();
    addBubble('assistant', OPENING[i]);
    if (i < OPENING.length - 1) { showTyping(); await sleep(700); }
  }
  await sb.from('chat').insert({ user_id: user.id, role: 'assistant', content: OPENING.join('\n\n') });
}

/* ---------- sending ---------- */
async function send() {
  const input = $('input');
  const text = input.value.trim();
  if (!text || sending) return;
  sending = true;
  input.value = '';
  input.style.height = 'auto';
  lastUserBubble = addBubble('user', text);
  showTyping();
  try {
    const { error } = await sb.from('chat').insert({ user_id: user.id, role: 'user', content: text });
    if (error) throw new Error('save');
    const { data: { session } } = await sb.auth.getSession();
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + session.access_token }
    });
    if (!res.ok || !res.body) throw new Error('reply');
    await playReply(res.body);
  } catch (e) {
    hideTyping();
    addNote('Something went wrong. Please try again in a moment.');
  }
  sending = false;
  input.focus();
}

async function playReply(stream) {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  const bubbles = [];
  let finished = false;
  let raw = '';
  let queued = 0;
  let tagged = false;

  // shows each finished bubble with a typing indicator and a short gap between bubbles
  const player = (async () => {
    let i = 0;
    while (true) {
      if (i < bubbles.length) {
        hideTyping();
        addBubble('assistant', bubbles[i++]);
        if (i < bubbles.length || !finished) { showTyping(); await sleep(600); }
      } else if (finished) {
        break;
      } else {
        await sleep(40);
      }
    }
    hideTyping();
  })();

  const queue = (final) => {
    const p = parseReply(raw, final);
    if (!p) return;
    if (p.tag && !tagged) { tagged = true; setReaction(p.tag); }
    const parts = p.body.split(/\n\s*\n/);
    const limit = final ? parts.length : parts.length - 1;
    while (queued < limit) {
      const t = parts[queued++].trim();
      if (t) bubbles.push(t);
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      raw += dec.decode(value, { stream: true });
      queue(false);
    }
  } finally {
    queue(true);
    finished = true;
  }
  await player;
  await sb.from('chat').insert({ user_id: user.id, role: 'assistant', content: raw.trim() });
}

/* ---------- wiring ---------- */
$('loginBtn').onclick = () => handleAuth('login');
$('signupBtn').onclick = () => handleAuth('signup');
$('logoutBtn').onclick = async () => { await sb.auth.signOut(); user = null; showAuth(); };
$('send').onclick = send;

$('input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && window.matchMedia('(pointer: fine)').matches) {
    e.preventDefault();
    send();
  }
});
$('input').addEventListener('input', (e) => {
  e.target.style.height = 'auto';
  e.target.style.height = Math.min(e.target.scrollHeight, 120) + 'px';
});

document.querySelectorAll('nav button').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + b.dataset.tab));
  });
});

(async () => {
  const { data } = await sb.auth.getSession();
  if (data.session) await startApp(data.session);
  else showAuth();
})();
