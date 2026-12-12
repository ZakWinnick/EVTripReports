import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { onRequestGet as paymentLink } from '../api/workbook.js';
import { onRequestGet as downloadPage } from '../workbook/download/[[path]].js';
import { onRequestGet as downloadFile } from '../workbook/file/[name].js';
import { PLAN_PRODUCTS } from './stripe.js';
import { STRIPE_API_VERSION } from './stripe-api.js';
import {
  WORKBOOK_OBJECTS,
  creditCodeFor,
  creditExpiresAt,
  downloadPageUrl,
  downloadSlashRedirect,
  ensureWorkbookCredit,
  formatCreditDate,
  looksLikeWorkbook,
  paymentUrlFromEnv,
  retrieveCheckoutSession,
  sessionIsPaidWorkbook,
  workbookDeliveryEmail,
} from './workbook.js';

const PRICE = 'price_workbook';
const SESSION = 'cs_live_workbook01';

function paidSession(extra = {}) {
  return {
    id: SESSION, payment_status: 'paid', currency: 'usd', mode: 'payment', amount_total: 2400, created: 1767225600,
    customer_details: { email: 'Buyer@Example.com' }, payment_intent: 'pi_wb',
    line_items: { data: [{ price: { id: PRICE } }] },
    ...extra,
  };
}

test('a session counts only when it is paid, in USD, and every line is the workbook price', () => {
  assert.equal(sessionIsPaidWorkbook(paidSession(), PRICE), true);
  assert.equal(sessionIsPaidWorkbook(paidSession({ line_items: { data: [{ price: PRICE }] } }), PRICE), true);
  assert.equal(sessionIsPaidWorkbook(paidSession({ payment_status: 'unpaid' }), PRICE), false);
  assert.equal(sessionIsPaidWorkbook(paidSession({ payment_status: 'no_payment_required' }), PRICE), false);
  assert.equal(sessionIsPaidWorkbook(paidSession({ currency: 'cad' }), PRICE), false);
  assert.equal(sessionIsPaidWorkbook(paidSession({ mode: 'subscription' }), PRICE), false);
  assert.equal(sessionIsPaidWorkbook(paidSession({ line_items: { data: [{ price: { id: 'price_other' } }] } }), PRICE), false);
  assert.equal(sessionIsPaidWorkbook(paidSession({ line_items: { data: [{ price: { id: PRICE } }, { price: { id: 'price_other' } }] } }), PRICE), false);
  assert.equal(sessionIsPaidWorkbook(paidSession({ line_items: { url: '/v1/checkout/sessions/cs_x/line_items' } }), PRICE), false);
  assert.equal(sessionIsPaidWorkbook(paidSession(), ''), false);
  assert.equal(sessionIsPaidWorkbook(null, PRICE), false);
});

test('plan payments are not workbook candidates, and a $24 payment or the workbook link is', () => {
  const env = { WORKBOOK_PRICE_ID: PRICE, WORKBOOK_PAYMENT_LINK_ID: 'plink_workbook' };
  assert.equal(looksLikeWorkbook({ payment_status: 'paid', amount_total: 3900, currency: 'usd', payment_link: 'plink_detailed' }, env), false);
  assert.equal(looksLikeWorkbook({ payment_status: 'paid', amount_total: 1900, currency: 'usd' }, env), false);
  assert.equal(looksLikeWorkbook({ payment_status: 'paid', amount_total: 7900, currency: 'usd' }, env), false);
  assert.equal(looksLikeWorkbook({ payment_status: 'unpaid', amount_total: 2400, currency: 'usd' }, env), false);
  assert.equal(looksLikeWorkbook({ payment_status: 'paid', amount_total: 2400, currency: 'usd' }, env), true);
  assert.equal(looksLikeWorkbook({ payment_status: 'paid', amount_total: 2600, currency: 'usd', payment_link: 'plink_workbook' }, env), true);
  assert.equal(looksLikeWorkbook(paidSession(), env), true);
  assert.deepEqual(
    [PLAN_PRODUCTS.detailed.product, PLAN_PRODUCTS.multiday.product],
    ['prod_VRTKwT45ec2cds', 'prod_VRTKV7soNwI7Fl'],
  );
  assert.equal(PLAN_PRODUCTS.route.product, 'prod_VRTK4ynaTyRcBt');
  assert.equal(STRIPE_API_VERSION, '2024-06-20');
});

test('the credit code is stable, and 60 days is measured from the checkout session', async () => {
  const code = await creditCodeFor(SESSION);
  assert.equal(await creditCodeFor(SESSION), code);
  assert.notEqual(await creditCodeFor('cs_live_otherwork1'), code);
  assert.match(code, /^WB-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{10}$/);
  const start = 1767225600;
  assert.equal(creditExpiresAt({ created: start }, start), start + 60 * 24 * 60 * 60);
  assert.equal(formatCreditDate(start + 60 * 24 * 60 * 60), 'March 1, 2026');
  assert.equal(downloadPageUrl(SESSION), 'https://evtripreports.com/workbook/download/?session_id=cs_live_workbook01');
});

test('the buy button URL is empty until it is a Stripe Payment Link', () => {
  assert.equal(paymentUrlFromEnv({}), null);
  assert.equal(paymentUrlFromEnv({ WORKBOOK_PAYMENT_LINK_URL: '' }), null);
  assert.equal(paymentUrlFromEnv({ WORKBOOK_PAYMENT_LINK_URL: 'https://example.com/pay' }), null);
  assert.equal(paymentUrlFromEnv({ WORKBOOK_PAYMENT_LINK_URL: 'https://buy.stripe.com/abc123?prefilled_email=a' }), null);
  assert.equal(paymentUrlFromEnv({ WORKBOOK_PAYMENT_LINK_URL: ' https://buy.stripe.com/test_Abc123/ ' }), 'https://buy.stripe.com/test_Abc123');
});

test('the delivery email uses the approved wording and the buyer placeholders', () => {
  const mail = workbookDeliveryEmail({ downloadLink: downloadPageUrl(SESSION), code: 'WB-ABCDEFGHJK' });
  assert.equal(mail.subject, 'Your EV Road Trip Workbook');
  assert.match(mail.text, /Your download page: https:\/\/evtripreports\.com\/workbook\/download\/\?session_id=cs_live_workbook01/);
  assert.match(mail.text, /Your code: WB-ABCDEFGHJK/);
  assert.match(mail.text, /Workbook \(fillable PDF\)/);
  assert.match(mail.text, /Charging cost calculator \(spreadsheet\)/);
  assert.equal(mail.text.includes('\u2014') || mail.text.includes('\u2013'), false);
  assert.equal(mail.text.split('\n').some((line) => line.startsWith('And ') || line.startsWith('and ')), false);
  assert.equal(mail.text.includes('Rangeway'), false);
});

test('a slashless download URL keeps the session and gains the trailing slash', async () => {
  const res = downloadSlashRedirect(new Request('https://evtripreports.com/workbook/download?session_id=cs_live_workbook01'));
  assert.equal(res.status, 308);
  assert.equal(res.headers.get('location'), 'https://evtripreports.com/workbook/download/?session_id=cs_live_workbook01');
  assert.equal(downloadSlashRedirect(new Request('https://evtripreports.com/workbook/download/?session_id=cs_live_workbook01')), null);
});

function orderDb() {
  const orders = [];
  return {
    orders,
    prepare(sql) {
      const text = sql.replace(/\s+/g, ' ').trim();
      let args = [];
      const api = {
        bind(...a) { args = a; return api; },
        async first() {
          if (text.startsWith('SELECT session_id, promotion_code')) return orders.find((o) => o.session_id === args[0]) || null;
          throw new Error(`unhandled first: ${text}`);
        },
        async run() {
          if (text.startsWith('INSERT OR IGNORE INTO workbook_orders')) {
            if (orders.some((o) => o.session_id === args[0])) return { meta: { changes: 0 } };
            orders.push({ session_id: args[0], promotion_code: args[6], promotion_code_id: args[7], expires_at: args[8], email: args[2], emailed_at: null });
            return { meta: { changes: 1 } };
          }
          throw new Error(`unhandled run: ${text}`);
        },
      };
      return api;
    },
  };
}

function stripeFetch({ status = 200, session = paidSession(), posts = [] } = {}) {
  return async (url, init = {}) => {
    const u = String(url);
    if (u.includes('/checkout/sessions/')) {
      if (status !== 200) return new Response('down', { status });
      return new Response(JSON.stringify(session), { status: 200 });
    }
    if (u.includes('/promotion_codes') && (init.method || 'GET') === 'POST') {
      posts.push(String(init.body));
      const code = new URLSearchParams(String(init.body)).get('code');
      if (posts.length > 1) {
        return new Response(JSON.stringify({ error: { code: 'resource_already_exists', message: 'already exists' } }), { status: 400 });
      }
      return new Response(JSON.stringify({ id: 'promo_1', code, expires_at: 1767225600 + 60 * 86400 }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${u}`);
  };
}

test('reloading the download page reuses one promotion code', async () => {
  const db = orderDb();
  const posts = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = stripeFetch({ posts });
  const env = { DB: db, STRIPE_SECRET_KEY: 'sk_test', WORKBOOK_PRICE_ID: PRICE, WORKBOOK_COUPON_ID: 'coupon_workbook' };
  const url = `https://evtripreports.com/workbook/download/?session_id=${SESSION}`;
  try {
    const first = await downloadPage({ request: new Request(url), env, params: {} });
    const second = await downloadPage({ request: new Request(url), env, params: {} });
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    const html = await second.text();
    assert.match(html, new RegExp(db.orders[0].promotion_code));
    assert.match(html, /Workbook \(fillable PDF\)/);
    assert.match(html, /Charging cost calculator \(spreadsheet\)/);
    assert.match(html, /through March 1, 2026/);
    assert.match(html, /noindex/);
    assert.equal(posts.length, 1);
    assert.equal(db.orders.length, 1);
    const unpaid = await downloadPage({
      request: new Request(url),
      env,
      params: {},
    });
    assert.equal(unpaid.status, 200);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('session read expands line items only and matches price.id', async () => {
  let seen = '';
  const loaded = await retrieveCheckoutSession({ STRIPE_SECRET_KEY: 'sk_test' }, SESSION, {
    fetchImpl: async (url) => {
      seen = String(url);
      return new Response(JSON.stringify(paidSession()), { status: 200 });
    },
  });
  assert.equal(sessionIsPaidWorkbook(loaded.session, PRICE), true);
  assert.match(seen, /expand(?:\[\]|%5B%5D)=line_items(?:&|$)/);
  assert.equal(seen.includes('line_items.data.price'), false);
});

test('a taken promotion code is replaced, and the list endpoint is not called', async () => {
  const db = orderDb();
  const posts = [];
  const methods = [];
  await ensureWorkbookCredit({ DB: db, STRIPE_SECRET_KEY: 'sk_test', WORKBOOK_COUPON_ID: 'workbook-credit' }, paidSession(), {
    fetchImpl: async (url, init = {}) => {
      const method = init.method || 'GET';
      methods.push(`${method} ${url}`);
      if (method !== 'POST') throw new Error(`list is not allowed: ${url}`);
      const code = new URLSearchParams(String(init.body)).get('code');
      posts.push(code);
      if (posts.length === 1) {
        return new Response(JSON.stringify({ error: { code: 'resource_already_exists', message: 'An active promotion code already exists.' } }), { status: 400 });
      }
      return new Response(JSON.stringify({ id: 'promo_2', code, expires_at: 1767225600 + 60 * 86400 }), { status: 200 });
    },
  });
  assert.equal(posts.length, 2);
  assert.notEqual(posts[0], posts[1]);
  assert.match(posts[1], /^WB-[A-Z2-9]{10}$/);
  assert.equal(db.orders[0].promotion_code, posts[1]);
  assert.equal(methods.some((line) => line.startsWith('GET')), false);
});

test('promotion code clashes stop after 3 creates', async () => {
  let n = 0;
  await assert.rejects(
    () => ensureWorkbookCredit({ DB: orderDb(), STRIPE_SECRET_KEY: 'sk_test', WORKBOOK_COUPON_ID: 'workbook-credit' }, paidSession(), {
      fetchImpl: async (_url, init = {}) => {
        if ((init.method || 'GET') !== 'POST') throw new Error('list is not allowed');
        n += 1;
        return new Response(JSON.stringify({ error: { code: 'resource_already_exists', message: 'already exists' } }), { status: 400 });
      },
    }),
    /collided on every try/,
  );
  assert.equal(n, 3);
});

test('a Stripe permission error is a 503, not a missing order', async () => {
  const logs = [];
  const realError = console.error;
  console.error = (...parts) => logs.push(parts.join(' '));
  const realFetch = globalThis.fetch;
  globalThis.fetch = stripeFetch({ status: 403 });
  const env = { STRIPE_SECRET_KEY: 'sk_test', WORKBOOK_PRICE_ID: PRICE, WORKBOOK_BUCKET: { async get() { throw new Error('bucket should not be read'); } } };
  try {
    const page = await downloadPage({ request: new Request(`https://evtripreports.com/workbook/download/?session_id=${SESSION}`), env, params: {} });
    const html = await page.text();
    assert.equal(page.status, 503);
    assert.match(html, /Downloads temporarily unavailable/);
    assert.equal(html.includes('does not match a paid workbook order'), false);
    const file = await downloadFile({
      request: new Request(`https://evtripreports.com/workbook/file/workbook.pdf?session_id=${SESSION}`),
      env,
      params: { name: 'workbook.pdf' },
    });
    assert.equal(file.status, 503);
    assert.match(await file.text(), /Downloads temporarily unavailable/);
    assert.match(logs.join('\n'), /Stripe denied Checkout Session read \(403\)/);
  } finally {
    console.error = realError;
    globalThis.fetch = realFetch;
  }
});

test('an unpaid or wrong-price session does not get the files', async () => {
  const realFetch = globalThis.fetch;
  const bucket = { reads: 0, async get() { this.reads += 1; return { body: 'pdf', size: 3 }; } };
  globalThis.fetch = stripeFetch({ session: paidSession({ payment_status: 'unpaid' }) });
  const env = { STRIPE_SECRET_KEY: 'sk_test', WORKBOOK_PRICE_ID: PRICE, WORKBOOK_BUCKET: bucket };
  try {
    const page = await downloadPage({ request: new Request(`https://evtripreports.com/workbook/download/?session_id=${SESSION}`), env, params: {} });
    assert.equal(page.status, 404);
    assert.match(await page.text(), /does not match a paid workbook order/);
    const file = await downloadFile({
      request: new Request(`https://evtripreports.com/workbook/file/workbook.pdf?session_id=${SESSION}`),
      env,
      params: { name: 'workbook.pdf' },
    });
    assert.equal(file.status, 404);
    assert.equal(bucket.reads, 0);
    const closed = await downloadPage({ request: new Request(`https://evtripreports.com/workbook/download/?session_id=${SESSION}`), env: {}, params: {} });
    assert.equal(closed.status, 503);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a paid session can download each file from R2 and nothing else', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = stripeFetch();
  const objects = {
    [WORKBOOK_OBJECTS['workbook.pdf'].key]: { body: '%PDF-1.4', size: 8 },
    [WORKBOOK_OBJECTS['calculator.xlsx'].key]: { body: 'PK', size: 2 },
  };
  const bucket = { keys: [], async get(key) { this.keys.push(key); return objects[key] || null; } };
  const env = { STRIPE_SECRET_KEY: 'sk_test', WORKBOOK_PRICE_ID: PRICE, WORKBOOK_BUCKET: bucket };
  try {
    const pdf = await downloadFile({
      request: new Request(`https://evtripreports.com/workbook/file/workbook.pdf?session_id=${SESSION}`),
      env, params: { name: 'workbook.pdf' },
    });
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.match(pdf.headers.get('content-disposition'), /EV-Road-Trip-Workbook\.pdf/);
    assert.equal(await pdf.text(), '%PDF-1.4');
    const sheet = await downloadFile({
      request: new Request(`https://evtripreports.com/workbook/file/calculator.xlsx?session_id=${SESSION}`),
      env, params: { name: 'calculator.xlsx' },
    });
    assert.equal(sheet.status, 200);
    assert.match(sheet.headers.get('content-type'), /spreadsheetml/);
    const missing = await downloadFile({
      request: new Request(`https://evtripreports.com/workbook/file/other.pdf?session_id=${SESSION}`),
      env, params: { name: 'other.pdf' },
    });
    assert.equal(missing.status, 404);
    assert.deepEqual(bucket.keys, ['ev-road-trip-workbook.pdf', 'ev-road-trip-calculator.xlsx']);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('the payment link endpoint hides a missing or unsafe URL', async () => {
  const hidden = await paymentLink({ env: {} });
  assert.deepEqual(await hidden.json(), { paymentUrl: null });
  const shown = await paymentLink({ env: { WORKBOOK_PAYMENT_LINK_URL: 'https://buy.stripe.com/Abc123' } });
  assert.deepEqual(await shown.json(), { paymentUrl: 'https://buy.stripe.com/Abc123' });
  assert.equal(hidden.headers.get('cache-control'), 'no-store');
});

test('the readme names the live workbook price, coupon, and payment link', async () => {
  const readme = await readFile(new URL('../../README.md', import.meta.url), 'utf8');
  assert.match(readme, /price_1Ulv49EAUPlCIno64huregvE/);
  assert.match(readme, /prod_VnW6ymsge6LJ55/);
  assert.match(readme, /workbook-credit/);
  assert.match(readme, /https:\/\/buy\.stripe\.com\/eVq28r3ui99R1Yy36e5sA03/);
  assert.match(readme, /workbook\/download\/\?session_id=\{CHECKOUT_SESSION_ID\}/);
});

test('workbook files stay out of the public site and match the R2 keys', async () => {
  const pdf = await readFile(new URL('../../private/workbook/ev-road-trip-workbook.pdf', import.meta.url));
  const sheet = await readFile(new URL('../../private/workbook/ev-road-trip-calculator.xlsx', import.meta.url));
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.equal(sheet.subarray(0, 2).toString(), 'PK');
  const entries = await readdir(new URL('../../public', import.meta.url));
  assert.equal(entries.some((name) => name.endsWith('.pdf') || name.endsWith('.xlsx')), false);
});
