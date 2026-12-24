/* Plan tab: a view of the goals, documents and facts the coach has saved.
   Uses sb, user, $ from app.js and el from day2.js. */

async function loadPlan() {
  const [pr, gr, dr] = await Promise.all([
    sb.from('profiles').select('name,data').eq('id', user.id),
    sb.from('goals').select('id,title,next_action,status').order('created_at', { ascending: true }),
    sb.from('documents').select('id,title,body,updated_at').order('updated_at', { ascending: false })
  ]);
  const profile = (pr.data && pr.data[0]) || {};
  const facts = { ...(profile.data || {}) };
  const northStar = facts.north_star;
  delete facts.north_star;
  if (profile.name) facts.name = profile.name;

  // where you are heading
  const ns = $('northStar');
  ns.innerHTML = '';
  ns.append(northStar
    ? el('div', 'entry', northStar)
    : el('div', 'soon', 'Not set yet. Tell the coach what you want in the end, in your own words.'));

  // goals
  const gl = $('goalList');
  gl.innerHTML = '';
  const goals = gr.data || [];
  if (!goals.length) gl.append(el('div', 'soon', 'No goals yet. Ask the coach to help you set one or two.'));
  goals.forEach((g) => {
    const card = el('div', 'entry');
    const top = el('div', 'goal-top');
    top.append(el('span', 'goal-title', g.title), el('span', 'status ' + g.status, g.status === 'done' ? 'Done' : 'Active'));
    card.append(top);
    if (g.next_action) card.append(el('div', 'meta', 'Next step: ' + g.next_action));
    gl.append(card);
  });

  // documents
  const dl = $('docList');
  dl.innerHTML = '';
  const docs = dr.data || [];
  if (!docs.length) dl.append(el('div', 'soon', 'None yet. The coach can guide you through short writing exercises, like describing your perfect day.'));
  docs.forEach((d) => {
    const det = el('details', 'thread');
    det.append(el('summary', '', d.title + ', ' + new Date(d.updated_at).toLocaleDateString()));
    det.append(el('pre', '', d.body));
    dl.append(det);
  });

  // what the coach knows
  const fl = $('factList');
  fl.innerHTML = '';
  const keys = Object.keys(facts);
  if (!keys.length) fl.append(el('div', 'soon', 'Nothing yet. The coach picks this up as you talk.'));
  keys.forEach((k) => {
    const row = el('div', 'fact');
    row.append(el('b', '', k.replace(/_/g, ' ')), el('span', '', String(facts[k])));
    fl.append(row);
  });
}

document.querySelectorAll('nav button').forEach((b) => {
  b.addEventListener('click', () => {
    if (user && b.dataset.tab === 'plan') loadPlan();
  });
});
