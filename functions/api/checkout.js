// Creates a Stripe Checkout session. Prices are set here, never by the browser.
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
    headers: { Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString()
  });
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
    const lead = /^[0-9a-f-]{36}$/i.test(d.lead || '') ? d.lead : '';

    const params = {
      mode: 'subscription',
      success_url: origin + '/plan?checkout=success',
      cancel_url: origin + '/plan?checkout=cancelled',
      'metadata[plan]': d.plan,
      'metadata[lead_id]': lead,
      'subscription_data[metadata][plan]': d.plan,
      'subscription_data[metadata][lead_id]': lead,
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][unit_amount]': String(plan.renew),
      'line_items[0][price_data][product_data][name]': plan.name,
      'line_items[0][price_data][recurring][interval]': 'week',
      'line_items[0][price_data][recurring][interval_count]': String(plan.weeks)
    };
    if (lead) params.client_reference_id = lead;

    if (d.plan === 'w1') {
      // paid intro week now, renewal price starts after 7 days
      params['subscription_data[trial_period_days]'] = '7';
      params['line_items[1][quantity]'] = '1';
      params['line_items[1][price_data][currency]'] = 'usd';
      params['line_items[1][price_data][unit_amount]'] = String(first);
      params['line_items[1][price_data][product_data][name]'] = 'First week';
    } else {
      const id = 'cc_' + d.plan + '_' + discount;
      const made = await stripe(env, 'coupons', {
        id, duration: 'once', currency: 'usd', amount_off: String(plan.renew - first), name: 'Introductory discount'
      });
      if (!made.ok) {
        const err = await made.json();
        if (!err.error || err.error.code !== 'resource_already_exists') return reply(origin, { error: 'coupon failed' }, 502);
      }
      params['discounts[0][coupon]'] = id;
    }

    const res = await stripe(env, 'checkout/sessions', params);
    const out = await res.json();
    if (!res.ok) {
      console.log('stripe error', out.error && out.error.message);
      return reply(origin, { error: (out.error && out.error.message) || 'checkout failed' }, 502);
    }
    return reply(origin, { url: out.url });
  } catch (e) {
    return reply(origin, { error: 'bad request' }, 400);
  }
}
