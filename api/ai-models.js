import { getAiModelCatalog } from '../server/aiModels.js';

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type');
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

export default async function handler(req, res, env = process.env) {
  setCorsHeaders(res);
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET, OPTIONS');
    sendJson(res, 405, { success: false, error: 'Method not allowed.' });
    return;
  }

  try {
    const models = await getAiModelCatalog(env);
    sendJson(res, 200, { success: true, models });
  } catch (error) {
    sendJson(res, 500, { success: false, error: error?.message || 'Could not load AI models.' });
  }
}
