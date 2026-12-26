// Keeps the subscriptions table in step with Stripe, and answers "has this user paid?"
const service = (env) => ({ apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY, 'Content-Type': 'application/json' });

async function stripeGet(env, path) {
  const res = await fetch('https://api.stripe.com/v1/' + path, {
    headers: { Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY, 'Stripe-Version': '2025-08-27.basil' }
  });
  if (!res.ok) throw new Error('stripe read failed');
  return res.json();
}

// always reads the latest state from Stripe, so late or repeated webhooks do no harm
export async function syncCustomer(env, customerId) {
  const customer = await stripeGet(env, 'customers/' + encodeURIComponent(customerId));
  if (!customer.email) return;
  const list = await stripeGet(env, 'subscriptions?status=all&limit=20&expand[]=data.latest_invoice&customer=' + encodeURIComponent(customerId));
  for (const s of list.data) {
    const found = await fetch(env.SUPABASE_URL + '/rest/v1/subscriptions?select=access&id=eq.' + s.id, { headers: service(env) });
    if (!found.ok) throw new Error('database read failed');
    const had = !!((await found.json())[0] || {}).access;
    const paid = !!s.latest_invoice && s.latest_invoice.status === 'paid';
    // a 1-week plan shows "trialing" even before the card succeeds, so it also needs a paid invoice
    const access = s.status === 'active' || (s.status === 'trialing' && paid) || (s.status === 'past_due' && had);
    const end = s.items.data[0] && s.items.data[0].current_period_end;
    const saved = await fetch(env.SUPABASE_URL + '/rest/v1/subscriptions?on_conflict=id', {
      method: 'POST',
      headers: { ...service(env), Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify({
        id: s.id, customer_id: customerId, email: customer.email.toLowerCase(), plan: s.metadata.plan || null,
        status: s.status, access, current_period_end: end ? new Date(end * 1000).toISOString() : null,
        updated_at: new Date().toISOString()
      })
    });
    if (!saved.ok) throw new Error('database write failed');
  }
}

// uses the user's own token: database rules only show them their own rows
export async function hasAccess(env, sbHeaders) {
  const res = await fetch(env.SUPABASE_URL + '/rest/v1/subscriptions?select=id&access=is.true&limit=1', { headers: sbHeaders });
  if (res.ok) return (await res.json()).length > 0;
  // the paywall switches on once the table exists
  const err = await res.json().catch(() => ({}));
  return err.code === 'PGRST205' || err.code === '42P01';
}
