import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { onRequestPost } from './stripe-webhook.js';
import { refFor, requestIdFromRef, verifyStripeSignature } from '../_lib/stripe.js';

const SECRET = 'whsec_test_secret';

function sign(body, { secret = SECRET, ts = Math.floor(Date.now() / 1000) } = {}) {
  const v1 = createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
  return `t=${ts},v1=${v1}`;
}

// A fake D1 that understands only the statements the webhook runs.
function fakeDb({ requests = [], payments = [], orders = [] } = {}) {
  const calls = [];
  return {
    requests, payments, orders, calls,
    prepare(sql) {
      const text = sql.replace(/\s+/g, ' ').trim();
      let args = [];
      const api = {
        bind(...a) { args = a; return api; },
        async first() {
          calls.push(text);
          if (text.startsWith('SELECT id FROM stripe_payments WHERE session_id')) {
            const found = payments.find((p) => p.session_id === args[0]);
            if (found && found.id == null) found.id = payments.indexOf(found) + 1000;
            return found || null;
          }
          if (text.startsWith('SELECT session_id, promotion_code')) return orders.find((o) => o.session_id === args[0]) || null;
          if (text.startsWith('SELECT id, tier FROM plan_requests WHERE id = ?')) return requests.find((r) => r.id === args[0]) || null;
          if (text.includes('FROM plan_requests r WHERE lower(r.email) = ?')) {
            return [...requests].reverse().find((r) => r.email.toLowerCase() === args[0] && r.status !== 'test'
              && !payments.some((p) => p.request_id === r.id && p.status === 'paid')) || null;
          }
          throw new Error(`unhandled first: ${text}`);
        },
        async run() {
          calls.push(text);
          if (text.startsWith('INSERT OR IGNORE INTO workbook_orders')) {
            const [session_id, created_at, email, amount_total, currency, payment_intent, promotion_code, promotion_code_id, expires_at] = args;
            if (orders.some((o) => o.session_id === session_id)) return { success: true, meta: { changes: 0 } };
            orders.push({ session_id, created_at, email, amount_total, currency, payment_intent, promotion_code, promotion_code_id, expires_at, emailed_at: null });
            return { success: true, meta: { changes: 1 } };
          }
          if (text.startsWith('UPDATE workbook_orders SET emailed_at = NULL')) {
            const row = orders.find((o) => o.session_id === args[0] && o.emailed_at === args[1]);
            if (row) row.emailed_at = null;
            return { success: true, meta: { changes: row ? 1 : 0 } };
          }
          if (text.startsWith('UPDATE workbook_orders SET emailed_at = ?')) {
            const row = orders.find((o) => o.session_id === args[1] && o.emailed_at == null);
            if (!row) return { success: true, meta: { changes: 0 } };
            row.emailed_at = args[0];
            return { success: true, meta: { changes: 1 } };
          }
          if (text.startsWith('INSERT OR IGNORE INTO stripe_payments (session_id, payment_intent, created_at, match_kind, status)')) {
            const [session_id, payment_intent] = args;
            if (payments.some((p) => p.session_id === session_id)) return { success: true, meta: { changes: 0 } };
            payments.push({ session_id, payment_intent, request_id: null, match_kind: 'none', status: 'refunded' });
            return { success: true, meta: { changes: 1 } };
          }
          if (text.startsWith('INSERT OR IGNORE INTO stripe_payments')) {
            const [session_id, payment_intent, , email, amount_total, currency, , client_reference_id, request_id, match_kind, amount_ok, status] = args;
            if (payments.some((p) => p.session_id === session_id)) return { success: true, meta: { changes: 0 } };
            payments.push({ session_id, payment_intent, email, amount_total, currency, client_reference_id, request_id, match_kind, amount_ok, status });
            return { success: true, meta: { changes: 1 } };
          }
          if (text.startsWith("UPDATE stripe_payments SET status = 'refunded'")) {
            let changes = 0;
            for (const p of payments) if (p.payment_intent === args[0]) { p.status = 'refunded'; changes += 1; }
            return { success: true, meta: { changes } };
          }
          if (text === 'DELETE FROM stripe_payments WHERE id = ?') {
            const i = payments.findIndex((p) => p.id === args[0]);
            if (i >= 0) payments.splice(i, 1);
            return { success: true, meta: { changes: i >= 0 ? 1 : 0 } };
          }
          throw new Error(`unhandled run: ${text}`);
        },
      };
      return api;
    },
  };
}

const session = (extra = {}) => ({
  id: 'cs_live_1', payment_status: 'paid', payment_intent: 'pi_1', amount_total: 3900, currency: 'usd',
  client_reference_id: 'etr-7', customer_details: { email: 'Driver@Example.com' }, ...extra,
});
const event = (type, object) => JSON.stringify({ id: 'evt_1', type, data: { object } });
const post = (body, env, headers = {}) => onRequestPost({
  request: new Request('https://evtripreports.com/api/stripe-webhook', { method: 'POST', body, headers: { 'stripe-signature': sign(body), ...headers } }),
  env, waitUntil() {},
});

test('references round trip and reject anything else', () => {
  assert.equal(refFor(12), 'etr-12');
  assert.equal(requestIdFromRef('etr-12'), 12);
  for (const bad of ['', 'etr-0', 'etr-', 'etr-1a', 'ETR-1', ' etr-1', 'etr-1234567890123456', null, undefined]) assert.equal(requestIdFromRef(bad), null);
});

test('signature: valid, tampered body, wrong secret, stale, malformed', async () => {
  const body = '{"a":1}';
  assert.equal(await verifyStripeSignature(body, sign(body), SECRET), true);
  assert.equal(await verifyStripeSignature(body + ' ', sign(body), SECRET), false);
  assert.equal(await verifyStripeSignature(body, sign(body, { secret: 'other' }), SECRET), false);
  const old = Math.floor(Date.now() / 1000) - 3600;
  assert.equal(await verifyStripeSignature(body, sign(body, { ts: old }), SECRET), false);
  for (const bad of ['', 'garbage', 't=1', 'v1=abcd', 't=abc,v1=00', `t=${Math.floor(Date.now() / 1000)},v1=zz`]) {
    assert.equal(await verifyStripeSignature(body, bad, SECRET), false);
  }
  assert.equal(await verifyStripeSignature(body, sign(body), ''), false);
  // Stripe may send several v1 values while a secret rolls. Any one that matches is enough.
  const ts = Math.floor(Date.now() / 1000);
  const good = createHmac('sha256', SECRET).update(`${ts}.${body}`).digest('hex');
  assert.equal(await verifyStripeSignature(body, `t=${ts},v1=${'0'.repeat(64)},v1=${good}`, SECRET), true);
});

test('closed without the secret or the database, 400 on a bad signature, nothing written', async () => {
  const db = fakeDb();
  const body = event('checkout.session.completed', session());
  assert.equal((await post(body, { DB: db })).status, 503);
  assert.equal((await post(body, { STRIPE_WEBHOOK_SECRET: SECRET })).status, 503);
  assert.equal((await post(body, { DB: db, STRIPE_WEBHOOK_SECRET: SECRET }, { 'stripe-signature': 't=1,v1=00' })).status, 400);
  assert.equal(db.calls.length, 0);
});

test('a paid session matched by reference is recorded once, and the amount is checked against the tier', async () => {
  const db = fakeDb({ requests: [{ id: 7, email: 'driver@example.com', tier: 'Detailed plan', status: 'new' }] });
  const env = { DB: db, STRIPE_WEBHOOK_SECRET: SECRET };
  const body = event('checkout.session.completed', session());
  assert.equal((await post(body, env)).status, 200);
  assert.equal((await post(body, env)).status, 200);
  assert.equal(db.payments.length, 1);
  assert.deepEqual(
    { id: db.payments[0].request_id, kind: db.payments[0].match_kind, ok: db.payments[0].amount_ok, email: db.payments[0].email },
    { id: 7, kind: 'reference', ok: 1, email: 'driver@example.com' },
  );
  const wrong = fakeDb({ requests: [{ id: 7, email: 'driver@example.com', tier: 'Route plan', status: 'new' }] });
  await post(body, { DB: wrong, STRIPE_WEBHOOK_SECRET: SECRET });
  assert.equal(wrong.payments[0].amount_ok, 0);
});

test('no reference falls back to the newest unpaid request with the same email, then to unmatched', async () => {
  const db = fakeDb({ requests: [
    { id: 1, email: 'driver@example.com', tier: 'Route plan', status: 'test' },
    { id: 2, email: 'driver@example.com', tier: 'Detailed plan', status: 'new' },
    { id: 3, email: 'driver@example.com', tier: 'Detailed plan', status: 'new' },
  ] });
  const env = { DB: db, STRIPE_WEBHOOK_SECRET: SECRET };
  await post(event('checkout.session.completed', session({ id: 'cs_a', client_reference_id: null })), env);
  await post(event('checkout.session.completed', session({ id: 'cs_b', client_reference_id: null })), env);
  await post(event('checkout.session.completed', session({ id: 'cs_c', client_reference_id: null })), env);
  assert.deepEqual(db.payments.map((p) => [p.request_id, p.match_kind]), [[3, 'email'], [2, 'email'], [null, 'none']]);
});

test('unpaid, other event types, and refunds', async () => {
  const db = fakeDb({ requests: [{ id: 7, email: 'driver@example.com', tier: 'Detailed plan', status: 'new' }] });
  const env = { DB: db, STRIPE_WEBHOOK_SECRET: SECRET };
  const unpaid = await post(event('checkout.session.completed', session({ payment_status: 'unpaid' })), env);
  assert.equal(unpaid.status, 200);
  assert.equal(db.payments.length, 0);
  const other = await post(event('customer.created', {}), env);
  assert.equal((await other.json()).ignored, 'customer.created');
  await post(event('checkout.session.completed', session()), env);
  await post(event('charge.refunded', { payment_intent: 'pi_1', refunded: false }), env);
  assert.equal(db.payments[0].status, 'paid');
  await post(event('charge.refunded', { payment_intent: 'pi_1', refunded: true }), env);
  assert.equal(db.payments[0].status, 'refunded');
});

test('a database failure is a 500 so Stripe retries, and nothing is emailed or approved', async () => {
  const db = { prepare() { throw new Error('d1 down'); } };
  const res = await post(event('checkout.session.completed', session()), { DB: db, STRIPE_WEBHOOK_SECRET: SECRET });
  assert.equal(res.status, 500);
});

test('a payment with a reference we cannot use is never matched by email', async () => {
  const requests = [{ id: 2, email: 'driver@example.com', tier: 'Detailed plan', status: 'new' }];
  for (const [n, ref] of [['bad', 'not-an-order'], ['missing', 'etr-999'], ['sneaky', 'etr-2 ']]) {
    const db = fakeDb({ requests });
    await post(event('checkout.session.completed', session({ id: `cs_${n}`, client_reference_id: ref })), { DB: db, STRIPE_WEBHOOK_SECRET: SECRET });
    assert.deepEqual([db.payments[0].request_id, db.payments[0].match_kind], [null, 'none'], ref);
  }
  const none = fakeDb({ requests });
  await post(event('checkout.session.completed', session({ id: 'cs_none', client_reference_id: null })), { DB: none, STRIPE_WEBHOOK_SECRET: SECRET });
  assert.deepEqual([none.payments[0].request_id, none.payments[0].match_kind], [2, 'email']);
});

test('the amount must be in US dollars to count as right', async () => {
  const requests = [{ id: 7, email: 'driver@example.com', tier: 'Detailed plan', status: 'new' }];
  const db = fakeDb({ requests });
  const env = { DB: db, STRIPE_WEBHOOK_SECRET: SECRET };
  await post(event('checkout.session.completed', session({ id: 'cs_cad', currency: 'cad', amount_total: 3900 })), env);
  await post(event('checkout.session.completed', session({ id: 'cs_usd', currency: 'USD', amount_total: 3900 })), env);
  assert.deepEqual(db.payments.map((p) => p.amount_ok), [0, 1]);
});

test('a refund that arrives before the paid event is kept, and the payment is recorded as refunded', async () => {
  const db = fakeDb({ requests: [{ id: 7, email: 'driver@example.com', tier: 'Detailed plan', status: 'new' }] });
  const env = { DB: db, STRIPE_WEBHOOK_SECRET: SECRET };
  await post(event('charge.refunded', { payment_intent: 'pi_1', refunded: true }), env);
  await post(event('charge.refunded', { payment_intent: 'pi_1', refunded: true }), env);
  assert.equal(db.payments.length, 1);
  assert.equal(db.payments[0].session_id, 'refund-pending:pi_1');
  await post(event('checkout.session.completed', session()), env);
  assert.equal(db.payments.length, 1);
  assert.deepEqual([db.payments[0].session_id, db.payments[0].status, db.payments[0].request_id], ['cs_live_1', 'refunded', 7]);
  // A partial refund that arrives early is not kept.
  const partial = fakeDb();
  await post(event('charge.refunded', { payment_intent: 'pi_9', refunded: false }), { DB: partial, STRIPE_WEBHOOK_SECRET: SECRET });
  assert.equal(partial.payments.length, 0);
});

function mailRun(db, body) {
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('/session')) return new Response(JSON.stringify({ apiUrl: 'https://api.example.invalid/jmap', primaryAccounts: { 'urn:ietf:params:jmap:submission': 'a1' } }), { status: 200 });
    const payload = JSON.parse(init.body);
    bodies.push(init.body);
    const responses = payload.methodCalls[0][0] === 'Identity/get'
      ? [['Identity/get', { list: [{ id: 'i1', email: 'admin@evtripreports.com' }] }, 'i'], ['Mailbox/query', { ids: ['d1'] }, 'm']]
      : [['Email/set', {}, 'e'], ['EmailSubmission/set', { created: { sub: {} } }, 's']];
    return new Response(JSON.stringify({ methodResponses: responses }), { status: 200 });
  };
  const pending = [];
  return onRequestPost({
    request: new Request('https://evtripreports.com/api/stripe-webhook', { method: 'POST', body, headers: { 'stripe-signature': sign(body) } }),
    env: { DB: db, STRIPE_WEBHOOK_SECRET: SECRET, FASTMAIL_TOKEN: 'x' },
    waitUntil(p) { pending.push(p); },
  }).then(async (res) => { await Promise.all(pending); return { res, bodies }; }).finally(() => { globalThis.fetch = realFetch; });
}

test('the owner is emailed only by the delivery that wrote the row', async () => {
  const db = fakeDb({ requests: [{ id: 7, email: 'driver@example.com', tier: 'Detailed plan', status: 'new' }] });
  const body = event('checkout.session.completed', session());
  const first = await mailRun(db, body);
  assert.equal(first.res.status, 200);
  assert.ok(first.bodies.length > 0);
  const sent = first.bodies.join('\n');
  assert.match(sent, /Paid: plan request #7/);
  assert.match(sent, /Nothing was sent to the customer/);
  assert.doesNotMatch(sent, /Paid: workbook/);
  const second = await mailRun(db, body);
  assert.equal(second.bodies.length, 0);
  // The lookup said "not seen" but the insert was ignored: another delivery won the race. No email.
  const racing = fakeDb({ requests: [{ id: 7, email: 'driver@example.com', tier: 'Detailed plan', status: 'new' }] });
  const realPrepare = racing.prepare.bind(racing);
  racing.prepare = (sql) => {
    if (/^SELECT id FROM stripe_payments WHERE session_id/.test(sql.trim())) return { bind() { return { async first() { return null; } }; } };
    return realPrepare(sql);
  };
  racing.payments.push({ session_id: 'cs_live_1', payment_intent: 'pi_1', request_id: 7, status: 'paid' });
  const raced = await mailRun(racing, body);
  assert.equal(raced.bodies.length, 0);
});

const PRICE = 'price_workbook';
const workbookSession = (extra = {}) => session({
  id: 'cs_live_workbook01', payment_intent: 'pi_wb', amount_total: 2400, currency: 'usd', created: 1767225600,
  client_reference_id: null, customer_details: { email: 'Buyer@Example.com' }, ...extra,
});

async function workbookPost(db, body, { stripeStatus = 200, priceId = PRICE, env: extraEnv = {} } = {}) {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || 'GET', body: init.body == null ? '' : String(init.body), headers: init.headers || {} });
    if (u.includes('api.stripe.com/v1/checkout/sessions/')) {
      if (stripeStatus !== 200) return new Response('unavailable', { status: stripeStatus });
      return new Response(JSON.stringify({
        id: 'cs_live_workbook01', payment_status: 'paid', currency: 'usd', mode: 'payment', amount_total: 2400,
        created: 1767225600, customer_details: { email: 'Buyer@Example.com' }, payment_intent: 'pi_wb',
        line_items: { data: [{ price: { id: priceId } }] },
      }), { status: 200 });
    }
    if (u.includes('api.stripe.com/v1/promotion_codes')) {
      const params = new URLSearchParams(String(init.body || ''));
      return new Response(JSON.stringify({ id: 'promo_1', code: params.get('code'), expires_at: Number(params.get('expires_at')) }), { status: 200 });
    }
    if (u.includes('/session')) return new Response(JSON.stringify({ apiUrl: 'https://api.example.invalid/jmap', primaryAccounts: { 'urn:ietf:params:jmap:submission': 'a1' } }), { status: 200 });
    const payload = JSON.parse(init.body);
    const responses = payload.methodCalls[0][0] === 'Identity/get'
      ? [['Identity/get', { list: [{ id: 'i1', email: 'admin@evtripreports.com' }, { id: 'i2', email: 'support@evtripreports.com' }] }, 'i'], ['Mailbox/query', { ids: ['d1'] }, 'm']]
      : [['Email/set', {}, 'e'], ['EmailSubmission/set', { created: { sub: {} } }, 's']];
    return new Response(JSON.stringify({ methodResponses: responses }), { status: 200 });
  };
  const env = {
    DB: db, STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_SECRET_KEY: 'sk_test_x', FASTMAIL_TOKEN: 'x',
    WORKBOOK_PRICE_ID: PRICE, WORKBOOK_COUPON_ID: 'coupon_workbook', ...extraEnv,
  };
  const pending = [];
  try {
    const res = await onRequestPost({
      request: new Request('https://evtripreports.com/api/stripe-webhook', { method: 'POST', body: event('checkout.session.completed', body), headers: { 'stripe-signature': sign(event('checkout.session.completed', body)) } }),
      env,
      waitUntil(p) { pending.push(p); },
    });
    await Promise.all(pending);
    return { res, calls };
  } finally {
    globalThis.fetch = realFetch;
  }
}

test('a paid workbook is not filed as a plan payment, and the buyer and owner are emailed once', async () => {
  const db = fakeDb({ requests: [{ id: 7, email: 'buyer@example.com', tier: 'Detailed plan', status: 'new' }] });
  const env = { DB: db };
  const first = await workbookPost(db, workbookSession(), env);
  assert.equal(first.res.status, 200);
  assert.equal(db.payments.length, 0);
  assert.equal(db.orders.length, 1);
  assert.equal(db.orders[0].email, 'buyer@example.com');
  assert.match(db.orders[0].promotion_code, /^WB-[A-Z2-9]{10}$/);
  const promo = first.calls.filter((c) => c.url.includes('/promotion_codes') && c.method === 'POST');
  assert.equal(promo.length, 1);
  assert.equal(promo[0].headers['Stripe-Version'], '2024-06-20');
  const form = new URLSearchParams(promo[0].body);
  assert.equal(form.get('coupon'), 'coupon_workbook');
  assert.equal(form.get('max_redemptions'), '1');
  assert.equal(form.get('code'), db.orders[0].promotion_code);
  assert.equal(form.get('metadata[session_id]'), 'cs_live_workbook01');
  assert.equal(form.get('customer'), null);
  const mail = first.calls.filter((c) => c.body.includes('EmailSubmission/set')).map((c) => c.body).join('\n');
  assert.match(mail, /Paid: workbook/);
  assert.match(mail, /Your EV Road Trip Workbook/);
  assert.match(mail, new RegExp(db.orders[0].promotion_code));
  assert.match(mail, /https:\/\/evtripreports\.com\/workbook\/download\/\?session_id=cs_live_workbook01/);
  assert.match(mail, /support@evtripreports\.com/);
  assert.doesNotMatch(mail, /Paid: no matching plan request/);
  assert.doesNotMatch(mail, /Paid: plan request/);

  const second = await workbookPost(db, workbookSession(), env);
  assert.equal(second.res.status, 200);
  assert.equal(second.calls.filter((c) => c.url.includes('/promotion_codes')).length, 0);
  assert.equal(second.calls.filter((c) => c.body.includes('EmailSubmission/set')).length, 0);
  assert.equal(db.orders.length, 1);
});

test('a workbook-shaped payment that is not the workbook price still follows the plan path', async () => {
  const db = fakeDb();
  const out = await workbookPost(db, workbookSession({ customer_details: { email: 'stranger@example.com' } }), { priceId: 'price_other' });
  assert.equal(out.res.status, 200);
  assert.equal(db.orders.length, 0);
  assert.equal(db.payments.length, 1);
  assert.equal(db.payments[0].match_kind, 'none');
  const mail = out.calls.filter((c) => c.body.includes('EmailSubmission/set')).map((c) => c.body).join('\n');
  assert.match(mail, /Paid: no matching plan request/);
  assert.doesNotMatch(mail, /Paid: workbook/);
});

test('a workbook payment is not emailed as unmatched when Stripe cannot confirm the price yet', async () => {
  const db = fakeDb({ requests: [{ id: 7, email: 'buyer@example.com', tier: 'Detailed plan', status: 'new' }] });
  const down = await workbookPost(db, workbookSession(), { stripeStatus: 503 });
  assert.equal(down.res.status, 500);
  assert.equal(db.payments.length, 0);
  assert.equal(db.orders.length, 0);
  assert.equal(down.calls.some((c) => c.body.includes('EmailSubmission/set')), false);

  const unconfigured = await workbookPost(db, workbookSession(), { env: { WORKBOOK_PRICE_ID: '' } });
  assert.equal(unconfigured.res.status, 500);
  assert.equal(db.payments.length, 0);
});

test('a plan payment is unchanged when the workbook secret is set', async () => {
  const db = fakeDb({ requests: [{ id: 7, email: 'driver@example.com', tier: 'Detailed plan', status: 'new' }] });
  const out = await workbookPost(db, session());
  assert.equal(out.res.status, 200);
  assert.equal(out.calls.some((c) => c.url.includes('api.stripe.com')), false);
  assert.equal(db.payments.length, 1);
  assert.equal(db.payments[0].request_id, 7);
  assert.equal(db.orders.length, 0);
  const mail = out.calls.filter((c) => c.body.includes('EmailSubmission/set')).map((c) => c.body).join('\n');
  assert.match(mail, /Paid: plan request #7/);
  assert.doesNotMatch(mail, /Paid: workbook/);
});

test('the workbook payment link id still counts when the charged total is not 2400', async () => {
  const db = fakeDb();
  const out = await workbookPost(db, workbookSession({ amount_total: 2600, payment_link: 'plink_workbook' }), {
    env: { WORKBOOK_PAYMENT_LINK_ID: 'plink_workbook' },
  });
  assert.equal(out.res.status, 200);
  assert.equal(db.orders.length, 1);
  assert.equal(db.payments.length, 0);
});
