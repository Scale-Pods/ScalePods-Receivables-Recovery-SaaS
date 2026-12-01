import { handleForgotPassword } from '../server/passwordReset.js';

/**
 * Same-origin endpoint used by the "Forgot password?" modal action.
 * The handler always returns a generic message so account existence is hidden.
 */
export default async function handler(req, res, env = process.env) {
  return handleForgotPassword(req, res, env);
}
