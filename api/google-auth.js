import { handleGoogleAuth } from '../server/googleAuth.js';

/**
 * Same-origin Vercel serverless endpoint for direct Google Sign-In / Sign-Up.
 */
export default async function handler(req, res, env = process.env) {
  return handleGoogleAuth(req, res, env);
}
