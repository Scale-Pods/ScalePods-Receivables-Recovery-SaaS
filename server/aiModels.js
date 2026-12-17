import { getCredentialsSupabaseClient } from './aiCredentials.js';

const UI_PROVIDER = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  claude: 'Anthropic',
  gemini: 'Google Gemini',
  google: 'Google Gemini',
  'google gemini': 'Google Gemini',
};

function toUiProvider(value) {
  return UI_PROVIDER[String(value || '').trim().toLowerCase()] || null;
}

export function parseAiModelRows(raw) {
  let rows = raw;
  if (typeof rows === 'string') {
    try {
      rows = JSON.parse(rows);
    } catch {
      return {};
    }
  }
  if (!Array.isArray(rows)) return {};

  const map = {};
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const provider = toUiProvider(row.provider);
    const model = String(row.model_name || row.model || row.name || '').trim();
    if (!provider || !model) continue;
    if (!map[provider]) map[provider] = [];
    if (!map[provider].includes(model)) map[provider].push(model);
  }
  return map;
}

export async function getAiModelCatalog(env) {
  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) return {};

  try {
    // Prefer the configured row (id=1); fall back to the first row.
    let { data, error } = await supabase
      .from('Miscellaneous')
      .select('"AI Models"')
      .eq('id', 1)
      .maybeSingle();

    if (error || !data) {
      const res = await supabase
        .from('Miscellaneous')
        .select('"AI Models"')
        .order('id', { ascending: true })
        .limit(1)
        .maybeSingle();
      data = res.data;
      error = res.error;
    }

    if (error || !data) return {};
    return parseAiModelRows(data['AI Models']);
  } catch {
    return {};
  }
}
