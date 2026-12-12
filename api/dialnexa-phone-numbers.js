/**
 * DialNexa phone numbers for the Voice Calls channel.
 *
 * GET  /api/dialnexa-phone-numbers?uid=...&email=...
 *      Returns the single number saved in Credentials."Call_PhNo".
 * POST /api/dialnexa-phone-numbers  { uid, email, action: 'owned', apiKey? }
 *      Checks DialNexa's GET /v1/organization-phone-numbers for numbers the
 *      workspace already owns and saves the first one on the account. Run this
 *      before offering a new-number purchase.
 * POST /api/dialnexa-phone-numbers  { uid, email, action: 'available', apiKey?,
 *                                     countryISO?, type?, region? }
 *      Searches DialNexa's live Plivo inventory for numbers that can be bought.
 *      `pricing` is accepted as an alias. Uses the submitted key or the
 *      account's saved DialNexa key.
 * POST /api/dialnexa-phone-numbers  { uid, email, action: 'purchase', apiKey?,
 *                                     phoneNumber, telephonyProviderId, countryISO }
 *      Buys a number and stores it as the account's single calling number in
 *      Credentials."Call_PhNo", prefixed with its country dial code.
 *
 * API keys are only used for the request; they are never stored here.
 */

import {
  fetchDialnexaAvailablePhoneNumbers,
  fetchDialnexaOwnedPhoneNumbers,
  purchaseDialnexaPhoneNumber,
  resolveDialnexaPhoneKey,
  saveCallPhoneNumbers,
  savePurchasedCallPhoneNumber,
  describeCallPhoneNumbers,
} from '../server/dialnexaPhoneNumbers.js';
import { formatCallPhoneNumber } from '../src/lib/callPhoneNumber.mjs';

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type');
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 100_000) {
        reject(new Error('Request body too large.'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  if (typeof req.body === 'string') return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  if (req.body && typeof req.body === 'object') return JSON.stringify(req.body);
  if (req.readableEnded) return '';
  return readBody(req);
}

function readQuery(req) {
  try {
    return new URL(req.url || '/', 'http://localhost').searchParams;
  } catch {
    return new URLSearchParams();
  }
}

function identity(input) {
  const uid = String(input.uid ?? input.customer_uid ?? input.customerUid ?? input.userId ?? '').trim();
  const email = String(input.email ?? input.userEmail ?? '').trim();
  return { uid, email };
}

function errorResponse(res, error) {
  const message = error?.message || 'Phone number request failed.';
  const status = Number.isInteger(error?.status)
    ? error.status
    : /not configured/i.test(message)
      ? 503
      : /No account record/i.test(message)
        ? 404
        : 400;
  console.error('dialnexa-phone-numbers:', message);
  sendJson(res, status, { success: false, error: message });
}

export default async function handler(req, res, env = process.env) {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method === 'GET') {
    const query = readQuery(req);
    try {
      const phoneNumbers = await describeCallPhoneNumbers(
        env,
        identity({ uid: query.get('uid'), email: query.get('email') })
      );
      sendJson(res, 200, { success: true, phoneNumbers, count: phoneNumbers.length });
    } catch (error) {
      errorResponse(res, error);
    }
    return;
  }

  if (req.method === 'POST') {
    let payload;
    try {
      payload = JSON.parse((await readJsonBody(req)) || '{}');
    } catch {
      sendJson(res, 400, { success: false, error: 'Invalid JSON body.' });
      return;
    }

    const { uid, email } = identity(payload);
    if (!uid && !email) {
      sendJson(res, 400, { success: false, error: 'uid or email is required.' });
      return;
    }

    const action = String(payload.action || 'available').trim().toLowerCase();
    const apiKey = String(payload.apiKey ?? payload.api_key ?? payload.callKey ?? '').trim();

    try {
      const key = await resolveDialnexaPhoneKey(env, { uid, email }, apiKey);

      if (action === 'owned' || action === 'workspace' || action === 'existing') {
        const owned = await fetchDialnexaOwnedPhoneNumbers(key, { env });
        // The account can use exactly one number: keep the first owned number
        // and store it with its country dial code.
        const firstOwned = owned.phoneNumbers[0];
        const ownedNumber = firstOwned
          ? formatCallPhoneNumber(firstOwned.phoneNumber, firstOwned.countryISO)
          : '';

        let phoneNumbers = ownedNumber ? [ownedNumber] : [];
        let saved = false;
        let warning = '';
        if (ownedNumber) {
          try {
            const stored = await saveCallPhoneNumbers(
              env,
              { uid, email },
              [ownedNumber],
              firstOwned.countryISO
            );
            phoneNumbers = stored.phoneNumbers;
            saved = true;
          } catch (error) {
            // Still return the live number so setup can continue offline.
            warning =
              error?.message || 'Could not save the existing number to this account.';
          }
        }

        sendJson(res, 200, {
          success: true,
          phoneNumbers,
          ownedPhoneNumbers: owned.phoneNumbers.map((number) => ({
            ...number,
            phoneNumber: formatCallPhoneNumber(number.phoneNumber, number.countryISO),
          })),
          count: phoneNumbers.length,
          saved,
          ...(warning ? { warning } : {}),
        });
        return;
      }

      if (action === 'available' || action === 'search' || action === 'pricing' || action === 'list') {
        const result = await fetchDialnexaAvailablePhoneNumbers(
          key,
          {
            countryISO: payload.countryISO ?? payload.country_iso ?? payload.country,
            type: payload.type ?? payload.numberType ?? payload.number_type,
            region: payload.region,
          },
          { env }
        );
        sendJson(res, 200, { success: true, ...result });
        return;
      }

      if (action === 'purchase' || action === 'buy') {
        const purchase = await purchaseDialnexaPhoneNumber(
          key,
          {
            phoneNumber: payload.phoneNumber,
            telephonyProviderId: payload.telephonyProviderId,
            countryISO: payload.countryISO,
          },
          { env }
        );
        // Store the newly bought number as the account's single calling number,
        // prefixed with its country dial code.
        const saved = await savePurchasedCallPhoneNumber(
          env,
          { uid, email },
          purchase.phoneNumber,
          purchase.countryISO
        );
        sendJson(res, 200, {
          success: true,
          phoneNumber: saved.phoneNumber,
          phoneNumbers: saved.phoneNumbers,
          purchase: purchase.result,
        });
        return;
      }

      sendJson(res, 400, {
        success: false,
        error: 'Unknown action. Use "owned", "available" or "purchase".',
      });
    } catch (error) {
      errorResponse(res, error);
    }
    return;
  }

  res.setHeader('Allow', 'GET, POST, OPTIONS');
  sendJson(res, 405, { success: false, error: 'Method not allowed.' });
}
