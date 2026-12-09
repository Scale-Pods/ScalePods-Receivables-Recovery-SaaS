import { handleChangePassword } from '../server/passwordReset.js';

/**
 * Signed-in profile password change endpoint: verifies current password against
 * the custom Credentials table, updates the PBKDF2 hash, and records
 * `password_changed_at` to invalidate older sessions.
 */
export default async function handler(req, res, env = process.env) {
  return handleChangePassword(req, res, env);
}
