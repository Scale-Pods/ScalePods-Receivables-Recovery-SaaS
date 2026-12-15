import type { UserAccount, PlanTierType } from '../types/auth';

export interface AuthFlowDeps {
  validateWorkEmail: (email: string) => {
    isValid: boolean;
    domain: string;
    rootDomain?: string;
    error?: string;
  };
  resolveDomainSeatPlan: (
    tiers: Array<string | null | undefined>,
    fallbackCount?: number
  ) => { tier: string; seats: number };
  hasUnlimitedDomainSeats: (domain: string) => boolean;
  hashPassword: (password: string) => Promise<string>;
  getCurrencyCode: (value: unknown, fallback?: string) => string;
}

export function generateUnusablePassword(): string;
export function companyNameFromEmail(email: string): string;
export function defaultAvatarLogo(fullName: string): string;
export function stashPendingSignupProfile(
  email: string,
  profile: {
    fullName: string;
    companyName: string;
    companyLogo?: string | null;
    currency?: string;
  }
): void;
export function consumePendingSignupProfile(email: string): {
  fullName?: string;
  companyName?: string;
  companyLogo?: string | null;
  currency?: string;
} | null;

export function findCredentialRow(
  supabase: any,
  params: { email?: string; uid?: string }
): Promise<any | null>;

export function ensureCredentialProfileForAuthUser(
  supabase: any,
  authUser: any,
  deps: AuthFlowDeps,
  overrides?: {
    email?: string;
    fullName?: string;
    companyName?: string;
    companyLogo?: string | null;
    currency?: string;
  }
): Promise<{ account: UserAccount | null; error: string | null }>;

export function completeAuthCallbackFlow(
  supabase: any,
  urlString: string,
  deps: AuthFlowDeps
): Promise<{ account: UserAccount | null; error: string | null }>;
