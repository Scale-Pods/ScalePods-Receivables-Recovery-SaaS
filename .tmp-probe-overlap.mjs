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
    return { status: res.status, text: text.slice(0, 200) };
  }
}

const std = (await get('/v1/voices?page=1&limit=50')).json;
const s2s = (await get('/v1/voices/s2s')).json;

const stdByName = new Map(std.map((v) => [String(v.name).toLowerCase(), v]));
const nameOnly = s2s.filter((v) => stdByName.has(String(v.name).toLowerCase()));
console.log('NAME_ONLY_OVERLAP:', nameOnly.length);
for (const voice of nameOnly.slice(0, 20)) {
  console.log('  ', voice.name, voice.provider, '->', stdByName.get(String(voice.name).toLowerCase()).provider);
}

const firstS2S = s2s[0];
const detail = await get(`/v1/voices/${firstS2S.id}`);
console.log('S2S_DETAIL_STATUS:', detail.status);
console.log(
  'S2S_DETAIL_BODY:',
  JSON.stringify(detail.json).slice(0, 300)
);

const withLlm = await get('/v1/llms');
const llmRows = Array.isArray(withLlm.json)
  ? withLlm.json
  : withLlm.json?.data?.llms || withLlm.json?.data || [];
console.log('LLMS_STATUS:', withLlm.status, 'COUNT:', Array.isArray(llmRows) ? llmRows.length : 'n/a');
if (Array.isArray(llmRows)) {
  for (const llm of llmRows.slice(0, 10)) {
    console.log('  LLM:', JSON.stringify({ id: llm.id, name: llm.name, provider: llm.provider, pipeline: llm.pipeline }));
  }
}
