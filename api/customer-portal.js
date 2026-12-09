import { handleCustomerPortal } from '../server/customerPortal.js';

/**
 * Public 24-hour tokenized Customer Portal API + n8n link generator.
 * All DB reads/writes stay server-side scoped to the signed token claims.
 */
export default async function handler(req, res, env = process.env) {
  return handleCustomerPortal(req, res, env);
}
