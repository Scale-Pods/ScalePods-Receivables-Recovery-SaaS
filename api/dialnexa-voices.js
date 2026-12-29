/**
 * DialNexa voice catalogue for the Voice Calls channel.
 *
 * GET  /api/dialnexa-voices?uid=...&email=...
 *      Loads voices with the account's saved (encrypted) DialNexa key.
 * POST /api/dialnexa-voices  { apiKey }
 *      Loads voices with a key the user just entered. The key is used only for
 *      this request and is never persisted or sent to the n8n webhook.
 * POST /api/dialnexa-voices  { action: 'preview', voiceId, apiKey? , uid?, email? }
 *      Streams the real DialNexa sample MP3 bytes (`audio/mpeg`) for one
 *      standard voice. Uses `apiKey` from the body when given, otherwise the
 *      account's saved key. On failure returns a JSON error.
 *
 * Neither method saves credentials. Finalizing the key + chosen voice happens
 * through POST /api/call-credentials.
 */

import {
  fetchDialnexaVoicePreviewAudio,
  fetchDialnexaVoices,
  fetchSavedDialnexaVoices,
  resolveSavedCallKey,
} from '../server/dialnexaVoices.js';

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

function errorResponse(res, error, fallback = 'Could not load DialNexa voices.') {
  const message = error?.message || fallback;
  const status = Number.isInteger(error?.status) ? error.status : /not configured/i.test(message) ? 503 : 400;
  console.error('dialnexa-voices:', message);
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
      const result = await fetchSavedDialnexaVoices(
        env,
        identity({ uid: query.get('uid'), email: query.get('email') })
      );
      sendJson(res, 200, { success: true, ...result });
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

    const apiKey = String(payload.apiKey ?? payload.api_key ?? payload.callKey ?? '').trim();
    const action = String(payload.action ?? '').trim().toLowerCase();
    const voiceId = String(payload.voiceId ?? payload.voice_id ?? '').trim();
    const isPreview = action === 'preview' || (!action && Boolean(voiceId));

    if (isPreview) {
      if (!voiceId) {
        sendJson(res, 400, { success: false, error: 'Choose a voice to preview.' });
        return;
      }
      try {
        const key =
          apiKey || (await resolveSavedCallKey(env, identity(payload)));
        if (!key) {
          sendJson(res, 400, {
            success: false,
            error: 'No DialNexa API key is saved for this account. Add one first.',
          });
          return;
        }
        const { audio } = await fetchDialnexaVoicePreviewAudio(key, voiceId, { env });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Content-Length', String(audio.length));
        res.setHeader('Cache-Control', 'private, max-age=3600');
        res.end(audio);
      } catch (error) {
        errorResponse(res, error, 'Could not load a sample for this voice.');
      }
      return;
    }

    if (!apiKey) {
      sendJson(res, 400, { success: false, error: 'Enter the DialNexa API key before loading voices.' });
      return;
    }

    try {
      const result = await fetchDialnexaVoices(apiKey, { env });
      sendJson(res, 200, { success: true, ...result });
    } catch (error) {
      errorResponse(res, error);
    }
    return;
  }

  res.setHeader('Allow', 'GET, POST, OPTIONS');
  sendJson(res, 405, { success: false, error: 'Method not allowed.' });
}
