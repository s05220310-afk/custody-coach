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

async function handleAuth() {
  const email = $('email').value.trim();
  const password = $('password').value;
  if (!email || password.length < 6) {
    $('authError').textContent = 'Enter your email and a password of 6 or more characters.';
    return;
  }
  $('authError').textContent = '';
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error) { $('authError').textContent = error.message; return; }
  if (!data.session) { $('authError').textContent = 'Check your email to confirm your account, then log in.'; return; }
  await startApp(data.session);
}

async function hasPlan() {
  const { data, error } = await sb.from('subscriptions').select('id').eq('access', true).limit(1);
  // before the table exists, everyone gets in
  if (error) return error.code === 'PGRST205' || error.code === '42P01';
  return data.length > 0;
}

function showNoPlan() {
  $('auth').classList.add('hidden');
  $('app').classList.add('hidden');
  $('noplan').classList.remove('hidden');
}

async function startApp(session) {
  user = session.user;
  if (!(await hasPlan())) return showNoPlan();
  $('auth').classList.add('hidden');
  $('noplan').classList.add('hidden');
  $('app').classList.remove('hidden');
  await loadHistory();
  maybeCheckin();
  sb.from('profiles').update({ last_active_at: new Date().toISOString() }).eq('id', user.id).then(() => {});
}

/* ---------- chat display ---------- */
function scrollDown() { const m = $('messages'); m.scrollTop = m.scrollHeight; }

function renderAttachments(el, atts) {
  atts.forEach((a) => {
    if ((a.type || '').startsWith('image/')) {
      const img = document.createElement('img');
      img.className = 'att-img';
      img.alt = a.filename || 'image';
      img.onload = scrollDown;
      if (a.local) img.src = a.local;
      else sb.storage.from('evidence').createSignedUrl(a.path, 3600).then(({ data }) => { if (data) img.src = data.signedUrl; });
      el.append(img);
    } else {
      const chip = document.createElement('div');
      chip.className = 'att-file';
      chip.textContent = '\uD83D\uDCCE ' + (a.filename || 'file');
      el.append(chip);
    }
  });
}

function addBubble(role, text, atts) {
  const saved = role === 'assistant' && /^\[\[saved:(.+)\]\]$/.exec((text || '').trim());
  const el = document.createElement('div');
  if (saved) {
    el.className = 'saved-chip';
    el.textContent = '\u2713 Saved: ' + saved[1];
  } else {
    el.className = 'bubble ' + role;
    if (text) el.append(document.createTextNode(text));
    if (atts && atts.length) renderAttachments(el, atts);
  }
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
  let res = await sb.from('chat').select('role,content,attachments')
    .order('created_at', { ascending: false }).limit(200);
  if (res.error) {
    res = await sb.from('chat').select('role,content')
      .order('created_at', { ascending: false }).limit(200);
  }
  const { data, error } = res;
  if (error) { addNote('Could not load your chat.'); return; }
  if (!data.length) { await openingMessage(); return; }
  data.reverse();
  for (const row of data) {
    if (row.role === 'user') {
      lastUserBubble = addBubble('user', row.content, row.attachments);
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
  if ((!text && !pending.length) || sending) return;
  sending = true;
  input.value = '';
  input.style.height = 'auto';
  const files = pending.slice();
  pending = [];
  renderPending();
  lastUserBubble = addBubble('user', text,
    files.map((f) => ({ filename: f.name, type: f.type, local: URL.createObjectURL(f) })));
  showTyping();
  try {
    const atts = [];
    for (const f of files) {
      try { atts.push(await uploadAttachment(f)); }
      catch (e) { throw new Error('upload'); }
    }
    const row = { user_id: user.id, role: 'user', content: text };
    if (atts.length) row.attachments = atts;
    const { error } = await sb.from('chat').insert(row);
    if (error) throw new Error('save');
    const { data: { session } } = await sb.auth.getSession();
    const d = new Date();
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: new Date(Date.now() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10),
        now: d.toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short' }) +
          ' (' + Intl.DateTimeFormat().resolvedOptions().timeZone + ')'
      })
    });
    if (!res.ok || !res.body) throw new Error('reply');
    await playReply(res.body);
  } catch (e) {
    hideTyping();
    addNote(e.message === 'upload'
      ? 'Your file could not be uploaded. Please try again.'
      : 'Something went wrong. Please try again in a moment.');
  }
  sending = false;
  input.focus();
}

/* ---------- memory and check-in after time away ---------- */
const GAP_MS = 3 * 3600 * 1000;      // a new session starts after 3 hours of quiet
const CHECKIN_EVERY_MS = 8 * 3600 * 1000;

function clientTime() {
  const d = new Date();
  return {
    date: new Date(Date.now() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10),
    now: d.toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short' }) +
      ' (' + Intl.DateTimeFormat().resolvedOptions().timeZone + ')'
  };
}

async function maybeCheckin() {
  if (sending) return;
  const { data } = await sb.from('chat').select('role,created_at')
    .order('created_at', { ascending: false }).limit(1);
  if (!data || !data.length) return;                       // brand new account: the opening message covers it
  if (Date.now() - new Date(data[0].created_at).getTime() < GAP_MS) return;
  sending = true;
  showTyping();
  try {
    const { data: { session } } = await sb.auth.getSession();
    const headers = { Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' };
    // 1. write a note about the last session, so the coach remembers it
    await fetch('/api/note', { method: 'POST', headers }).catch(() => {});
    // 2. open the conversation with a short check-in
    const last = Number(localStorage.getItem('lastCheckin') || 0);
    if (Date.now() - last > CHECKIN_EVERY_MS) {
      localStorage.setItem('lastCheckin', String(Date.now()));
      const res = await fetch('/api/chat', {
        method: 'POST', headers, body: JSON.stringify({ checkin: true, ...clientTime() })
      });
      if (res.ok && res.body) await playReply(res.body);
    }
  } catch (e) { /* stay quiet if the check-in fails */ }
  hideTyping();
  sending = false;
}

/* ---------- attachments ---------- */
let pending = [];

function renderPending() {
  const box = $('pending');
  box.innerHTML = '';
  pending.forEach((f, i) => {
    const chip = document.createElement('span');
    chip.className = 'pending-chip';
    chip.append(document.createTextNode(f.name + ' '));
    const x = document.createElement('button');
    x.textContent = '\u00D7';
    x.onclick = () => { pending.splice(i, 1); renderPending(); };
    chip.append(x);
    box.append(chip);
  });
  box.classList.toggle('hidden', !pending.length);
}

async function sha256(file) {
  const buf = await file.arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/* every attachment is fingerprinted, stored privately and recorded before the coach sees it */
async function uploadAttachment(file) {
  const hash = await sha256(file);
  const path = user.id + '/' + Date.now() + '-' + Math.random().toString(36).slice(2, 6) + '-' +
    file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
  const up = await sb.storage.from('evidence').upload(path, file, {
    upsert: false,
    contentType: file.type || 'application/octet-stream'
  });
  if (up.error) throw up.error;
  const { data, error } = await sb.from('files')
    .insert({ user_id: user.id, path, filename: file.name, sha256: hash })
    .select('id').single();
  if (error) throw error;
  return { file_id: data.id, filename: file.name, type: file.type, path };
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
$('loginBtn').onclick = () => handleAuth();
async function openPortal() {
  try {
    const { data: { session } } = await sb.auth.getSession();
    const res = await fetch('/api/portal', { method: 'POST', headers: { Authorization: 'Bearer ' + session.access_token } });
    const out = await res.json();
    if (!out.url) throw new Error(out.error);
    location.href = out.url;
  } catch (e) {
    alert('Could not open your subscription page. Please try again.');
  }
}
$('manageBtn').onclick = openPortal;
$('noplanManage').onclick = openPortal;
$('recheckBtn').onclick = () => location.reload();
$('noplanOut').onclick = async () => { await sb.auth.signOut(); location.reload(); };
$('logoutBtn').onclick = async () => { await sb.auth.signOut(); user = null; showAuth(); };
$('send').onclick = send;
$('attachBtn').onclick = () => $('chatFile').click();
$('chatFile').onchange = (e) => {
  pending.push(...e.target.files);
  pending = pending.slice(0, 6);
  e.target.value = '';
  renderPending();
};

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

/* ---------- just paid: set a password ---------- */
const PAID_KEY = 'paidSecret';

async function claim(body) {
  const res = await fetch('/api/claim', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const out = await res.json();
  if (!res.ok) throw new Error(out.error);
  return out;
}

function showLogin(email, msg) {
  localStorage.removeItem(PAID_KEY);
  $('email').value = email;
  ['email', 'loginBtn'].forEach((id) => $(id).classList.remove('hidden'));
  $('claimBtn').classList.add('hidden');
  showAuth(msg);
}

async function welcome(secret) {
  const { email } = await claim({ secret });
  const { data } = await sb.auth.getSession();
  if (data.session && data.session.user.email === email) {
    localStorage.removeItem(PAID_KEY);
    return startApp(data.session);
  }
  if (data.session) await sb.auth.signOut();
  ['email', 'loginBtn'].forEach((id) => $(id).classList.add('hidden'));
  document.querySelector('#auth p').textContent = 'Payment received. Create a password for ' + email + ' to get started.';
  $('password').autocomplete = 'new-password';
  $('claimBtn').classList.remove('hidden');
  showAuth();
  $('claimBtn').onclick = async () => {
    const password = $('password').value;
    if (password.length < 6) { $('authError').textContent = 'Use 6 or more characters.'; return; }
    $('claimBtn').disabled = true;
    $('authError').textContent = '';
    try {
      const out = await claim({ secret, password });
      if (out.exists) return showLogin(email, 'You already have an account. Log in with your existing password.');
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      if (error) return showLogin(email, error.message);
      localStorage.removeItem(PAID_KEY);
      await startApp(data.session);
    } catch (e) {
      $('authError').textContent = 'That did not work. Please try again.';
      $('claimBtn').disabled = false;
    }
  };
}

/* ---------- fit the app to the screen above the phone keyboard ---------- */
const vv = window.visualViewport;
if (vv) {
  const fit = () => {
    if (vv.scale > 1.01) return; // leave pinch zoom alone
    const root = document.documentElement;
    const keyboard = window.innerHeight - vv.height > 150;
    root.style.setProperty('--app-h', vv.height + 'px');
    root.style.setProperty('--app-top', vv.offsetTop + 'px');
    root.classList.toggle('kb', keyboard);
  };
  vv.addEventListener('resize', fit);
  vv.addEventListener('scroll', fit);
  fit();
  // with the keyboard up, only things that really scroll may move, so the page cannot be dragged
  document.addEventListener('touchmove', (e) => {
    if (!document.documentElement.classList.contains('kb') || !e.target.closest('#app')) return;
    for (let el = e.target; el && el.id !== 'app'; el = el.parentElement) {
      if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY + el.tagName.replace('TEXTAREA', 'auto'))) return;
    }
    e.preventDefault();
  }, { passive: false });
}

(async () => {
  // the funnel sends buyers here with #paid=...; keep it until the account exists, in case they close the page
  const hash = new URLSearchParams(location.hash.slice(1)).get('paid');
  if (hash) {
    localStorage.setItem(PAID_KEY, hash);
    history.replaceState(null, '', location.pathname);
  }
  const paid = localStorage.getItem(PAID_KEY);
  if (paid) {
    try { return await welcome(paid); } catch (e) { /* fall through to the normal login */ }
  }
  const { data } = await sb.auth.getSession();
  if (data.session) await startApp(data.session);
  else showAuth();
})();
