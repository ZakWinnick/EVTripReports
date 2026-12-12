// GET /api/workbook
// Returns the public Payment Link when WORKBOOK_PAYMENT_LINK_URL is a buy.stripe.com URL.
// Until that variable is set, paymentUrl is null and the plans page keeps the button hidden.
import { paymentUrlFromEnv } from '../_lib/workbook.js';
import { applySecurityHeaders } from '../../src/lib/security-headers.js';

export async function onRequestGet({ env }) {
  return new Response(JSON.stringify({ paymentUrl: paymentUrlFromEnv(env) }), {
    status: 200,
    headers: applySecurityHeaders({ 'content-type': 'application/json', 'cache-control': 'no-store' }),
  });
}
