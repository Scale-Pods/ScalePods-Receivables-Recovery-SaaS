/**
 * Default call prompt templates live in `public."Miscellaneous"` (single/shared row).
 * Per-account customized prompts are stored on `public."Credentials"`.
 */
import { getCredentialsSupabaseClient, findCredentialRow, loadAiCredentials } from './aiCredentials.js';
import { requestModelText } from './aiProvider.js';
import {
  applyAgentIdentityToPrompt,
  sanitizeAgentName,
} from '../src/lib/agentIdentity.mjs';

function text(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return String(value).trim();
    }
  }
  return '';
}

function readPromptFromRow(row, which) {
  if (!row || typeof row !== 'object') return '';
  if (which === 'reminder') {
    return text(
      row.call_reminderprompt,
      row.call_reminder_prompt,
      row['call_reminderprompt'],
      row['call_reminder_prompt']
    );
  }
  return text(
    row.call_followupprompt,
    row.call_followup_prompt,
    row['call_followupprompt'],
    row['call_followup_prompt']
  );
}

function extractTemplateTokens(value) {
  return String(value || '').match(/\{\{[^{}]+\}\}/g) || [];
}

function sameTokenMultiset(a, b) {
  const count = (arr) => {
    const map = new Map();
    for (const token of arr) map.set(token, (map.get(token) || 0) + 1);
    return map;
  };
  const left = count(a);
  const right = count(b);
  if (left.size !== right.size) return false;
  for (const [token, value] of left) {
    if (right.get(token) !== value) return false;
  }
  return true;
}

function assertVariablesPreserved(original, updated) {
  const before = extractTemplateTokens(original);
  const after = extractTemplateTokens(updated);
  if (sameTokenMultiset(before, after)) return updated;

  const missing = before.filter((token) => {
    const beforeCount = before.filter((t) => t === token).length;
    const afterCount = after.filter((t) => t === token).length;
    return afterCount < beforeCount;
  });
  const uniqueMissing = [...new Set(missing)];
  throw new Error(
    uniqueMissing.length
      ? `AI customization changed template variables. Restore these variables exactly: ${uniqueMissing.join(', ')}`
      : 'AI customization changed template variables. Variables/placeholders must stay exactly the same.'
  );
}

export async function getDefaultCallPrompts(env) {
  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) return { reminder: '', followup: '' };
  try {
    const { data, error } = await supabase
      .from('Miscellaneous')
      .select('*')
      .order('id', { ascending: true })
      .limit(1);
    if (error || !Array.isArray(data) || data.length === 0) {
      return { reminder: '', followup: '' };
    }
    const row = data[0] || {};
    return {
      reminder: readPromptFromRow(row, 'reminder'),
      followup: readPromptFromRow(row, 'followup'),
    };
  } catch {
    return { reminder: '', followup: '' };
  }
}

export async function getSavedCallPrompts(env, { uid, email } = {}) {
  const supabase = getCredentialsSupabaseClient(env);
  if (!supabase) return { reminder: '', followup: '' };
  try {
    const row = await findCredentialRow(supabase, { uid, email });
    return {
      reminder: readPromptFromRow(row, 'reminder'),
      followup: readPromptFromRow(row, 'followup'),
    };
  } catch {
    return { reminder: '', followup: '' };
  }
}

export async function customizeCallPrompt(
  env,
  { uid, email, which, currentPrompt, instruction, agentName } = {}
) {
  const kind = which === 'followup' ? 'followup' : 'reminder';
  const personaName = sanitizeAgentName(agentName);
  const base = String(currentPrompt || '').trim();
  const change = String(instruction || '').trim();

  if (!change) throw new Error('Tell the AI what you want to change in the prompt.');
  if (!base) throw new Error('There is no prompt to customize yet.');

  const creds = await loadAiCredentials(env, { uid, email });
  if (!creds || !creds.apiKey) {
    throw new Error('Connect your AI model/key in Configure Channels (AI) before using AI customization.');
  }

  const variables = [...new Set(extractTemplateTokens(base))];
  const variableRule = variables.length
    ? `Keep every template variable/placeholder EXACTLY as written and keep the same count: ${variables.join(', ')}. Do not remove, rename, translate, reformat, or change any {{...}} variable.`
    : 'There are no template variables; do not invent {{...}} placeholders.';

  const identityRule = personaName
    ? `The assistant's persona name is "${personaName}". Wherever the script names the assistant (greetings, self-introductions, voicemail), use "${personaName}" and never any other assistant name.`
    : '';

  const system = `You rewrite voice-call scripts for a receivables recovery assistant.
Return ONLY the revised script text. No explanations, no markdown fences, no preamble.
Apply ONLY the requested change (tone, way of speaking, wording, or adding content requested by the user).
Do not remove existing information unless the user explicitly asked to remove it.
${personaName ? `${identityRule}\n` : ''}${variableRule}`;

  const buildPrompt = (extra = '') => `Script type: ${kind} call
Current script:
"""
${base}
"""

Requested change:
"""
${change}
"""

${extra}Rewrite the script with ONLY that change applied. Keep all {{...}} variables unchanged. Return the full updated script only.`;

  const run = async (extra = '') =>
    String(
      await requestModelText({
        provider: creds.provider,
        model: creds.model,
        apiKey: creds.apiKey,
        prompt: `${system}\n\n${buildPrompt(extra)}`,
        maxTokens: 1200,
      }) || ''
    ).trim();

  const applyIdentity = (value) =>
    personaName ? applyAgentIdentityToPrompt(value, { name: personaName }) : value;

  let cleaned = applyIdentity(await run());
  if (!cleaned) throw new Error('The AI returned an empty prompt. Try again.');

  try {
    return assertVariablesPreserved(base, cleaned);
  } catch (error) {
    // One repair attempt: ask the model to restore the exact variables.
    cleaned = applyIdentity(
      await run(
        `The previous draft changed template variables. Restore every original {{...}} variable exactly as in the current script. Missing/changed variables: ${extractTemplateTokens(base).join(', ')}.\n`
      )
    );
    if (!cleaned) throw error;
    return assertVariablesPreserved(base, cleaned);
  }
}
