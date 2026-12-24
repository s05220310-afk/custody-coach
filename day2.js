/* Chronology and Evidence are views. Everything is added from the chat.
   Uses sb, user and $ from app.js, so app.js must load first. */

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const isImageName = (n) => /\.(jpe?g|png|gif|webp|bmp)$/i.test(n || '');
let oldestFirst = true;

async function signedUrls(paths) {
  const map = {};
  if (!paths.length) return map;
  const { data } = await sb.storage.from('evidence').createSignedUrls(paths, 3600);
  (data || []).forEach((d) => { if (d.signedUrl) map[d.path] = d.signedUrl; });
  return map;
}

function fileThumb(f, urls) {
  const url = urls[f.path];
  if (url && isImageName(f.filename)) {
    const img = el('img', 'thumb');
    img.src = url;
    img.alt = f.filename;
    img.title = f.filename;
    img.onclick = () => window.open(url, '_blank');
    img.onerror = () => img.replaceWith(fileChip(f, url));
    return img;
  }
  return fileChip(f, url);
}

function fileChip(f, url) {
  const c = el('span', 'file-chip', '\uD83D\uDCCE ' + f.filename);
  c.onclick = () => { if (url) window.open(url, '_blank'); };
  return c;
}

/* ---------- chronology: the story in date order ---------- */
async function loadEntries() {
  const list = $('entryList');
  const [er, fr] = await Promise.all([
    sb.from('entries').select('id,entry_date,body').order('entry_date', { ascending: oldestFirst }).order('id', { ascending: oldestFirst }),
    sb.from('files').select('id,entry_id,filename,path').not('entry_id', 'is', null)
  ]);
  list.innerHTML = '';
  if (er.error) { list.append(el('div', 'soon', 'Could not load your chronology.')); return; }
  if (!er.data.length) {
    list.append(el('div', 'soon', 'Nothing here yet. Tell the coach what happened and it will be added.'));
    return;
  }
  const files = fr.data || [];
  const urls = await signedUrls(files.map((f) => f.path));
  let lastDate = null;
  er.data.forEach((row) => {
    if (row.entry_date !== lastDate) {
      lastDate = row.entry_date;
      const d = new Date(row.entry_date + 'T00:00:00');
      list.append(el('div', 'day-head',
        d.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })));
    }
    const card = el('div', 'entry');
    const body = el('div', 'entry-body', row.body);
    card.append(body);
    const mine = files.filter((f) => f.entry_id === row.id);
    if (mine.length) {
      const t = el('div', 'thumbs');
      mine.forEach((f) => t.append(fileThumb(f, urls)));
      card.append(t);
    }
    const edit = el('button', 'link noprint', 'Edit');
    edit.onclick = () => startEdit(body, edit, row);
    card.append(edit);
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

$('orderBtn').onclick = () => {
  oldestFirst = !oldestFirst;
  $('orderBtn').textContent = oldestFirst ? 'Newest first' : 'Oldest first';
  loadEntries();
};

$('printBtn').onclick = () => {
  $('printTitle').textContent = 'Chronology for ' + user.email + ', printed ' + new Date().toLocaleDateString();
  window.print();
};

/* ---------- evidence: a place to see what is stored ---------- */
async function loadFiles() {
  const list = $('fileList');
  const { data, error } = await sb.from('files')
    .select('id,path,filename,sha256,description,created_at')
    .order('created_at', { ascending: false });
  list.innerHTML = '';
  if (error) { list.append(el('div', 'soon', 'Could not load your files.')); return; }
  if (!data.length) { list.append(el('div', 'soon', 'No files yet. Send a photo, screenshot or document to the coach.')); return; }
  const urls = await signedUrls(data.map((f) => f.path));
  const grid = el('div', 'file-grid');
  data.forEach((f) => {
    const card = el('div', 'file');
    const t = el('div', 'thumbs');
    t.append(fileThumb(f, urls));
    card.append(t);
    card.append(el('strong', '', f.filename));
    if (f.description) card.append(el('div', '', f.description));
    const meta = el('div', 'meta', 'Stored ' + new Date(f.created_at).toLocaleString() + ' | SHA-256 ' + f.sha256.slice(0, 16) + '...');
    meta.title = f.sha256;
    card.append(meta);
    grid.append(card);
  });
  list.append(grid);
}

async function loadThreads() {
  const list = $('threadList');
  const { data, error } = await sb.from('communications')
    .select('id,person,source,raw_text,created_at').order('created_at', { ascending: false });
  list.innerHTML = '';
  if (error) { list.append(el('div', 'soon', 'Could not load your conversations.')); return; }
  if (!data.length) { list.append(el('div', 'soon', 'None yet. Paste a conversation into the chat and the coach will save it.')); return; }
  data.forEach((t) => {
    const d = el('details', 'thread');
    d.append(el('summary', '', t.person + ' (' + t.source + '), saved ' + new Date(t.created_at).toLocaleDateString()));
    d.append(el('pre', '', t.raw_text));
    list.append(d);
  });
}

/* ---------- refresh each tab when it is opened ---------- */
document.querySelectorAll('nav button').forEach((b) => {
  b.addEventListener('click', () => {
    if (!user) return;
    if (b.dataset.tab === 'chronology') loadEntries();
    if (b.dataset.tab === 'evidence') { loadFiles(); loadThreads(); }
  });
});
