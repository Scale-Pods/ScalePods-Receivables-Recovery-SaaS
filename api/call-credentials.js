/**
 * Per-account DialNexa key + voice for the Voice Calls channel.
 *
 * GET    /api/call-credentials?uid=...&email=...
 *        Returns whether a key is saved, a masked key hint, the saved voice,
 *        the selected DialNexa agent id, and the custom call prompts.
 * POST   /api/call-credentials  { uid, email, apiKey?, phoneNumber, voice, agentId?, reminderPrompt?, followupPrompt? }
 *        Finalizes the channel: encrypts the key (or keeps the saved one) into
 *        Credentials.call_key, stores Credentials.call_voice and
 *        Credentials."Call_AgentId", and updates the calling number/prompts. Only
 *        a new setup is forwarded to the n8n call webhook; later updates are saved
 *        without re-notifying it.
 * DELETE /api/call-credentials  { uid, email, keyOnly? }
 *        Clears Credentials.call_key and Credentials."Call_AgentId". With
 *        `keyOnly: true` the saved voice is kept; otherwise it is cleared too.
 */

import {
  clearCallCredentials,
  describeCallCredentials,
  saveCallCredentials,
} from '../server/callCredentials.js';

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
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

/**
 * Vercel (and some other Node hosts) pre-parse JSON bodies into req.body and
 * consume the stream. Prefer that value when present so the endpoint does not
 * mistake a valid save for a missing uid/email.
 */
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
  const message = error?.message || 'Call credential request failed.';
  const status = /not configured/i.test(message) ? 503 : /No account record/i.test(message) ? 404 : 400;
  // Keep the server terminal useful without ever logging the submitted key.
  console.error('call-credentials:', message);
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
      const result = await describeCallCredentials(env, identity({ uid: query.get('uid'), email: query.get('email') }));
      sendJson(res, 200, result);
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
    const apiKey = String(payload.apiKey ?? payload.api_key ?? payload.callKey ?? '').trim();
    const voice = payload.voice ?? payload.selectedVoice ?? payload.callVoice ?? null;
    const followupVoice =
      payload.followupVoice ??
      payload.followup_voice ??
      payload.voices?.followup ??
      undefined;
    const reminderVoice =
      payload.reminderVoice ??
      payload.reminder_voice ??
      payload.voices?.reminder ??
      undefined;
    const phoneNumber = String(
      payload.phoneNumber ??
        payload.phone_number ??
        payload.callingNumber ??
        payload.callPhoneNumber ??
        ''
    ).trim();
    // Leave the property undefined when absent so an older client cannot wipe
    // the stored agent; an explicit empty value clears the selection.
    const agentId =
      payload.agentId ??
      payload.callAgentId ??
      payload.agent_id ??
      payload.call_agent_id;
    const followupAgentId =
      payload.followupAgentId ??
      payload.followup_agent_id ??
      payload.callAgentFollowup ??
      payload.call_agent_followup;
    const reminderAgentId =
      payload.reminderAgentId ??
      payload.reminder_agent_id ??
      payload.callAgentReminder ??
      payload.call_agent_reminder;
    const reminderPrompt =
      payload.reminderPrompt ??
      payload.reminder_prompt ??
      payload.callReminderPrompt;
    const followupPrompt =
      payload.followupPrompt ??
      payload.followup_prompt ??
      payload.callFollowupPrompt;
    const followupAgentName =
      payload.followupAgentName ??
      payload.followup_agent_name ??
      payload.followupName ??
      payload.agentNames?.followup;
    const reminderAgentName =
      payload.reminderAgentName ??
      payload.reminder_agent_name ??
      payload.reminderName ??
      payload.agentNames?.reminder;

    if (!uid && !email) {
      sendJson(res, 400, { success: false, error: 'uid or email is required.' });
      return;
    }
    if (!phoneNumber) {
      sendJson(res, 400, {
        success: false,
        error: 'Choose a calling number before finalizing Voice Calls.',
      });
      return;
    }
    if (!voice && !followupVoice && !reminderVoice) {
      sendJson(res, 400, { success: false, error: 'Select a DialNexa voice for each agent before finalizing Voice Calls.' });
      return;
    }

    try {
      const result = await saveCallCredentials(env, {
        uid,
        email,
        apiKey,
        phoneNumber,
        voice,
        followupVoice,
        reminderVoice,
        agentId,
        followupAgentId,
        reminderAgentId,
        reminderPrompt,
        followupPrompt,
        followupAgentName,
        reminderAgentName,
      });
      sendJson(res, 200, result);
    } catch (error) {
      errorResponse(res, error);
    }
    return;
  }

  if (req.method === 'DELETE') {
    let payload = {};
    try {
      const raw = await readJsonBody(req);
      payload = raw ? JSON.parse(raw) : {};
    } catch {
      sendJson(res, 400, { success: false, error: 'Invalid JSON body.' });
      return;
    }

    const query = Object.fromEntries(readQuery(req));
    const { uid, email } = identity({ ...payload, ...query });
    if (!uid && !email) {
      sendJson(res, 400, { success: false, error: 'uid or email is required.' });
      return;
    }

    const rawKeyOnly = payload.keyOnly ?? payload.key_only ?? query.keyOnly ?? query.key_only;
    const keyOnly = rawKeyOnly === true || rawKeyOnly === 'true' || rawKeyOnly === '1';

    try {
      const result = await clearCallCredentials(env, { uid, email }, { keyOnly });
      sendJson(res, 200, result);
    } catch (error) {
      errorResponse(res, error);
    }
    return;
  }

  res.setHeader('Allow', 'GET, POST, DELETE, OPTIONS');
  sendJson(res, 405, { success: false, error: 'Method not allowed.' });
}
