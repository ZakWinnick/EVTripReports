// Stripe API calls for the workbook only. The plan webhook does not use this.
// Stripe-Version is pinned so promotion codes keep the `coupon` field.
// Newer account default versions renamed that field, and a pin on the request avoids that.
export const STRIPE_API_VERSION = '2024-06-20';

export async function stripeForm({ method = 'GET', path, form, secret, fetchImpl = fetch }) {
  if (!secret) throw new Error('Stripe secret key is not set');
  const url = new URL(`https://api.stripe.com${path}`);
  const headers = {
    authorization: `Bearer ${secret}`,
    'Stripe-Version': STRIPE_API_VERSION,
  };
  let body;
  if (method === 'GET') {
    if (form) {
      for (const [key, value] of form.entries()) url.searchParams.append(key, value);
    }
  } else {
    body = form;
    headers['content-type'] = 'application/x-www-form-urlencoded';
  }
  const res = await fetchImpl(url, { method, headers, body });
  const text = await res.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch { json = {}; }
  return { ok: res.ok, status: res.status, json };
}
