/* Day 2: chronology, evidence, pasted conversations.
   Uses sb, user and $ from app.js, so app.js must load first. */

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const localToday = () =>
  new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

/* ---------- chronology ---------- */
async function loadEntries() {
  const list = $('entryList');
  const { data, error } = await sb.from('entries').select('id,entry_date,body')
    .order('entry_date', { ascending: false }).order('id', { ascending: false });
  list.innerHTML = '';
  if (error) { list.append(el('div', 'soon', 'Could not load your entries.')); return; }
  if (!data.length) {
    list.append(el('div', 'soon', 'No entries yet. Add one above, or use Write up my day in the chat.'));
    return;
  }
  data.forEach((row) => {
    const card = el('div', 'entry');
    const d = new Date(row.entry_date + 'T00:00:00');
    card.append(el('div', 'entry-date',
      d.toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' })));
    const body = el('div', 'entry-body', row.body);
    const edit = el('button', 'link noprint', 'Edit');
    edit.onclick = () => startEdit(body, edit, row);
    card.append(body, edit);
    list.append(card);
  });
}

function startEdit(body, editBtn, row) {
  const ta = el('textarea', 'edit-area');
  ta.value = row.body;
  const save = el('button', 'btn small', 'Save');
  const cancel = el('button', 'link', 'Cancel');
  body.replaceWith(ta);
  editBtn.replaceWith(save);
  save.after(cancel);
  cancel.onclick = loadEntries;
  save.onclick = async () => {
    const v = ta.value.trim();
    if (!v) return;
    const { error } = await sb.from('entries').update({ body: v }).eq('id', row.id);
    if (error) { alert('Could not save the change.'); return; }
    loadEntries();
  };
}

$('saveEntryBtn').onclick = async () => {
  const body = $('entryBody').value.trim();
  const date = $('entryDate').value || localToday();
  if (!body) return;
  const { error } = await sb.from('entries').insert({ user_id: user.id, entry_date: date, type: 'daily note', body });
  if (error) { alert('Could not save the entry.'); return; }
  $('entryBody').value = '';
  $('entryDate').value = localToday();
  loadEntries();
};

$('printBtn').onclick = () => {
  $('printTitle').textContent = 'Chronology for ' + user.email + ', printed ' + new Date().toLocaleDateString();
  window.print();
};

/* "Write up my day" turns the last 24 hours of chat into a draft entry */
$('writeUpBtn').onclick = async () => {
  const btn = $('writeUpBtn');
  btn.disabled = true;
  btn.textContent = 'Writing it up...';
  try {
    const { data: { session } } = await sb.auth.getSession();
    const res = await fetch('/api/summarize', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + session.access_token }
    });
    const text = await res.text();
    if (!res.ok) { alert(text); }
    else if (!text.trim()) { alert('Nothing to write up yet. Tell the coach what happened first.'); }
    else {
      document.querySelector('nav button[data-tab="chronology"]').click();
      $('entryBody').value = text.trim();
      $('entryDate').value = localToday();
      $('entryBody').focus();
    }
  } catch (e) {
    alert('Could not write up your day. Please try again.');
  }
  btn.disabled = false;
  btn.textContent = 'Write up my day';
};

/* ---------- evidence ---------- */
async function sha256(file) {
  const buf = await file.arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function loadEntryOptions() {
  const { data } = await sb.from('entries').select('id,entry_date,body')
    .order('entry_date', { ascending: false }).limit(30);
  const sel = $('fileEntry');
  sel.innerHTML = '';
  sel.append(new Option('Not linked to an entry', ''));
  (data || []).forEach((r) => sel.append(new Option(r.entry_date + ': ' + r.body.slice(0, 40), r.id)));
}

$('uploadBtn').onclick = async () => {
  const file = $('fileInput').files[0];
  if (!file) { alert('Choose a file first.'); return; }
  const btn = $('uploadBtn');
  btn.disabled = true;
  btn.textContent = 'Uploading...';
  try {
    const hash = await sha256(file);
    const path = user.id + '/' + Date.now() + '-' + file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const up = await sb.storage.from('evidence').upload(path, file, {
      upsert: false,
      contentType: file.type || 'application/octet-stream'
    });
    if (up.error) throw up.error;
    const { error } = await sb.from('files').insert({
      user_id: user.id,
      entry_id: $('fileEntry').value || null,
      path,
      filename: file.name,
      sha256: hash,
      description: $('fileDesc').value.trim() || null
    });
    if (error) throw error;
    $('fileInput').value = '';
    $('fileDesc').value = '';
    loadFiles();
  } catch (e) {
    alert('Upload failed: ' + (e.message || 'please try again'));
  }
  btn.disabled = false;
  btn.textContent = 'Upload';
};

async function loadFiles() {
  const list = $('fileList');
  const { data, error } = await sb.from('files')
    .select('id,path,filename,sha256,description,created_at')
    .order('created_at', { ascending: false });
  list.innerHTML = '';
  if (error) { list.append(el('div', 'soon', 'Could not load your files.')); return; }
  if (!data.length) { list.append(el('div', 'soon', 'No files yet.')); return; }
  data.forEach((f) => {
    const card = el('div', 'file');
    card.append(el('strong', '', f.filename));
    if (f.description) card.append(el('div', '', f.description));
    const meta = el('div', 'meta', 'Added ' + new Date(f.created_at).toLocaleString() + ' | SHA-256 ' + f.sha256.slice(0, 16) + '...');
    meta.title = f.sha256;
    card.append(meta);
    const view = el('button', 'link', 'View');
    view.onclick = async () => {
      const { data: s, error: e } = await sb.storage.from('evidence').createSignedUrl(f.path, 120);
      if (e) { alert('Could not open the file.'); return; }
      window.open(s.signedUrl, '_blank');
    };
    card.append(view);
    list.append(card);
  });
}

/* ---------- pasted conversations ---------- */
$('saveThreadBtn').onclick = async () => {
  const person = $('threadPerson').value.trim();
  const text = $('threadText').value.trim();
  if (!person || !text) { alert('Add who it is with, and paste the messages.'); return; }
  const { error } = await sb.from('communications').insert({
    user_id: user.id, person, source: $('threadSource').value, raw_text: text
  });
  if (error) { alert('Could not save the conversation.'); return; }
  $('threadPerson').value = '';
  $('threadText').value = '';
  loadThreads();
};

async function loadThreads() {
  const list = $('threadList');
  const { data, error } = await sb.from('communications')
    .select('id,person,source,raw_text,created_at').order('created_at', { ascending: false });
  list.innerHTML = '';
  if (error) { list.append(el('div', 'soon', 'Could not load your conversations.')); return; }
  data.forEach((t) => {
    const d = el('details', 'thread');
    d.append(el('summary', '', t.person + ' (' + t.source + '), saved ' + new Date(t.created_at).toLocaleDateString()));
    d.append(el('pre', '', t.raw_text));
    list.append(d);
  });
}

/* ---------- load each tab when opened ---------- */
document.querySelectorAll('nav button').forEach((b) => {
  b.addEventListener('click', () => {
    if (!user) return;
    if (b.dataset.tab === 'chronology') loadEntries();
    if (b.dataset.tab === 'evidence') { loadEntryOptions(); loadFiles(); loadThreads(); }
  });
});
$('entryDate').value = localToday();
