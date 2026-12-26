// Stripe calls this when someone pays, renews, fails a payment or cancels.
import { syncCustomer } from '../lib/subscription.js';

async function signed(body, header, secret) {
  const parts = header.split(',').map((p) => p.split('='));
  const t = (parts.find((p) => p[0] === 't') || [])[1];
  if (!t || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(t + '.' + body));
  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return parts.some((p) => p[0] === 'v1' && p[1] === hex);
}

export async function onRequestPost({ request, env }) {
  if (!env.STRIPE_WEBHOOK_SECRET) return new Response('not configured', { status: 500 });
  const body = await request.text();
  if (!(await signed(body, request.headers.get('Stripe-Signature') || '', env.STRIPE_WEBHOOK_SECRET))) {
    return new Response('bad signature', { status: 400 });
  }
  try {
    const object = JSON.parse(body).data.object;
    if (object.customer) await syncCustomer(env, object.customer);
    return new Response('ok');
  } catch (e) {
    console.log('webhook error', e.message);
    return new Response('try again', { status: 500 }); // Stripe retries
  }
}
