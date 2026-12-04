import fs from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { decryptAiKey } from './server/aiCredentials.js';

const source = fs.readFileSync('.env', 'utf8');
const env = {};
for (const line of source.split(/\r?\n/)) {
  const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (match) env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
}
const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const { data } = await supabase
  .from('Credentials')
  .select('call_key')
  .not('call_key', 'is', null)
  .limit(1);
const apiKey = decryptAiKey(data[0].call_key, env);

async function get(path) {
  const res = await fetch(`https://api.dialnexa.com${path}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  const rows = Array.isArray(json) ? json : json?.data?.voices || json?.data || [];
  console.log(`\n=== ${path} => ${res.status} ===`);
  if (Array.isArray(rows) && rows.length) {
    console.log('COUNT:', rows.length);
    console.log('KEYS:', Object.keys(rows[0]).sort().join(','));
    console.log('FIRST:', JSON.stringify(rows[0]).slice(0, 420));
    console.log('WITH_RECORDING:', rows.filter((v) => v && v.recording).length);
    const sample = rows.find((v) => v && v.recording);
    if (sample) console.log('RECORDING_SAMPLE:', sample.recording);
  } else {
    console.log('BODY:', text.slice(0, 360).replace(/\s+/g, ' '));
  }
}

await get('/v1/organization-voices');
await get('/v1/organization-voices?limit=50');
await get('/v1/organization-voices?limit=50&provider=elevenlabs');
await get('/v1/voices?limit=50&provider=elevenlabs');
await get('/v1/voices?limit=50&provider=cartesia');
await get('/v1/voices?limit=50&provider=ultravox');
