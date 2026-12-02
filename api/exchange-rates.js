import { fetchLiveRates } from '../server/fxRates.js';

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

export default async function handler(req, res, env) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }

  try {
    const forceRefresh = req.url?.includes('refresh=1') || false;
    const snapshot = await fetchLiveRates({ forceRefresh, env });
    sendJson(res, 200, {
      success: true,
      base: snapshot.base,
      rates: snapshot.rates,
      source: snapshot.source,
      provider: snapshot.provider,
      updatedAt: snapshot.updatedAt,
    });
  } catch (error) {
    console.error('Exchange rates handler failed:', error);
    sendJson(res, 500, {
      success: false,
      error: error?.message || 'Unable to load exchange rates.',
    });
  }
}
