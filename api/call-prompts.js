import { getDefaultCallPrompts, getSavedCallPrompts, customizeCallPrompt } from '../server/callPrompts.js';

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

function readQuery(req) {
  try { return new URL(req.url || '/', 'http://localhost').searchParams; } catch { return new URLSearchParams(); }
}

async function readJsonBody(req) {
  if (typeof req.body === 'string') return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  if (req.body && typeof req.body === 'object') return JSON.stringify(req.body);
  if (req.readableEnded) return '';
  return await new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; if (body.length > 100_000) { reject(new Error('Request body too large.')); req.destroy(); } });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function identity(input) {
  const uid = String(input.uid ?? input.customer_uid ?? input.customerUid ?? input.userId ?? '').trim();
  const email = String(input.email ?? input.userEmail ?? '').trim();
  return { uid, email };
}

export default async function handler(req, res, env = process.env) {
  setCorsHeaders(res);
  if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }

  if (req.method === 'GET') {
    const q = readQuery(req);
    const { uid, email } = identity({ uid: q.get('uid'), email: q.get('email') });
    try {
      const [defaults, saved] = await Promise.all([
        getDefaultCallPrompts(env),
        getSavedCallPrompts(env, { uid, email }),
      ]);
      sendJson(res, 200, { success: true, defaults, saved });
    } catch (error) {
      sendJson(res, 500, { success: false, error: error?.message || 'Could not load call prompts.' });
    }
    return;
  }

  if (req.method === 'POST') {
    let payload;
    try { payload = JSON.parse((await readJsonBody(req)) || '{}'); } catch {
      sendJson(res, 400, { success: false, error: 'Invalid JSON body.' });
      return;
    }
    const { uid, email } = identity(payload);
    const action = String(payload.action || '').trim();
    if (action !== 'customize') {
      sendJson(res, 400, { success: false, error: 'Unsupported action.' });
      return;
    }
    try {
      const prompt = await customizeCallPrompt(env, {
        uid,
        email,
        which: payload.which,
        currentPrompt: payload.currentPrompt,
        instruction: payload.instruction,
        agentName: payload.agentName ?? payload.agent_name,
      });
      sendJson(res, 200, { success: true, prompt });
    } catch (error) {
      const msg = error?.message || 'Could not customize the prompt.';
      const status = /Connect your AI model/i.test(msg) ? 400 : 500;
      sendJson(res, status, { success: false, error: msg });
    }
    return;
  }

  res.setHeader('Allow', 'GET, POST, OPTIONS');
  sendJson(res, 405, { success: false, error: 'Method not allowed.' });
}
