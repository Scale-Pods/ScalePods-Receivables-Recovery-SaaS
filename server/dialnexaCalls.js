/**
 * DialNexa outbound call helper (used for "Test call" and entity dispatch).
 *
 * Places a call via POST https://api.dialnexa.com/v1/calls using the tenant's
 * decrypted `Credentials.call_key` (or a submitted key for a single request).
 * Phone numbers are normalized to E.164 and `phone_number_id`,
 * `dynamic_variables` and `metadata` are forwarded when supplied. Test calls
 * carry `is_test_call: true` in metadata so the webhook never mutates CRM data.
 *
 * The API key is never returned to the client.
 */

import { formatE164PhoneNumber, placeDialnexaCall, resolveDialnexaCredential } from './dialnexaClient.js';

function objectValue(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

export async function placeDialnexaTestCall(
  env,
  {
    uid,
    email,
    apiKey,
    agentId,
    phoneNumber,
    agentVersionNumber = 1,
    phoneNumberId,
    dynamicVariables,
    metadata,
    countryISO,
    isTestCall = true,
  } = {}
) {
  const { apiKey: key } = await resolveDialnexaCredential(env, { uid, email }, { apiKey });
  if (!key) {
    throw new Error('No DialNexa API key is saved for this account. Add one in Voice Calls setup first.');
  }

  const normalizedPhone = formatE164PhoneNumber(phoneNumber, countryISO);
  if (!normalizedPhone) {
    throw new Error('Enter a valid phone number in E.164 format (for example +919876543210).');
  }

  const baseMetadata = objectValue(metadata) ? { ...metadata } : {};
  if (isTestCall) baseMetadata.is_test_call = true;

  return placeDialnexaCall(
    key,
    {
      agent_id: agentId,
      phone_number: normalizedPhone,
      agent_version_number: agentVersionNumber,
      phone_number_id: phoneNumberId,
      dynamic_variables: dynamicVariables,
      metadata: baseMetadata,
    },
    { env }
  );
}
