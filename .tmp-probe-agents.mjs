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
  try {
    return { status: res.status, json: JSON.parse(text) };
  } catch {
    return { status: res.status, text: text.slice(0, 300) };
  }
}

const agents = await get('/v1/agents');
console.log('AGENTS_STATUS:', agents.status);
const agentPayload = agents.json;
const agentRows = Array.isArray(agentPayload)
  ? agentPayload
  : agentPayload?.data || agentPayload?.agents || agentPayload?.items || [];
console.log('AGENTS_KEYS:', agentPayload && !Array.isArray(agentPayload) ? Object.keys(agentPayload).join(',') : 'array');
console.log('AGENT_COUNT:', Array.isArray(agentRows) ? agentRows.length : 'n/a');
for (const agent of (Array.isArray(agentRows) ? agentRows : []).slice(0, 5)) {
  console.log(
    'AGENT:',
    JSON.stringify({
      id: agent.id,
      name: agent.name,
      pipeline: agent.pipeline,
      voice_id: agent.voice_id,
      voiceId: agent.voiceId,
      voice_model_id: agent.voice_model_id,
      mode: agent.mode,
    })
  );
}
if (!agentRows.length) console.log('AGENTS_BODY:', JSON.stringify(agents.json).slice(0, 500));

const s2s = await get('/v1/voices/s2s');
const s2sRows = Array.isArray(s2s.json) ? s2s.json : [];
console.log('S2S_STATUS:', s2s.status, 'COUNT:', s2sRows.length);
console.log('S2S_PROVIDERS:', [...new Set(s2sRows.map((v) => v.provider))].join(','));
console.log(
  'S2S_NAMES:',
  s2sRows.slice(0, 12).map((v) => `${v.name}/${v.provider}`).join(' | ')
);

const std = await get('/v1/voices?page=1&limit=50');
const stdRows = Array.isArray(std.json) ? std.json : [];
console.log('STD_STATUS:', std.status, 'COUNT:', stdRows.length);
console.log('STD_PROVIDERS:', [...new Set(stdRows.map((v) => v.provider))].join(','));

