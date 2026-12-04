/**
 * Provider-agnostic text generation for the invoice extraction agent, the risk
 * agent and the assistant relay.
 *
 * A client can connect their own OpenAI / Anthropic / Google Gemini key and
 * model from the dashboard. Those credentials are resolved server-side and
 * never sent back to the browser.
 */

const ANTHROPIC_VERSION = '2023-06-01';

export const DEFAULT_MODELS = {
  anthropic: 'claude-sonnet-4-6',
  openai: 'gpt-4o-mini',
  google: 'gemini-2.0-flash',
};

export const PROVIDER_LABELS = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google Gemini',
};

export function providerLabel(provider) {
  return PROVIDER_LABELS[normalizeProvider(provider)] || 'Anthropic';
}

/** Infer the provider from a model id (gpt-*, claude-*, gemini-*). */
export function inferProviderFromModel(model) {
  const text = String(model || '').trim().toLowerCase();
  if (!text) return 'anthropic';
  if (text.startsWith('claude')) return 'anthropic';
  if (/^(ft:|gpt-|o1|o3|o4|chatgpt|text-davinci)/.test(text)) return 'openai';
  if (text.startsWith('gemini') || text.startsWith('models/gemini')) return 'google';
  return 'anthropic';
}

/** Accept display names ("Google Gemini"), aliases and canonical ids. */
export function normalizeProvider(value, model = '') {
  const text = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ');

  if (!text) return inferProviderFromModel(model);
  if (text.includes('open')) return 'openai';
  if (text.includes('anthropic') || text.includes('claude')) return 'anthropic';
  if (text.includes('google') || text.includes('gemini') || text.includes('vertex')) return 'google';
  return inferProviderFromModel(model);
}

function cleanBase64(value) {
  return String(value || '')
    .replace(/^data:[^;]+;base64,/, '')
    .replace(/\s/g, '');
}

/**
 * Normalize the block shapes produced by `normalizePreparedBlocks` /
 * `buildDocumentBlocks` into a small neutral representation.
 */
export function toNeutralBlocks(blocks) {
  if (!Array.isArray(blocks)) return [];

  return blocks
    .map((block) => {
      if (!block || typeof block !== 'object') return null;

      if (block.type === 'text' && typeof block.text === 'string') {
        return { type: 'text', text: block.text };
      }

      const source = block.source && typeof block.source === 'object' ? block.source : null;
      const rawMediaType = source?.media_type || source?.mediaType || block.media_type || block.mediaType;
      const rawData = source?.data ?? block.data;
      const data = cleanBase64(rawData);
      if (!data) return null;

      const mediaType = String(rawMediaType || 'application/octet-stream').toLowerCase();
      const isDocument = block.type === 'document' || mediaType === 'application/pdf';
      return {
        type: isDocument ? 'document' : 'image',
        mediaType: isDocument && mediaType === 'application/octet-stream' ? 'application/pdf' : mediaType,
        data,
      };
    })
    .filter(Boolean);
}

function anthropicBlocks(blocks, prompt) {
  const content = blocks.map((block) => {
    if (block.type === 'text') return { type: 'text', text: block.text };
    return {
      type: block.type === 'document' ? 'document' : 'image',
      source: { type: 'base64', media_type: block.mediaType, data: block.data },
    };
  });
  if (prompt) content.push({ type: 'text', text: prompt });
  return content;
}

function openAiParts(blocks, prompt) {
  const content = blocks.map((block) => {
    if (block.type === 'text') return { type: 'text', text: block.text };
    if (block.type === 'document') {
      return {
        type: 'file',
        file: {
          filename: 'invoice.pdf',
          file_data: `data:${block.mediaType || 'application/pdf'};base64,${block.data}`,
        },
      };
    }
    return {
      type: 'image_url',
      image_url: { url: `data:${block.mediaType || 'image/png'};base64,${block.data}` },
    };
  });
  if (prompt) content.push({ type: 'text', text: prompt });
  return content;
}

function geminiParts(blocks, prompt) {
  const parts = blocks.map((block) => {
    if (block.type === 'text') return { text: block.text };
    return { inline_data: { mime_type: block.mediaType, data: block.data } };
  });
  if (prompt) parts.push({ text: prompt });
  return parts;
}

function readOpenAiText(data) {
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.type === 'text' ? part.text : ''))
      .filter(Boolean)
      .join('\n')
      .trim();
  }
  return '';
}

function readGeminiText(data) {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .map((part) => (typeof part?.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n')
    .trim();
}

async function requestAnthropic({ model, apiKey, blocks, prompt, maxTokens, temperature }) {
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      ...(typeof temperature === 'number' ? { temperature } : {}),
      messages: [{ role: 'user', content: anthropicBlocks(blocks, prompt) }],
    }),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      data?.error?.message || data?.message || `Anthropic request failed (${response.status})`
    );
  }

  const text = (data?.content || [])
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim();

  if (!text) throw new Error('Anthropic returned an empty response.');
  return text;
}

async function requestOpenAi({ model, apiKey, blocks, prompt, maxTokens, temperature }) {
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      max_completion_tokens: maxTokens,
      ...(typeof temperature === 'number' ? { temperature } : {}),
      messages: [{ role: 'user', content: openAiParts(blocks, prompt) }],
    }),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      data?.error?.message || data?.message || `OpenAI request failed (${response.status})`
    );
  }

  const text = readOpenAiText(data);
  if (!text) {
    throw new Error(data?.choices?.[0]?.message?.refusal || 'OpenAI returned an empty response.');
  }
  return text;
}

async function requestGemini({ model, apiKey, blocks, prompt, maxTokens, temperature }) {
  const modelId = String(model || DEFAULT_MODELS.google).replace(/^models\//, '');
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent`,
    {
      method: 'POST',
      headers: {
        'x-goog-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: geminiParts(blocks, prompt) }],
        generationConfig: {
          maxOutputTokens: maxTokens,
          ...(typeof temperature === 'number' ? { temperature } : {}),
        },
      }),
    }
  );

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      data?.error?.message || data?.message || `Gemini request failed (${response.status})`
    );
  }

  const text = readGeminiText(data);
  if (!text) throw new Error('Gemini returned an empty response.');
  return text;
}

/**
 * Send content blocks plus a text prompt to the selected provider and return
 * the plain text reply.
 */
export async function requestModelText({
  provider,
  model,
  apiKey,
  blocks = [],
  prompt = '',
  maxTokens = 2500,
  temperature,
}) {
  const resolvedProvider = normalizeProvider(provider, model);
  const resolvedModel = String(model || '').trim() || DEFAULT_MODELS[resolvedProvider] || DEFAULT_MODELS.anthropic;
  const key = String(apiKey || '').trim();

  if (!key) {
    throw new Error(
      `${providerLabel(resolvedProvider)} API key is not configured for this account.`
    );
  }

  const args = {
    model: resolvedModel,
    apiKey: key,
    blocks: toNeutralBlocks(blocks),
    prompt,
    maxTokens,
    temperature,
  };

  if (resolvedProvider === 'openai') return requestOpenAi(args);
  if (resolvedProvider === 'google') return requestGemini(args);
  return requestAnthropic(args);
}
