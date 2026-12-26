// Opens Stripe's customer portal for the logged-in user, to cancel or change card.
export async function onRequestPost({ request, env }) {
  try {
    const token = (request.headers.get('Authorization') || '').replace('Bearer ', '');
    if (!token) return new Response('Unauthorized', { status: 401 });
    // the user's own token: database rules only return their own rows
    const found = await fetch(env.SUPABASE_URL + '/rest/v1/subscriptions?select=customer_id&order=access.desc,updated_at.desc&limit=1', {
      headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + token }
    });
    if (!found.ok) return new Response('Unauthorized', { status: 401 });
    const row = (await found.json())[0];
    if (!row) return Response.json({ error: 'no subscription' }, { status: 404 });

    const res = await fetch('https://api.stripe.com/v1/billing_portal/sessions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ customer: row.customer_id, return_url: new URL(request.url).origin + '/' }).toString()
    });
    const out = await res.json();
    if (!res.ok) {
      console.log('portal error', out.error && out.error.message);
      return Response.json({ error: 'portal failed' }, { status: 502 });
    }
    return Response.json({ url: out.url });
  } catch (e) {
    return Response.json({ error: 'portal failed' }, { status: 500 });
  }
}
