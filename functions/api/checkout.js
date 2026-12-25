// Creates an unpaid Stripe subscription; the funnel's card fields confirm it. Prices are set here, never by the browser.
const ALLOWED = /^https:\/\/(custody-coach-funnel\.[a-z0-9-]+\.workers\.dev|(www\.)?custodycoach\.com)$/;
// amounts in US cents: first payment (normal, with extra 10%), then the renewal
const PLANS = {
  w1: { name: 'Custody Coach, 1-week plan', first: [693, 554], renew: 3999, weeks: 4 },
  w4: { name: 'Custody Coach, 4-week plan', first: [1999, 1599], renew: 3999, weeks: 4 },
  w12: { name: 'Custody Coach, 12-week plan', first: [3999, 3199], renew: 7999, weeks: 12 }
};

function reply(origin, body, status = 200) {
  const headers = { 'Content-Type': 'application/json', Vary: 'Origin' };
  if (ALLOWED.test(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type';
  }
  return new Response(body ? JSON.stringify(body) : null, { status, headers });
}

function stripe(env, path, params) {
  return fetch('https://api.stripe.com/v1/' + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY, 'Content-Type': 'application/x-www-form-urlencoded', 'Stripe-Version': '2025-08-27.basil' },
    body: new URLSearchParams(params).toString()
  });
}

// for things with fixed ids: fine if Stripe already has them
async function ensure(env, path, params) {
  const res = await stripe(env, path, params);
  if (res.ok) return;
  const out = await res.json();
  if (!out.error || out.error.code !== 'resource_already_exists') throw new Error('stripe setup');
}

export async function onRequestOptions({ request }) {
  return reply(request.headers.get('Origin') || '', null, 204);
}

export async function onRequestPost({ request, env }) {
  const origin = request.headers.get('Origin') || '';
  if (!ALLOWED.test(origin)) return reply(origin, { error: 'forbidden' }, 403);
  // test keys only until the webhook exists, so nobody pays without getting an account
  if (!/^(sk|rk)_test_/.test(env.STRIPE_SECRET_KEY || '')) return reply(origin, { error: 'test key missing' }, 500);
  try {
    const d = JSON.parse(await request.text());
    if (!Object.hasOwn(PLANS, d.plan)) return reply(origin, { error: 'bad plan' }, 400);
    const plan = PLANS[d.plan];
    const discount = d.discount === 10 ? 10 : 0;
    const first = plan.first[discount ? 1 : 0];
    if (!/^[0-9a-f-]{36}$/i.test(d.lead || '')) return reply(origin, { error: 'no lead' }, 400);

    // the buyer's email comes from their saved survey
    const found = await fetch(env.SUPABASE_URL + '/rest/v1/leads?select=email,first_name&id=eq.' + d.lead, {
      headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY }
    });
    const lead = found.ok ? (await found.json())[0] : null;
    if (!lead) return reply(origin, { error: 'no lead' }, 400);

    const made = await stripe(env, 'customers', { email: lead.email, name: lead.first_name || '', 'metadata[lead_id]': d.lead });
    const customer = await made.json();
    if (!made.ok) return reply(origin, { error: 'customer failed' }, 502);

    const product = 'cc_' + d.plan;
    await ensure(env, 'products', { id: product, name: plan.name });
    const params = {
      customer: customer.id,
      payment_behavior: 'default_incomplete',
      'payment_settings[save_default_payment_method]': 'on_subscription',
      'payment_settings[payment_method_types][0]': 'card',
      'metadata[plan]': d.plan,
      'metadata[lead_id]': d.lead,
      'items[0][price_data][currency]': 'usd',
      'items[0][price_data][product]': product,
      'items[0][price_data][unit_amount]': String(plan.renew),
      'items[0][price_data][recurring][interval]': 'week',
      'items[0][price_data][recurring][interval_count]': String(plan.weeks),
      'expand[0]': 'latest_invoice.confirmation_secret'
    };
    if (d.plan === 'w1') {
      // paid intro week now, renewal price starts after 7 days
      params.trial_period_days = '7';
      params['add_invoice_items[0][price_data][currency]'] = 'usd';
      params['add_invoice_items[0][price_data][product]'] = product;
      params['add_invoice_items[0][price_data][unit_amount]'] = String(first);
    } else {
      const coupon = 'cc_' + d.plan + '_' + discount;
      await ensure(env, 'coupons', {
        id: coupon, duration: 'once', currency: 'usd', amount_off: String(plan.renew - first), name: 'Introductory discount'
      });
      params['discounts[0][coupon]'] = coupon;
    }

    const res = await stripe(env, 'subscriptions', params);
    const out = await res.json();
    const secret = res.ok && out.latest_invoice && out.latest_invoice.confirmation_secret;
    if (!secret) {
      console.log('stripe error', out.error && out.error.message);
      return reply(origin, { error: (out.error && out.error.message) || 'checkout failed' }, 502);
    }
    return reply(origin, { clientSecret: secret.client_secret });
  } catch (e) {
    return reply(origin, { error: 'checkout failed' }, 500);
  }
}
