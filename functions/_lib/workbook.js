// EV Road Trip Workbook ($24): paid-session checks, the single-use credit code,
// and the delivery email. The files themselves stay in R2 (binding WORKBOOK_BUCKET).
import { sendMail } from './fastmail.js';
import { esc } from '../../src/lib/render-guide.js';
import { stripeForm } from './stripe-api.js';

export const WORKBOOK_CENTS = 2400;
export const CREDIT_SECONDS = 60 * 24 * 60 * 60;
export const WORKBOOK_FROM = 'support@evtripreports.com';
export const DOWNLOAD_ORIGIN = 'https://evtripreports.com';

// Public URL names. The R2 object keys are the filenames in private/workbook/.
// Replacing those objects (same keys) changes the download. The git copies are not served.
export const WORKBOOK_OBJECTS = {
  'workbook.pdf': {
    key: 'ev-road-trip-workbook.pdf',
    filename: 'EV-Road-Trip-Workbook.pdf',
    type: 'application/pdf',
  },
  'calculator.xlsx': {
    key: 'ev-road-trip-calculator.xlsx',
    filename: 'EV-Road-Trip-Calculator.xlsx',
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  },
};

const PAYMENT_LINK = /^https:\/\/buy\.stripe\.com\/(?:test_)?[A-Za-z0-9]+$/;
const SESSION_ID = /^cs_[A-Za-z0-9_]{6,200}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function isSessionId(value) {
  return SESSION_ID.test(String(value || ''));
}

export function paymentUrlFromEnv(env) {
  const raw = String(env?.WORKBOOK_PAYMENT_LINK_URL || '').trim().replace(/\/+$/, '');
  return PAYMENT_LINK.test(raw) ? raw : null;
}

export function lineItemPrices(session) {
  const data = session?.line_items?.data;
  if (!Array.isArray(data)) return null;
  return data.map((item) => {
    const price = item?.price;
    if (typeof price === 'string') return price;
    return price?.id || '';
  });
}

// Paid, USD, and every line item is the workbook price. A missing line list is not a pass.
export function sessionIsPaidWorkbook(session, priceId) {
  if (!priceId || !session) return false;
  if (session.payment_status !== 'paid') return false;
  if (session.mode && session.mode !== 'payment') return false;
  if (String(session.currency || '').toLowerCase() !== 'usd') return false;
  const prices = lineItemPrices(session);
  if (!prices || !prices.length) return false;
  return prices.every((id) => id === priceId);
}

// Webhook hint only. Plan payments are $19, $39, or $79 and use other Payment Link ids,
// so they never enter this branch. A candidate is still checked against WORKBOOK_PRICE_ID
// before it is treated as a workbook.
export function looksLikeWorkbook(session, env) {
  if (!session || session.payment_status !== 'paid') return false;
  const priceId = env?.WORKBOOK_PRICE_ID;
  const prices = lineItemPrices(session);
  if (priceId && prices && prices.length && prices.every((id) => id === priceId)) return true;
  if (env?.WORKBOOK_PAYMENT_LINK_ID && session.payment_link && session.payment_link === env.WORKBOOK_PAYMENT_LINK_ID) return true;
  const usd = String(session.currency || '').toLowerCase() === 'usd';
  return usd && Number(session.amount_total) === WORKBOOK_CENTS;
}

export function checkoutEmail(session) {
  const email = String(session?.customer_details?.email || session?.customer_email || '').trim().toLowerCase();
  return EMAIL.test(email) ? email : '';
}

export function intentId(session) {
  const intent = session?.payment_intent;
  if (!intent) return null;
  const id = typeof intent === 'string' ? intent : intent.id;
  return typeof id === 'string' && id ? id.slice(0, 500) : null;
}

// 60 days from the Checkout Session's created time. That is when Stripe opened checkout.
export function creditExpiresAt(session, nowSec = Math.floor(Date.now() / 1000)) {
  const created = Number(session?.created);
  const start = Number.isFinite(created) && created > 1577836800 && created <= nowSec + 86400 ? created : nowSec;
  return start + CREDIT_SECONDS;
}

export function formatCreditDate(unix) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(Number(unix) * 1000));
}

// Same session starts from the same code. A clash retries with randomCreditCode.
export async function creditCodeFor(sessionId) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`evtripreports-workbook:${sessionId}`));
  return codeFromBytes(new Uint8Array(digest));
}

export function randomCreditCode() {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return codeFromBytes(bytes);
}

function codeFromBytes(bytes) {
  let out = 'WB-';
  for (let i = 0; i < 10; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

function permissionError(message) {
  const err = new Error(message);
  err.permission = true;
  return err;
}

export function downloadPageUrl(sessionId) {
  return `${DOWNLOAD_ORIGIN}/workbook/download/?session_id=${encodeURIComponent(sessionId)}`;
}

// Stripe's after-payment URL uses the trailing slash. A slashless visit keeps the query and follows it.
export function downloadSlashRedirect(request) {
  let url;
  try { url = new URL(request?.url || ''); } catch { return null; }
  if (url.pathname !== '/workbook/download') return null;
  url.pathname = '/workbook/download/';
  return Response.redirect(url.toString(), 308);
}

export function filePath(sessionId, name) {
  return `/workbook/file/${name}?session_id=${encodeURIComponent(sessionId)}`;
}

export function workbookDeliveryEmail({ downloadLink, code }) {
  return {
    subject: 'Your EV Road Trip Workbook',
    text: [
      'Thanks for buying the EV Road Trip Workbook.',
      '',
      `Your download page: ${downloadLink}`,
      '',
      'It has both files:',
      '- Workbook (fillable PDF)',
      '- Charging cost calculator (spreadsheet)',
      '',
      'Start with the rules of thumb on page 2, then fill in the trip overview. Work the route one leg at a time and pick a backup for each stop.',
      '',
      'One reminder: any price you write down is a dated check. Confirm prices and stall status in the network app before you go.',
      '',
      'If you would rather we plan it, your $24 counts toward a Detailed or Multi-Day Plan bought within 60 days of your workbook purchase date. Enter this code at checkout. It works once, and it is also on your download page.',
      `Your code: ${code}`,
      'evtripreports.com/plans/',
      '',
      'Safe travels,',
      'EV Trip Reports',
    ].join('\n'),
  };
}

export function workbookOwnerText({ amountCents, email, code, downloadLink, buyerEmailed }) {
  const amount = Number(amountCents);
  const dollars = Number.isFinite(amount) ? `$${(amount / 100).toFixed(2)}` : 'unknown';
  return [
    'Workbook payment received.',
    `Amount: ${dollars}`,
    `Checkout email: ${email || 'not given'}`,
    `Credit code: ${code}`,
    `Download page: ${downloadLink}`,
    buyerEmailed
      ? 'Delivery email sent to the checkout address.'
      : 'No checkout email was on the payment, so the delivery email was not sent.',
  ].join('\n');
}

export async function retrieveCheckoutSession(env, sessionId, { fetchImpl } = {}) {
  if (!isSessionId(sessionId) || !env?.STRIPE_SECRET_KEY) return { error: 'not-found' };
  const form = new URLSearchParams();
  // line_items.data[].price.id is included when line_items is expanded. The restricted key
  // cannot expand line_items.data.price, so that extra expand is not requested.
  form.append('expand[]', 'line_items');
  let res;
  try {
    res = await stripeForm({
      method: 'GET',
      path: `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
      form,
      secret: env.STRIPE_SECRET_KEY,
      fetchImpl,
    });
  } catch {
    return { error: 'unavailable' };
  }
  if (res.status === 401 || res.status === 403) {
    console.error(`Stripe denied Checkout Session read (${res.status}). STRIPE_SECRET_KEY needs Checkout Sessions read.`);
    return { error: 'forbidden' };
  }
  if (res.status >= 500 || res.status === 429) return { error: 'unavailable' };
  if (!res.ok || !res.json?.id) return { error: 'not-found' };
  return { session: res.json };
}

function promotionCodeTaken(created) {
  const message = String(created.json?.error?.message || '');
  return created.json?.error?.code === 'resource_already_exists' || /already exists/i.test(message);
}

async function postPromotionCode(env, { code, expiresAt, sessionId, fetchImpl }) {
  const form = new URLSearchParams();
  form.set('coupon', env.WORKBOOK_COUPON_ID);
  form.set('code', code);
  form.set('max_redemptions', '1');
  form.set('expires_at', String(expiresAt));
  form.set('metadata[session_id]', sessionId);
  // No `customer` limit. Payment Links are guest checkout, and a customer lock would reject the code there.
  // The coupon already limits the $24 to the Detailed and Multi-day products.
  const created = await stripeForm({
    method: 'POST',
    path: '/v1/promotion_codes',
    form,
    secret: env.STRIPE_SECRET_KEY,
    fetchImpl,
  });
  if (created.status === 401 || created.status === 403) {
    console.error(`Stripe denied promotion code create (${created.status}). STRIPE_SECRET_KEY needs Promotion Codes write.`);
    throw permissionError(`Stripe promotion code permission denied (${created.status})`);
  }
  return created;
}

// The restricted key can create codes and cannot list them. A taken code is replaced, up to 3 creates.
async function createPromotionCode(env, { code, expiresAt, sessionId, fetchImpl }) {
  let next = code;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const created = await postPromotionCode(env, { code: next, expiresAt, sessionId, fetchImpl });
    if (created.ok && created.json?.code) {
      return { id: created.json.id || null, code: created.json.code, expires_at: created.json.expires_at || expiresAt };
    }
    if (!promotionCodeTaken(created)) throw new Error(`Stripe promotion code failed (${created.status})`);
    if (attempt === 3) throw new Error('Stripe promotion code collided on every try');
    next = randomCreditCode();
  }
  throw new Error('Stripe promotion code collided on every try');
}

const ORDER_SELECT = `SELECT session_id, promotion_code, promotion_code_id, expires_at, email, emailed_at FROM workbook_orders WHERE session_id = ?`;

export async function ensureWorkbookCredit(env, session, { fetchImpl } = {}) {
  const sessionId = String(session.id);
  const existing = await env.DB.prepare(ORDER_SELECT).bind(sessionId).first();
  if (existing?.promotion_code) return existing;
  if (!env.WORKBOOK_COUPON_ID) throw new Error('WORKBOOK_COUPON_ID is not set');
  if (!env.STRIPE_SECRET_KEY) throw new Error('Stripe secret key is not set');

  const code = await creditCodeFor(sessionId);
  const expiresAt = creditExpiresAt(session);
  const promo = await createPromotionCode(env, { code, expiresAt, sessionId, fetchImpl });
  const email = checkoutEmail(session) || null;
  const written = await env.DB.prepare(
    `INSERT OR IGNORE INTO workbook_orders
     (session_id, created_at, email, amount_total, currency, payment_intent, promotion_code, promotion_code_id, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    sessionId,
    new Date().toISOString(),
    email,
    Number.isFinite(Number(session.amount_total)) ? Number(session.amount_total) : null,
    session.currency ? String(session.currency).slice(0, 10) : null,
    intentId(session),
    promo.code,
    promo.id,
    promo.expires_at,
  ).run();
  if (written?.meta?.changes === 1) {
    return {
      session_id: sessionId,
      promotion_code: promo.code,
      promotion_code_id: promo.id,
      expires_at: promo.expires_at,
      email,
      emailed_at: null,
    };
  }
  const again = await env.DB.prepare(ORDER_SELECT).bind(sessionId).first();
  if (again?.promotion_code) return again;
  throw new Error('workbook order was not stored');
}

export async function sendWorkbookEmails(env, order, session) {
  if (!env.FASTMAIL_TOKEN || !env.DB) return { emailed: false };
  const claimedAt = new Date().toISOString();
  const claim = await env.DB.prepare(
    `UPDATE workbook_orders SET emailed_at = ? WHERE session_id = ? AND emailed_at IS NULL`
  ).bind(claimedAt, order.session_id).run();
  if (claim?.meta?.changes !== 1) return { emailed: false };
  const downloadLink = downloadPageUrl(order.session_id);
  const email = order.email || checkoutEmail(session);
  try {
    if (email) {
      const delivery = workbookDeliveryEmail({ downloadLink, code: order.promotion_code });
      await sendMail({
        token: env.FASTMAIL_TOKEN,
        from: WORKBOOK_FROM,
        to: email,
        subject: delivery.subject,
        text: delivery.text,
        requireFrom: true,
      });
    }
    const ownerTo = env.NOTIFY_TO || 'admin@evtripreports.com';
    await sendMail({
      token: env.FASTMAIL_TOKEN,
      from: env.NOTIFY_FROM || ownerTo,
      to: ownerTo,
      subject: 'Paid: workbook',
      text: workbookOwnerText({
        amountCents: session.amount_total,
        email,
        code: order.promotion_code,
        downloadLink,
        buyerEmailed: Boolean(email),
      }),
    });
  } catch (e) {
    try {
      await env.DB.prepare(
        `UPDATE workbook_orders SET emailed_at = NULL WHERE session_id = ? AND emailed_at = ?`
      ).bind(order.session_id, claimedAt).run();
    } catch (clearErr) {
      console.error('workbook email claim clear failed', clearErr.message);
    }
    throw e;
  }
  return { emailed: true };
}

// Returns { pending: true } when a $24-shaped payment cannot be verified yet (Stripe should retry).
// { handled: false } means it is not the workbook, and the plan path should run.
export async function fulfillWorkbook(env, session, { fetchImpl } = {}) {
  if (!env?.STRIPE_SECRET_KEY || !env?.WORKBOOK_PRICE_ID) return { pending: true };
  let full = session;
  if (!lineItemPrices(session)) {
    const loaded = await retrieveCheckoutSession(env, session?.id, { fetchImpl });
    if (loaded.error) return { pending: true };
    full = loaded.session;
  }
  if (!sessionIsPaidWorkbook(full, env.WORKBOOK_PRICE_ID)) return { handled: false };
  if (!env.DB || !env.WORKBOOK_COUPON_ID) return { pending: true };
  const order = await ensureWorkbookCredit(env, full, { fetchImpl });
  await sendWorkbookEmails(env, order, full);
  return { handled: true, order };
}

export async function requirePaidWorkbook(env, sessionId, { fetchImpl } = {}) {
  if (!isSessionId(sessionId)) return { status: 404, message: 'This link does not match a paid workbook order.' };
  if (!env?.STRIPE_SECRET_KEY || !env?.WORKBOOK_PRICE_ID) return { status: 503, message: 'Workbook downloads are not open yet.' };
  const loaded = await retrieveCheckoutSession(env, sessionId, { fetchImpl });
  if (loaded.error === 'forbidden') return { status: 503, message: 'Downloads temporarily unavailable.' };
  if (loaded.error === 'unavailable') return { status: 503, message: 'We could not confirm this payment yet. Reload this page in a minute.' };
  if (!loaded.session || !sessionIsPaidWorkbook(loaded.session, env.WORKBOOK_PRICE_ID)) {
    return { status: 404, message: 'This link does not match a paid workbook order.' };
  }
  return { status: 200, session: loaded.session };
}

export function downloadMain({ pdfHref, sheetHref, code, expiresLabel }) {
  const codeBlock = code
    ? `<p class="code-plate">${esc(code)}</p><p>If you would rather we plan it, your $24 counts toward a Detailed or Multi-Day Plan bought within 60 days of your workbook purchase date. Enter this code at checkout. It works once${expiresLabel ? `, through ${esc(expiresLabel)}` : ''}.</p><p><a href="/plans/">evtripreports.com/plans/</a></p>`
    : '<p>Your credit code is not ready yet. Reload this page in a few minutes.</p>';
  return `<section class="band band--tight"><div class="wrap prose"><h1 class="h1">Your EV Road Trip Workbook</h1><p class="lede">Thanks for buying the EV Road Trip Workbook.</p><h2>Your Files</h2><div class="btnrow"><a class="pill" href="${esc(pdfHref)}">Workbook (fillable PDF)</a><a class="pill pill--ghost" href="${esc(sheetHref)}">Charging cost calculator (spreadsheet)</a></div><p>Start with the rules of thumb on page 2, then fill in the trip overview. Work the route one leg at a time and pick a backup for each stop.</p><p>One reminder: any price you write down is a dated check. Confirm prices and stall status in the network app before you go.</p><h2>Your Code</h2>${codeBlock}</div></section>`;
}

export function downloadErrorMain(message) {
  return `<section class="band band--tight"><div class="wrap prose"><h1 class="h1">EV Road Trip Workbook</h1><p>${esc(message)}</p><p><a class="text-link" href="/plans/#plan-it-yourself">Back to the Workbook</a></p></div></section>`;
}
