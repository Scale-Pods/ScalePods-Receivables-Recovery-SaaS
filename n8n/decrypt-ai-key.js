/**
 * n8n Code node — decrypt a ScalePods AI key stored as:
 *   enc:v1:<iv base64>:<auth tag base64>:<ciphertext base64>
 *
 * Code node settings:
 *   Mode: "Run Once for All Items"
 *
 * Input (any of these fields on an item):
 *   ai_key | encrypted_key | encrypted | value     -> the enc:v1 string
 *   ai_secret | secrets[] | ai_secret_previous     -> optional extra secrets
 *   (a plain string item is treated as the encrypted key)
 *
 * Secrets are resolved in this order:
 *   1. Fields on the item (ai_secret, secrets[], ai_secret_previous)
 *   2. n8n variables ($vars.<NAME>)
 *   3. Environment variables ($env / process.env)
 *   4. Same fixed candidates as server/aiCredentials.js
 *
 * Self-hosted n8n needs these enabled to read env vars / node:crypto:
 *   N8N_BLOCK_ENV_ACCESS_IN_NODE=false
 *   NODE_FUNCTION_ALLOW_BUILTIN=crypto
 * If env access is blocked, pass the secret via an item field or $vars instead.
 *
 * Output per item:
 *   { api_key, decrypted, matched_secret, secret_index, rotated, error }
 *
 * WARNING: api_key is plaintext. n8n saves node output in execution history,
 * so disable saving successful executions or keep this workflow private.
 */

const ENC_PREFIX = 'enc:v1:';

function readEnv(name) {
  try {
    if (typeof $env !== 'undefined' && $env && $env[name]) return String($env[name]);
  } catch {}
  try {
    if (typeof $vars !== 'undefined' && $vars && $vars[name]) return String($vars[name]);
  } catch {}
  try {
    if (typeof process !== 'undefined' && process && process.env && process.env[name]) {
      return String(process.env[name]);
    }
  } catch {}
  return '';
}

function splitList(value) {
  return String(value == null ? '' : value).split(/[\n,;]+/);
}

function buildCandidates(json) {
  const candidates = [];
  const add = (name, value) => {
    const secret = String(value == null ? '' : value).trim();
    if (!secret) return;
    if (candidates.some((entry) => entry.secret === secret)) return;
    candidates.push({ name, secret });
  };
  const addList = (name, value) => splitList(value).forEach((entry) => add(name, entry));

  // 1. Explicit values supplied on the input item.
  add('item.ai_secret', json.ai_secret);
  addList('item.ai_secret_previous', json.ai_secret_previous);
  if (Array.isArray(json.secrets)) {
    json.secrets.forEach((entry) => add('item.secrets', entry));
  } else {
    addList('item.secrets', json.secrets);
  }

  // 2. Same order as server/aiCredentials.js -> getDecryptionSecrets().
  add('AI_CREDENTIALS_SECRET', readEnv('AI_CREDENTIALS_SECRET'));
  add('AI_KEY_ENCRYPTION_SECRET', readEnv('AI_KEY_ENCRYPTION_SECRET'));
  addList('AI_CREDENTIALS_SECRET_PREVIOUS', readEnv('AI_CREDENTIALS_SECRET_PREVIOUS'));
  addList('AI_CREDENTIALS_SECRETS', readEnv('AI_CREDENTIALS_SECRETS'));
  add('SUPABASE_SERVICE_ROLE_KEY', readEnv('SUPABASE_SERVICE_ROLE_KEY'));
  add('PASSWORD_RESET_SECRET', readEnv('PASSWORD_RESET_SECRET'));
  add('DRAFT_SIGNING_SECRET', readEnv('DRAFT_SIGNING_SECRET'));

  return candidates;
}

function base64ToBytes(value) {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(value, 'base64'));
  }
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

let nodeCrypto = null;
try {
  nodeCrypto = require('node:crypto');
} catch {
  nodeCrypto = null;
}

function parseEncrypted(value) {
  const parts = value.slice(ENC_PREFIX.length).split(':');
  const [ivB64, tagB64, dataB64] = parts;
  if (!ivB64 || !tagB64 || !dataB64) {
    throw new Error('Malformed enc:v1 value.');
  }
  return { ivB64, tagB64, dataB64 };
}

function decryptWithNodeCrypto(value, secret) {
  const { ivB64, tagB64, dataB64 } = parseEncrypted(value);
  const key = nodeCrypto.createHash('sha256').update(secret, 'utf8').digest();
  const decipher = nodeCrypto.createDecipheriv('aes-256-gcm', key, base64ToBytes(ivB64));
  decipher.setAuthTag(base64ToBytes(tagB64));
  return Buffer.concat([
    decipher.update(base64ToBytes(dataB64)),
    decipher.final(),
  ]).toString('utf8');
}

async function decryptWithWebCrypto(value, secret) {
  const webcrypto = globalThis.crypto;
  if (!webcrypto || !webcrypto.subtle) {
    throw new Error(
      'No crypto available. Enable node:crypto in n8n (NODE_FUNCTION_ALLOW_BUILTIN=crypto).'
    );
  }

  const { ivB64, tagB64, dataB64 } = parseEncrypted(value);
  const iv = base64ToBytes(ivB64);
  const tag = base64ToBytes(tagB64);
  const data = base64ToBytes(dataB64);

  // WebCrypto expects ciphertext || authTag as one buffer.
  const ciphertext = new Uint8Array(data.length + tag.length);
  ciphertext.set(data, 0);
  ciphertext.set(tag, data.length);

  const digest = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  const key = await webcrypto.subtle.importKey(
    'raw',
    digest,
    { name: 'AES-GCM' },
    false,
    ['decrypt']
  );
  const plain = await webcrypto.subtle.decrypt(
    { name: 'AES-GCM', iv, tagLength: 128 },
    key,
    ciphertext
  );
  return new TextDecoder().decode(plain);
}

async function decryptValue(value, secret) {
  if (nodeCrypto) return decryptWithNodeCrypto(value, secret);
  return decryptWithWebCrypto(value, secret);
}

const items = $input.all();
const results = [];

for (const item of items) {
  const json = item && item.json ? item.json : {};
  const raw =
    typeof item?.json === 'string'
      ? item.json
      : json.ai_key ?? json.encrypted_key ?? json.encrypted ?? json.value ?? '';
  const encrypted = String(raw == null ? '' : raw).trim();
  const candidates = buildCandidates(json);

  if (!encrypted) {
    results.push({
      json: {
        ...json,
        api_key: '',
        decrypted: false,
        matched_secret: '',
        secret_index: -1,
        rotated: false,
        error: 'No encrypted key found on this item.',
      },
    });
    continue;
  }

  // Legacy values were stored unencrypted; return them as-is.
  if (!encrypted.startsWith(ENC_PREFIX)) {
    results.push({
      json: {
        ...json,
        api_key: encrypted,
        decrypted: true,
        matched_secret: 'plaintext',
        secret_index: -1,
        rotated: false,
        error: '',
      },
    });
    continue;
  }

  if (!candidates.length) {
    results.push({
      json: {
        ...json,
        api_key: '',
        decrypted: false,
        matched_secret: '',
        secret_index: -1,
        rotated: false,
        error:
          'No candidate secrets available. Set AI_CREDENTIALS_SECRET (or pass ai_secret on the item / $vars).',
      },
    });
    continue;
  }

  let apiKey = '';
  let matched = '';
  let matchedIndex = -1;
  let lastError = '';

  for (let index = 0; index < candidates.length; index += 1) {
    try {
      apiKey = await decryptValue(encrypted, candidates[index].secret);
      matched = candidates[index].name;
      matchedIndex = index;
      break;
    } catch (error) {
      lastError = error && error.message ? error.message : String(error);
    }
  }

  if (!apiKey) {
    results.push({
      json: {
        ...json,
        api_key: '',
        decrypted: false,
        matched_secret: '',
        secret_index: -1,
        rotated: false,
        error:
          'No configured secret could decrypt this key. Add the original secret to AI_CREDENTIALS_SECRET_PREVIOUS or ai_secret. ' +
          (lastError ? `Last error: ${lastError}` : ''),
      },
    });
    continue;
  }

  const primary = String(readEnv('AI_CREDENTIALS_SECRET') || '').trim();
  const used = candidates[matchedIndex];
  const rotated = Boolean(primary) && used && used.secret !== primary;

  results.push({
    json: {
      ...json,
      api_key: apiKey,
      decrypted: true,
      matched_secret: matched,
      secret_index: matchedIndex,
      rotated,
      error: '',
    },
  });
}

return results;
