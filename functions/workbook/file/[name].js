// GET /workbook/file/<name>?session_id=cs_...
// Streams one workbook file from R2 after Stripe says the session is a paid workbook.
// The objects are not in the static build. A request without a paid session never reads the bucket.
import { applySecurityHeaders } from '../../../src/lib/security-headers.js';
import { requirePaidWorkbook, WORKBOOK_OBJECTS } from '../../_lib/workbook.js';

function text(message, status) {
  return new Response(message, {
    status,
    headers: applySecurityHeaders(
      {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'private, no-store',
        'x-robots-tag': 'noindex, nofollow',
      },
      { referrer: 'no-referrer' },
    ),
  });
}

export async function onRequestGet({ request, env, params }) {
  const file = WORKBOOK_OBJECTS[params?.name];
  if (!file) return text('This link does not match a paid workbook order.', 404);
  const sessionId = new URL(request.url).searchParams.get('session_id') || '';
  const paid = await requirePaidWorkbook(env, sessionId);
  if (paid.status !== 200) return text(paid.message, paid.status);
  if (!env.WORKBOOK_BUCKET || typeof env.WORKBOOK_BUCKET.get !== 'function') {
    console.error('WORKBOOK_BUCKET is not bound');
    return text('That file is not available yet.', 503);
  }
  const obj = await env.WORKBOOK_BUCKET.get(file.key);
  if (!obj) {
    console.error('workbook object missing', file.key);
    return text('That file is not available yet.', 503);
  }
  const headers = applySecurityHeaders(
    {
      'content-type': file.type,
      'content-disposition': `attachment; filename="${file.filename}"`,
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex, nofollow',
    },
    { referrer: 'no-referrer' },
  );
  if (obj.size != null) headers.set('content-length', String(obj.size));
  return new Response(obj.body, { status: 200, headers });
}
