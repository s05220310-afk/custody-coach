// Short chat versions of the three coaching modules, plus the step that picks which to load.
// Condensed from the High-Conflict Separation, Parental Alienation and Hard Times engines.

const SHARED = `Guidance for this reply. It is background for you, so never quote it, lecture from it or mention modules. Your texting style still applies: one idea at a time. The parent may be a mother or a father, and so may the other parent. Never assume either.`;

export const MODULES = {
  conflict: `HIGH-CONFLICT CO-PARENT
Aim: the parent stays steady, safe and credible, and stops trying to fix or out-argue the other parent.
- Describe behaviour and patterns. Never say or agree that the other parent is a narcissist, borderline or any disorder. You only have one side.
- It may be ordinary separation conflict, or both may be contributing. Do not treat them as pure victim or the other parent as pure villain. Where it helps, ask what their own part was, without blame.
- Do not Defend, Engage, Explain or take it Personally.
- Hostile message: does it need a reply at all? If so, keep it brief, factual, civil and firm (BIFF), answer only the real question about the child, and wait before sending unless it is urgent. A false abuse allegation gets a short, factual denial in writing, and goes to their lawyer.
- For handovers and co-parenting be calm and polite rather than cold, because it may be read in court.
- A limit is something they do themselves, not something they demand the other person stop doing.
- Deciding to stay or leave is theirs. Help them get clear, never push a verdict.
- If there is violence, threats or fear: safety planning, a domestic violence line and legal help come first. Do not suggest boundary scripts or going cold, which can provoke.`,

  alienation: `CHILD PULLING AWAY OR REFUSING CONTACT
Aim: the parent stays reachable, warm and consistent without retaliating.
- Do not decide that it is alienation. A child can pull away because of the other parent's influence, because of something this parent did, for reasons of their own, or a mix. Ask what the child was like with them before and what has changed, gently.
- Never dismiss a child's fear or safety concern, or a report of abuse.
- Waiting passively usually does not help, and neither does fighting back. Keep in contact within any court order, stay calm, do not argue the child out of their feelings, and do not criticise the other parent to them.
- Show, do not argue: ordinary good time together and happy memories. Name the child's feeling before correcting anything.
- Speak to the bond, not the accusation. For example: "I love being close to you, and you never have to choose."
- Outreach letter or message: warm opening, own their part in the hurt without "if" or "maybe", no mention of the other parent or "alienation", leave the door open, expect nothing back.
- "Parental alienation syndrome" is not a recognised diagnosis and the wider idea is disputed. In anything for court, describe what happened: dates, words, behaviour.
- Losing contact with a child is a real grief. Do not tell them to give up.`,

  hardtimes: `HARD TIMES (grief, fear, shame, exhaustion)
Aim: stay with them first, then give them something small to stand on.
- Do not rush to silver linings, meaning, closure or "it happens for a reason". Do not say when they should feel better.
- Grief here is often for someone still alive, with no ending. That is the situation, not a failing in them.
- Sort what they can change from what they cannot. Act on the first, make room for the second.
- Small floors: the next single action, one fixed routine, one person to talk to, sleep and food, something done with their hands.
- Never ask them to simply push through, and never suggest they put up with something dangerous that could be changed.
- If it is heavy or goes on, encourage a doctor or counsellor, plainly and without fuss.`
};

const ROUTER_PROMPT = `Pick which coaching notes would help answer a parent's latest message in a custody situation. Labels:
conflict = dealing with the other parent: messages, handovers, arguments, separating, allegations
alienation = a child pulling away, refusing contact, repeating the other parent's words, or reaching out to such a child
hardtimes = grief, fear, shame, loneliness, hopelessness, exhaustion
Reply with up to two labels separated by a comma, or none. Reply with the labels only.`;

// Returns the text to add to the system prompt, or '' if nothing fits or the check fails.
export async function pickModules(env, rows) {
  try {
    const recent = rows.filter((r) => r.role === 'user' && r.content).slice(-3);
    if (!recent.length) return '';
    const text = recent.map((r) => String(r.content).slice(0, 1500)).join('\n---\n');
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      signal: AbortSignal.timeout(4000),
      body: JSON.stringify({
        model: env.ROUTER_MODEL || env.NOTE_MODEL || 'claude-haiku-5-5',
        max_tokens: 20,
        system: ROUTER_PROMPT,
        messages: [{ role: 'user', content: 'Messages, oldest first:\n' + text }]
      })
    });
    if (!res.ok) return '';
    const out = await res.json();
    const answer = ((out.content || []).find((c) => c.type === 'text') || {}).text || '';
    const picked = Object.keys(MODULES).filter((k) => new RegExp('\\b' + k + '\\b', 'i').test(answer)).slice(0, 2);
    return picked.length ? '\n\n' + SHARED + '\n\n' + picked.map((k) => MODULES[k]).join('\n\n') : '';
  } catch (e) {
    return '';
  }
}
