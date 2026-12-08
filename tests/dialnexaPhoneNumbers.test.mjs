import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DIALNEXA_OWNED_PHONE_NUMBERS_PATH,
  DIALNEXA_PHONE_PRICING_PATH,
  DIALNEXA_PHONE_PURCHASE_PATH,
  DIALNEXA_PHONE_SEARCH_PATH,
  appendCallPhoneNumbers,
  fetchDialnexaAvailablePhoneNumbers,
  fetchDialnexaOwnedPhoneNumbers,
  fetchDialnexaPhoneNumberPricing,
  normalizeDialnexaPhoneNumber,
  normalizeDialnexaPhoneNumberList,
  parseCallPhoneNumbers,
  preferCallPhoneNumber,
  purchaseDialnexaPhoneNumber,
} from '../server/dialnexaPhoneNumbers.js';

test('parseCallPhoneNumbers trims, de-duplicates and keeps the stored order', () => {
  assert.deepEqual(parseCallPhoneNumbers(' 14155552671, +919876543210 ,14155552671 '), [
    '14155552671',
    '+919876543210',
  ]);
  assert.deepEqual(parseCallPhoneNumbers(''), []);
  assert.deepEqual(parseCallPhoneNumbers(null), []);
});

test('appendCallPhoneNumbers appends new numbers without losing existing ones', () => {
  assert.equal(
    appendCallPhoneNumbers('14155552671', '+919876543210'),
    '14155552671,+919876543210'
  );
  assert.equal(
    appendCallPhoneNumbers('14155552671, +919876543210', '14155552671'),
    '14155552671,+919876543210'
  );
  assert.equal(appendCallPhoneNumbers('', '14155552671'), '14155552671');
});

test('preferCallPhoneNumber moves the selected number first without losing others', () => {
  assert.equal(
    preferCallPhoneNumber('14155552671,+919876543210', '+919876543210'),
    '+919876543210,14155552671'
  );
  assert.equal(
    preferCallPhoneNumber('14155552671', '14155552671'),
    '14155552671'
  );
  assert.equal(
    preferCallPhoneNumber('14155552671', '+919876543210'),
    '+919876543210,14155552671'
  );
  // No selection keeps the stored order untouched.
  assert.equal(preferCallPhoneNumber('14155552671,+919876543210', ''), '14155552671,+919876543210');
  assert.equal(preferCallPhoneNumber('', ''), '');
});

test('normalizeDialnexaPhoneNumber handles flat and nested pricing rows', () => {
  assert.deepEqual(
    normalizeDialnexaPhoneNumber({
      phoneNumber: '14155552671',
      telephonyProviderId: 'mh00mke5j83neo',
      countryISO: 'us',
      monthlyPrice: '1.50',
      currency: 'usd',
      label: 'San Francisco',
    }),
    {
      id: '14155552671',
      phoneNumber: '14155552671',
      telephonyProviderId: 'mh00mke5j83neo',
      countryISO: 'US',
      price: '1.50',
      currency: 'USD',
      providerName: '',
      region: '',
      label: 'San Francisco',
      type: '',
    }
  );

  assert.deepEqual(
    normalizeDialnexaPhoneNumber({
      phone_number: '+919876543210',
      telephonyProvider: { id: 'provider_1', name: 'Twilio' },
      country: { isoCode: 'in', name: 'India' },
      price: { amount: 2, currency: 'inr' },
    }),
    {
      id: '+919876543210',
      phoneNumber: '+919876543210',
      telephonyProviderId: 'provider_1',
      countryISO: 'IN',
      price: '2',
      currency: 'INR',
      providerName: 'Twilio',
      region: 'India',
      label: '+919876543210 · India',
      type: '',
    }
  );

  assert.equal(normalizeDialnexaPhoneNumber({ price: 1 }), null);
});

test('normalizeDialnexaPhoneNumberList accepts arrays and common envelopes', () => {
  const rows = [
    { phoneNumber: '14155552671', telephonyProviderId: 'p1', countryISO: 'US' },
    { phoneNumber: '14155552671', telephonyProviderId: 'p1', countryISO: 'US' },
    { phoneNumber: '919876543210', telephonyProviderId: 'p2', countryISO: 'IN' },
  ];

  for (const payload of [rows, { data: rows }, { phoneNumbers: rows }, { items: rows }]) {
    assert.deepEqual(
      normalizeDialnexaPhoneNumberList(payload).map((number) => number.phoneNumber),
      ['14155552671', '919876543210']
    );
  }

  assert.deepEqual(normalizeDialnexaPhoneNumberList(null), []);
});

test('fetchDialnexaPhoneNumberPricing requests the pricing endpoint with the bearer key', async () => {
  const originalFetch = globalThis.fetch;
  let captured;

  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response(
      JSON.stringify({
        data: [{ phoneNumber: '14155552671', telephonyProviderId: 'p1', countryISO: 'US' }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  try {
    const result = await fetchDialnexaPhoneNumberPricing('  dn_test_key  ', { env: {} });
    assert.equal(captured.url, `https://api.dialnexa.com${DIALNEXA_PHONE_PRICING_PATH}`);
    assert.equal(captured.init.headers.Authorization, 'Bearer dn_test_key');
    assert.equal(captured.init.method, 'GET');
    assert.equal(result.count, 1);
    assert.equal(result.phoneNumbers[0].phoneNumber, '14155552671');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchDialnexaAvailablePhoneNumbers searches Plivo inventory and fills provider/country', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];

  globalThis.fetch = async (url) => {
    calls.push(String(url));

    if (String(url).includes('/plivo-numbers')) {
      return new Response(
        JSON.stringify({
          data: {
            objects: [
              {
                number: '919876543210',
                type: 'local',
                monthly_rental_rate: '500.00',
                setup_rate: '0.00',
                country_iso: 'IN',
              },
            ],
            meta: { total_count: 1 },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    if (String(url).includes('/organization-phone-numbers?')) {
      return new Response(
        JSON.stringify({
          data: { items: [{ phone_number: '226189', country_iso: '91', telephony_provider_id: 'p_owned' }] },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ data: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const result = await fetchDialnexaAvailablePhoneNumbers(
      'dn_test_key',
      { countryISO: 'in', type: 'local', region: 'Mumbai' },
      { env: {} }
    );

    const searchCall = calls.find((url) => url.includes(DIALNEXA_PHONE_SEARCH_PATH));
    assert.ok(searchCall);
    assert.match(searchCall, /country_iso=IN/);
    assert.match(searchCall, /type=local/);
    assert.match(searchCall, /region=Mumbai/);
    assert.equal(result.count, 1);
    assert.equal(result.providerId, 'p_owned');
    assert.equal(result.phoneNumbers[0].phoneNumber, '919876543210');
    assert.equal(result.phoneNumbers[0].countryISO, 'IN');
    assert.equal(result.phoneNumbers[0].telephonyProviderId, 'p_owned');
    assert.equal(result.phoneNumbers[0].price, '500.00');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchDialnexaAvailablePhoneNumbers surfaces Plivo empty-inventory messages', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (url) => {
    if (String(url).includes('/plivo-numbers')) {
      return new Response(
        JSON.stringify({
          data: {
            objects: [],
            meta: { total_count: 0 },
            error: 'We are currently unable to offer your requested numbers',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ data: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const result = await fetchDialnexaAvailablePhoneNumbers(
      'dn_test_key',
      { countryISO: 'US', type: 'tollfree' },
      { env: {} }
    );

    assert.equal(result.count, 0);
    assert.equal(result.warning, 'We are currently unable to offer your requested numbers');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('fetchDialnexaOwnedPhoneNumbers checks the workspace numbers before buying', async () => {
  const originalFetch = globalThis.fetch;
  let captured;

  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response(
      JSON.stringify({
        data: {
          items: [
            { phone_number: '+919876543210', telephony_provider_id: 'p_owned', country_iso: 'IN' },
            { phone_number: '+919876543211', telephony_provider_id: 'p_owned', country_iso: 'IN' },
            { phone_number: '+919876543210', telephony_provider_id: 'p_owned', country_iso: 'IN' },
          ],
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  try {
    const result = await fetchDialnexaOwnedPhoneNumbers('  dn_test_key  ', { env: {} });
    assert.equal(
      captured.url,
      `https://api.dialnexa.com${DIALNEXA_OWNED_PHONE_NUMBERS_PATH}?page=1&limit=50`
    );
    assert.equal(captured.init.method, 'GET');
    assert.equal(captured.init.headers.Authorization, 'Bearer dn_test_key');
    assert.equal(result.count, 2);
    assert.deepEqual(
      result.phoneNumbers.map((number) => number.phoneNumber),
      ['+919876543210', '+919876543211']
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('DialNexa KYC denials are surfaced instead of a generic key error', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({ message: 'KYC verification is pending for this workspace' }),
      { status: 403, headers: { 'content-type': 'application/json' } }
    );

  try {
    await assert.rejects(
      () => fetchDialnexaOwnedPhoneNumbers('dn_test_key', { env: {} }),
      /KYC verification is pending/i
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('purchaseDialnexaPhoneNumber posts the number, provider and country', async () => {
  const originalFetch = globalThis.fetch;
  let captured;

  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const result = await purchaseDialnexaPhoneNumber(
      'dn_test_key',
      {
        phoneNumber: '14155552671',
        telephonyProviderId: 'mh00mke5j83neo',
        countryISO: 'us',
      },
      { env: {} }
    );

    assert.equal(captured.url, `https://api.dialnexa.com${DIALNEXA_PHONE_PURCHASE_PATH}`);
    assert.equal(captured.init.method, 'POST');
    assert.equal(captured.init.headers.Authorization, 'Bearer dn_test_key');
    assert.deepEqual(JSON.parse(captured.init.body), {
      phoneNumber: '14155552671',
      telephonyProviderId: 'mh00mke5j83neo',
      countryISO: 'US',
    });
    assert.equal(result.phoneNumber, '14155552671');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
