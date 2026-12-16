/**
 * Default call prompt templates live in `public."Miscellaneous"` (single/shared row).
 * Per-account customized prompts are stored on `public."Credentials"`.
 */
import { getCredentialsSupabaseClient, findCredentialRow, loadAiCredentials } from './aiCredentials.js';
import { requestModelText } from './aiProvider.js';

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

export async function customizeCallPrompt(env, { uid, email, which, currentPrompt, instruction } = {}) {
  const kind = which === 'followup' ? 'followup' : 'reminder';
  const base = String(currentPrompt || '').trim();
  const change = String(instruction || '').trim();

  if (!change) throw new Error('Tell the AI what you want to change in the prompt.');
  if (!base) throw new Error('There is no prompt to customize yet.');

  const creds = await loadAiCredentials(env, { uid, email });
  if (!creds || !creds.apiKey) {
    throw new Error('Connect your AI model/key in Configure Channels (AI) before using AI customization.');
  }

  const system = `You rewrite voice-call scripts for a receivables recovery assistant.
Return ONLY the revised script text. No explanations, no markdown fences, no preamble.
Preserve the intent and all important variables/placeholders. Apply only the requested change.`;
  const prompt = `Script type: ${kind} call
Current script:
"""
${base}
"""

Requested change:
"""
${change}
"""

Rewrite the script with ONLY that change applied. Return the full updated script only.`;

  const text = await requestModelText({
    provider: creds.provider,
    model: creds.model,
    apiKey: creds.apiKey,
    prompt: `${system}\n\n${prompt}`,
    maxTokens: 1200,
    temperature: 0.4,
  });

  const cleaned = String(text || '').trim();
  if (!cleaned) throw new Error('The AI returned an empty prompt. Try again.');
  return cleaned;
}
