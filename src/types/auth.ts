export type PlanTierType = 'free' | 'basic' | 'growth' | 'enterprise';
export type UserRole = 'client' | 'developer' | 'owner';

export interface UserAccount {
  id?: string;
  customer_uid?: string;
  uid?: string;
  name: string;
  email: string;
  connected_email?: string;
  companyName: string;
  companyLogo?: string; // Base64 image data URL
  planTier: PlanTierType;
  billingCycle: 'monthly' | 'annual';
  planExpiresAt?: string;
  currency?: string;
  role?: UserRole;
  isOwner?: boolean;
  domain?: string;
  createdAt: string;
  authenticatedAt?: string;
}

export const STORAGE_KEY_USER = 'recovr_user_account';
export const STORAGE_KEY_USERS_DB = 'recovr_registered_users'; // Mock database of accounts
export const STORAGE_KEY_ROLE = 'recovr_active_role';
