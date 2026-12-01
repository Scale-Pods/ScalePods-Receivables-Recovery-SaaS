import { handleResetPassword } from '../server/passwordReset.js';

/**
 * Same-origin endpoint that validates the emailed one-time token and writes
 * the new PBKDF2 hash to the custom Credentials table.
 */
export default async function handler(req, res, env = process.env) {
  return handleResetPassword(req, res, env);
}
