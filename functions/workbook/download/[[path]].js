// GET /workbook/download/?session_id={CHECKOUT_SESSION_ID}
// The Payment Link redirects to that exact path. The delivery email uses it too.
// The session is read from Stripe on every visit. The credit code is created once and then reused.
import { renderPrivatePage } from '../../_lib/private-page.js';
import {
  downloadErrorMain,
  downloadMain,
  downloadSlashRedirect,
  ensureWorkbookCredit,
  filePath,
  formatCreditDate,
  requirePaidWorkbook,
} from '../../_lib/workbook.js';

function extraParts(params) {
  const raw = params?.path;
  const parts = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return parts.map((part) => String(part || '').replace(/^\/+|\/+$/g, '')).filter(Boolean);
}

async function show(env, request, title, main, status) {
  return renderPrivatePage(env, request, {
    title,
    description: 'Download the EV Road Trip Workbook and the charging cost calculator.',
    main,
    status,
  });
}

export async function onRequestGet({ request, env, params }) {
  const redirect = downloadSlashRedirect(request);
  if (redirect) return redirect;
  if (extraParts(params).length) {
    return show(env, request, 'EV Road Trip Workbook', downloadErrorMain('This link does not match a paid workbook order.'), 404);
  }
  const sessionId = new URL(request.url).searchParams.get('session_id') || '';
  const paid = await requirePaidWorkbook(env, sessionId);
  if (paid.status !== 200) {
    return show(env, request, 'EV Road Trip Workbook', downloadErrorMain(paid.message), paid.status);
  }
  let code = '';
  let expiresLabel = '';
  if (env.DB && env.WORKBOOK_COUPON_ID) {
    try {
      const order = await ensureWorkbookCredit(env, paid.session);
      code = order.promotion_code || '';
      if (order.expires_at) expiresLabel = formatCreditDate(order.expires_at);
    } catch (e) {
      console.error('workbook credit failed', e.message);
      if (e.permission) {
        return show(env, request, 'EV Road Trip Workbook', downloadErrorMain('Downloads temporarily unavailable.'), 503);
      }
    }
  }
  const main = downloadMain({
    pdfHref: filePath(paid.session.id, 'workbook.pdf'),
    sheetHref: filePath(paid.session.id, 'calculator.xlsx'),
    code,
    expiresLabel,
  });
  return show(env, request, 'Your EV Road Trip Workbook', main, 200);
}
