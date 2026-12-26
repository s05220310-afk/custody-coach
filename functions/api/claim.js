// After payment: proves the payment with Stripe, then creates the buyer's login. The email comes from Stripe, never the browser.
import { syncCustomer } from '../lib/subscription.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export async function onRequestPost({ request, env }) {
  try {
    const d = JSON.parse(await request.text());
    const m = /^(pi_[A-Za-z0-9]+)_secret_[A-Za-z0-9]+$/.exec(d.secret || '');
    if (!m) return json({ error: 'bad link' }, 400);

    const res = await fetch('https://api.stripe.com/v1/payment_intents/' + m[1] + '?expand[]=customer', {
      headers: { Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY, 'Stripe-Version': '2025-08-27.basil' }
    });
    const pi = await res.json();
    if (!res.ok || pi.client_secret !== d.secret || pi.status !== 'succeeded' || !pi.customer || !pi.customer.email) {
      return json({ error: 'payment not found' }, 403);
    }
    const email = pi.customer.email;
    // record the plan now, so they are not waiting on the webhook
    await syncCustomer(env, pi.customer.id).catch((e) => console.log('sync failed', e.message));
    if (d.password === undefined) return json({ email });
    if (String(d.password).length < 6) return json({ error: 'short password' }, 400);

    const made = await fetch(env.SUPABASE_URL + '/auth/v1/admin/users', {
      method: 'POST',
      headers: {
        apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        Authorization: 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ email, password: String(d.password), email_confirm: true })
    });
    if (made.ok) return json({ email });
    const out = await made.json().catch(() => ({}));
    // an existing account keeps its password: they log in as usual
    if (out.error_code === 'email_exists') return json({ email, exists: true });
    return json({ error: out.msg || 'could not create account' }, 502);
  } catch (e) {
    return json({ error: 'something went wrong' }, 500);
  }
}
