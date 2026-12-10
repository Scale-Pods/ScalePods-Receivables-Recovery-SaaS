import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createPortalToken,
  handleCustomerPortal,
  PORTAL_TOKEN_TTL_MS,
  verifyPortalToken,
} from '../server/customerPortal.js';

function createMockRes() {
  const headers = new Map();
  let rawBody = '';
  return {
    statusCode: 200,
    setHeader(k, v) {
      headers.set(String(k).toLowerCase(), v);
    },
    getHeader(k) {
      return headers.get(String(k).toLowerCase());
    },
    end(chunk) {
      if (chunk) rawBody += String(chunk);
    },
    json() {
      return rawBody ? JSON.parse(rawBody) : null;
    },
  };
}

function createMockPortalSupabase({ credentials = [], outreach = [] } = {}) {
  const state = {
    credentials: credentials.map((r) => ({ ...r })),
    outreach: outreach.map((r) => ({ ...r })),
    uploads: [],
  };

  function makeQuery(tableName) {
    const ctx = {
      op: 'select',
      patch: null,
      filters: [],
      orExpr: null,
      singleMode: null,
    };

    const runSelect = () => {
      const source = tableName === 'Credentials' ? state.credentials : state.outreach;
      return source.filter((row) => {
        const andPass = ctx.filters.every(({ type, col, val }) => {
          if (type === 'eq') return String(row[col] ?? '') === String(val ?? '');
          if (type === 'neq') return String(row[col] ?? '') !== String(val ?? '');
          if (type === 'ilike') return String(row[col] ?? '').toLowerCase() === String(val ?? '').toLowerCase();
          return true;
        });
        if (!andPass) return false;
        if (!ctx.orExpr) return true;
        const clauses = ctx.orExpr.split(',');
        return clauses.some((c) => {
          const m = c.match(/^([^.]+)\.(eq|ilike)\.(.+)$/);
          if (!m) return false;
          const [, col, op, val] = m;
          if (op === 'eq') return String(row[col] ?? '') === val;
          return String(row[col] ?? '').toLowerCase() === val.toLowerCase();
        });
      });
    };

    const builder = {
      select() {
        return builder;
      },
      update(patch) {
        ctx.op = 'update';
        ctx.patch = { ...patch };
        return builder;
      },
      eq(col, val) {
        ctx.filters.push({ type: 'eq', col, val });
        return builder;
      },
      neq(col, val) {
        ctx.filters.push({ type: 'neq', col, val });
        return builder;
      },
      ilike(col, val) {
        ctx.filters.push({ type: 'ilike', col, val });
        return builder;
      },
      or(expr) {
        ctx.orExpr = expr;
        return builder;
      },
      order() {
        return builder;
      },
      limit(count) {
        ctx.limitCount = count;
        return builder;
      },
      maybeSingle() {
        const matches = runSelect();
        return Promise.resolve({ data: matches[0] ? { ...matches[0] } : null, error: null });
      },
      then(resolve, reject) {
        try {
          if (ctx.op === 'update') {
            const matches = runSelect();
            matches.forEach((r) => Object.assign(r, ctx.patch));
            return Promise.resolve({ data: matches.map((r) => ({ ...r })), error: null }).then(
              resolve,
              reject
            );
          }
          const matches = runSelect();
          const sliced = typeof ctx.limitCount === 'number' ? matches.slice(0, ctx.limitCount) : matches;
          return Promise.resolve({ data: sliced.map((r) => ({ ...r })), error: null }).then(
            resolve,
            reject
          );
        } catch (err) {
          return Promise.reject(err).then(resolve, reject);
        }
      },
    };
    return builder;
  }

  return {
    state,
    from(tableName) {
      return makeQuery(tableName);
    },
    storage: {
      from(bucket) {
        return {
          async upload(path, buffer, opts) {
            state.uploads.push({ bucket, path, size: buffer.length, contentType: opts.contentType });
            return { data: { path }, error: null };
          },
          async createSignedUrl(path) {
            return { data: { signedUrl: `https://storage.example/${bucket}/${path}?sig=1` }, error: null };
          },
        };
      },
    },
  };
}

test('portal token verifies within 24h, rejects tampering, and expires cleanly after 24h', () => {
  const env = { CUSTOMER_PORTAL_SECRET: 'test-portal-secret' };
  const token = createPortalToken(
    {
      customerUid: 'acct-1',
      customerEmail: 'vendor@acme.com',
      debtorEmail: 'ap@buyer.in',
      invoiceId: '101',
      billNo: 'INV-101',
    },
    env
  );

  const claims = verifyPortalToken(token, env, Date.now());
  assert.equal(claims.uid, 'acct-1');
  assert.equal(claims.de, 'ap@buyer.in');

  // Expired after 24 hours + 1 second
  assert.throws(
    () => verifyPortalToken(token, env, claims.exp + 1000),
    (err) => err.statusCode === 410 && err.code === 'PORTAL_EXPIRED'
  );

  // Tampered payload fails HMAC check
  const [, sig] = token.split('.');
  const fakePayload = Buffer.from(JSON.stringify({ ...claims, de: 'other@buyer.in' })).toString('base64url');
  assert.throws(
    () => verifyPortalToken(`${fakePayload}.${sig}`, env),
    (err) => err.statusCode === 403 && err.code === 'PORTAL_INVALID'
  );
});

test('GET /api/customer-portal scopes to open debtor invoices without leaking client secrets or risk fields', async () => {
  const env = { CUSTOMER_PORTAL_SECRET: 'test-portal-secret' };
  const token = createPortalToken(
    {
      customerUid: 'acct-1',
      customerEmail: 'owner@vendor.co',
      debtorEmail: 'ap@buyer.in',
      invoiceId: 11,
      billNo: 'INV-11',
    },
    env
  );

  const supabase = createMockPortalSupabase({
    credentials: [
      {
        id: 1,
        uid: 'acct-1',
        Email: 'owner@vendor.co',
        companyName: 'Vendor Labs Pvt Ltd',
        Password: 'secret-password-hash',
      },
    ],
    outreach: [
      {
        id: 10,
        customer_uid: 'acct-1',
        customer_email: 'owner@vendor.co',
        email: 'ap@buyer.in',
        party_name: 'Buyer Corp',
        bill_no: 'INV-10',
        overdue_amount: '15000',
        currency: 'INR',
        status: 'Active',
        closed: 'no',
        risk_score: 42,
        risk_reason: 'Internal high-risk note',
        opted_out_channels: ['whatsapp'],
      },
      {
        id: 11,
        customer_uid: 'acct-1',
        customer_email: 'owner@vendor.co',
        email: 'ap@buyer.in',
        party_name: 'Buyer Corp',
        bill_no: 'INV-11',
        overdue_amount: '30000',
        currency: 'INR',
        status: 'Active',
        closed: 'no',
      },
      {
        id: 12,
        customer_uid: 'acct-1',
        customer_email: 'owner@vendor.co',
        email: 'ap@buyer.in',
        party_name: 'Buyer Corp',
        bill_no: 'INV-12-PAID',
        overdue_amount: '20000',
        status: 'Paid',
        closed: 'yes',
      },
      {
        id: 13,
        customer_uid: 'acct-1',
        customer_email: 'owner@vendor.co',
        email: 'someoneelse@other.in',
        party_name: 'Other Buyer',
        bill_no: 'INV-13',
        overdue_amount: '99999',
        status: 'Active',
        closed: 'no',
      },
    ],
  });

  const res = createMockRes();
  await handleCustomerPortal(
    { method: 'GET', url: `/api/customer-portal?token=${encodeURIComponent(token)}`, headers: {} },
    res,
    env,
    { supabase }
  );

  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.vendor.companyName, 'Vendor Labs Pvt Ltd');
  assert.equal('Password' in body.vendor, false);
  assert.equal(body.invoices.length, 2, 'only unpaid invoices for this debtor are returned');
  assert.equal(body.primaryInvoiceId, '11');
  assert.equal(body.invoices[0].id, '11', 'reminded invoice is placed first');
  assert.equal('riskScore' in body.invoices[0], false);
  assert.equal('riskReason' in body.invoices[1], false);
  assert.deepEqual(body.optedOutChannels, ['whatsapp']);
});

test('POST /api/customer-portal supports report_paid with half/proof, will_pay, raise_dispute, opt_out_channel, and create_link', async () => {
  const env = {
    NODE_ENV: 'production',
    APP_URL: 'https://app.scalepods.co',
    CUSTOMER_PORTAL_SECRET: 'prod-portal-secret',
    PORTAL_LINK_SECRET: 'n8n-link-secret',
  };

  const supabase = createMockPortalSupabase({
    credentials: [{ id: 1, uid: 'acct-1', Email: 'owner@vendor.co', companyName: 'Vendor Labs' }],
    outreach: [
      {
        id: 21,
        customer_uid: 'acct-1',
        customer_email: 'owner@vendor.co',
        email: 'ap@buyer.in',
        party_name: 'Buyer Corp',
        bill_no: 'INV-21',
        overdue_amount: '40000',
        currency: 'INR',
        status: 'Active',
        closed: 'no',
        audit_log: [
          {
            id: 'evt-init',
            timestamp: '2026-12-01T10:00:00Z',
            type: 'invoice_due',
            title: 'Invoice Uploaded & Enrolled',
            description: 'Initial upload',
          },
        ],
      },
    ],
  });

  // 1. Authorized link creation for n8n
  const linkRes = createMockRes();
  await handleCustomerPortal(
    {
      method: 'POST',
      url: '/api/customer-portal',
      headers: { 'x-portal-secret': 'n8n-link-secret' },
      body: { action: 'create_link', invoiceId: 21 },
    },
    linkRes,
    env,
    { supabase }
  );
  assert.equal(linkRes.statusCode, 200);
  const { token, portalUrl } = linkRes.json();
  assert.match(portalUrl, /^https:\/\/app\.scalepods\.co\/portal\?token=/);

  // Unauthorized create_link rejected
  const badLinkRes = createMockRes();
  await handleCustomerPortal(
    {
      method: 'POST',
      url: '/api/customer-portal',
      headers: { 'x-portal-secret': 'wrong' },
      body: { action: 'create_link', invoiceId: 21 },
    },
    badLinkRes,
    env,
    { supabase }
  );
  assert.equal(badLinkRes.statusCode, 401);

  const mintFreshToken = async () => {
    const r = createMockRes();
    await handleCustomerPortal(
      {
        method: 'POST',
        url: '/api/customer-portal',
        headers: { 'x-portal-secret': 'n8n-link-secret' },
        body: { action: 'create_link', invoiceId: 21 },
      },
      r,
      env,
      { supabase }
    );
    assert.equal(r.statusCode, 200);
    return r.json().token;
  };

  // 2a. opt_out_channel can be updated while link is open before submission
  const optRes = createMockRes();
  await handleCustomerPortal(
    {
      method: 'POST',
      url: '/api/customer-portal',
      headers: {},
      body: {
        token,
        action: 'opt_out_channel',
        optedOutChannels: ['voice', 'whatsapp'],
      },
    },
    optRes,
    env,
    { supabase }
  );
  assert.equal(optRes.statusCode, 200);
  assert.equal(optRes.getHeader('Referrer-Policy'), 'no-referrer');
  assert.equal(optRes.getHeader('Cache-Control'), 'no-store');
  assert.deepEqual(supabase.state.outreach[0].opted_out_channels, ['voice', 'whatsapp']);

  // 2b. report_paid requires proofFile
  const missingProofRes = createMockRes();
  await handleCustomerPortal(
    {
      method: 'POST',
      url: '/api/customer-portal',
      headers: {},
      body: {
        token,
        action: 'report_paid',
        invoiceId: '21',
        paymentScope: 'full',
      },
    },
    missingProofRes,
    env,
    { supabase }
  );
  assert.equal(missingProofRes.statusCode, 400);

  // 2c. report_paid (Half + required Proof attachment) succeeds and consumes link
  const paidRes = createMockRes();
  await handleCustomerPortal(
    {
      method: 'POST',
      url: '/api/customer-portal',
      headers: {},
      body: {
        token,
        action: 'report_paid',
        invoiceId: '21',
        paymentScope: 'partial',
        amount: 20000,
        paymentMethod: 'NEFT',
        reference: 'UTR998877',
        proofFile: {
          fileName: 'utr-receipt.png',
          mimeType: 'image/png',
          base64: Buffer.from('fake-png-bytes').toString('base64'),
        },
      },
    },
    paidRes,
    env,
    { supabase }
  );
  assert.equal(paidRes.statusCode, 200);
  assert.equal(paidRes.json().linkConsumed, true);
  assert.equal(supabase.state.outreach[0].status, 'Paused');
  assert.equal(supabase.state.outreach[0].proof_name, 'utr-receipt.png');
  assert.equal(supabase.state.uploads.length, 1);
  assert.ok(supabase.state.outreach[0].audit_log.length >= 3);

  // 2d. Re-opening or re-submitting a used link returns 410 PORTAL_EXPIRED
  const reusedGet = createMockRes();
  await handleCustomerPortal(
    {
      method: 'GET',
      url: `/api/customer-portal?token=${encodeURIComponent(token)}`,
      headers: {},
    },
    reusedGet,
    env,
    { supabase }
  );
  assert.equal(reusedGet.statusCode, 410);
  assert.equal(reusedGet.json().code, 'PORTAL_EXPIRED');

  // 3. will_pay (Fresh link, no proof needed, consumes link after submit)
  const tokenPromise = await mintFreshToken();
  const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const promiseRes = createMockRes();
  await handleCustomerPortal(
    {
      method: 'POST',
      url: '/api/customer-portal',
      headers: {},
      body: {
        token: tokenPromise,
        action: 'will_pay',
        invoiceId: '21',
        paymentScope: 'partial',
        amount: 20000,
        promisedDate: futureDate,
        note: 'Second half scheduled',
      },
    },
    promiseRes,
    env,
    { supabase }
  );
  assert.equal(promiseRes.statusCode, 200);
  assert.equal(promiseRes.json().linkConsumed, true);
  assert.equal(supabase.state.outreach[0].status, 'Promise');
  assert.equal(supabase.state.outreach[0].promised_date, futureDate);
  assert.match(String(supabase.state.outreach[0].Escalation || ''), /Portal payment commitment/);

  const reusedPromisePost = createMockRes();
  await handleCustomerPortal(
    {
      method: 'POST',
      url: '/api/customer-portal',
      headers: {},
      body: {
        token: tokenPromise,
        action: 'will_pay',
        invoiceId: '21',
        paymentScope: 'full',
        promisedDate: futureDate,
      },
    },
    reusedPromisePost,
    env,
    { supabase }
  );
  assert.equal(reusedPromisePost.statusCode, 410);

  // 4. raise_dispute (Fresh link, consumes link after submit)
  const tokenDispute = await mintFreshToken();
  const dispRes = createMockRes();
  await handleCustomerPortal(
    {
      method: 'POST',
      url: '/api/customer-portal',
      headers: {},
      body: {
        token: tokenDispute,
        action: 'raise_dispute',
        invoiceId: '21',
        reason: 'PO number needs correction before AP approval',
      },
    },
    dispRes,
    env,
    { supabase }
  );
  assert.equal(dispRes.statusCode, 200);
  assert.equal(dispRes.json().linkConsumed, true);
  assert.equal(supabase.state.outreach[0].status, 'Disputed');
  assert.equal(supabase.state.outreach[0].dispute, 'yes');
  assert.equal(PORTAL_TOKEN_TTL_MS, 24 * 60 * 60 * 1000);

  // 5. Rate limiting per IP (60 requests / 15m window; 61st returns 429)
  const tokenRate = await mintFreshToken();
  let limitedRes = null;
  for (let i = 0; i < 61; i += 1) {
    const r = createMockRes();
    await handleCustomerPortal(
      {
        method: 'GET',
        url: `/api/customer-portal?token=${encodeURIComponent(tokenRate)}`,
        headers: { 'x-forwarded-for': '203.0.113.99' },
      },
      r,
      env,
      { supabase }
    );
    if (i === 60) limitedRes = r;
  }
  assert.equal(limitedRes.statusCode, 429);
});
