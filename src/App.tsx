import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Navbar } from './components/Navbar';
import { HeroSection } from './components/HeroSection';
import { ArchitectureSection } from './components/ArchitectureSection';
import { ComparisonTable } from './components/ComparisonTable';
import { PricingSection } from './components/PricingSection';
import { FaqSection } from './components/FaqSection';
import { Footer } from './components/Footer';
import { AuthModal } from './components/AuthModal';
import { TierPurchaseModal } from './components/TierPurchaseModal';
import { UserAccount, PlanTierType, STORAGE_KEY_USER } from './types/auth';
import { PricingPlan, pricingPlans } from './data/landingData';
import { DashboardView } from './dashboard/App';
import { isDashboardPath } from './dashboard/routes';
import {
  supabase,
  signOutUser,
  resolveAuthenticatedAccount,
  updatePlanTierInSupabase,
  fetchRemoteAccountState,
  isSupabaseConfigured,
} from './lib/supabase';
import { OAuthCallbackHandler } from './components/OAuthCallbackHandler';
import { GoogleAuthCallbackHandler } from './components/GoogleAuthCallbackHandler';
import { ResetPasswordPage } from './components/ResetPasswordPage';
import { LegalPage, type LegalDocType } from './components/LegalPage';
import { CustomerPortalPage } from './components/CustomerPortalPage';
import { AIChatWidget } from '@/components/ui/ai-chat-widget';
import { nextPlanExpiry } from './lib/planExpiry';

/**
 * Reads the cached session synchronously so the first render (and the initial
 * route guard) already knows whether the visitor is signed in. Returns null for
 * a missing, empty or malformed session. A cached account is only a UI hint;
 * the Supabase session is verified before the dashboard is shown.
 */
function readStoredUser(): UserAccount | null {
  try {
    const stored = localStorage.getItem(STORAGE_KEY_USER);
    if (!stored) return null;
    const parsed = JSON.parse(stored);
    if (!parsed || typeof parsed !== 'object' || !parsed.email) {
      localStorage.removeItem(STORAGE_KEY_USER);
      return null;
    }
    return parsed as UserAccount;
  } catch {
    try {
      localStorage.removeItem(STORAGE_KEY_USER);
    } catch {}
    return null;
  }
}

function clearCachedSession() {
  try {
    localStorage.removeItem(STORAGE_KEY_USER);
  } catch {}
}

function clearProtectedRoute() {
  if (isDashboardPath(window.location.pathname)) {
    window.history.replaceState({}, '', '/');
  }
}

function isAuthHandlingPath() {
  const path = window.location.pathname.toLowerCase();
  return path.startsWith('/auth/') || path === '/reset-password';
}

export function App() {
  // Theme state shared across Landing Page and Dashboard
  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      const storedTheme = localStorage.getItem('recovr_theme');
      if (storedTheme) return storedTheme === 'dark';
    } catch {}
    return true;
  });

  useEffect(() => {
    try {
      localStorage.setItem('recovr_theme', isDark ? 'dark' : 'light');
    } catch {}
    if (isDark) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [isDark]);

  // Navigation View: 'landing' (marketing site) | 'dashboard' (Recovery SaaS core system) | OAuth/reset handlers
  const [activeView, setActiveView] = useState<
    | 'landing'
    | 'dashboard'
    | 'oauth-callback'
    | 'google-auth-callback'
    | 'reset-password'
    | 'privacy-policy'
    | 'terms-of-service'
    | 'customer-portal'
  >('landing');

  // Auth state (hydrated synchronously from the cached session so protected
  // routes can be guarded on the very first render).
  const [currentUser, setCurrentUser] = useState<UserAccount | null>(() => readStoredUser());
  const [isAuthHydrating, setIsAuthHydrating] = useState(isSupabaseConfigured);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<'signup' | 'signin' | 'forgot'>('signup');

  // Latest auth value for event handlers/listeners that are registered once.
  const currentUserRef = useRef<UserAccount | null>(currentUser);
  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);

  const forceSignedOut = useCallback(() => {
    clearCachedSession();
    setCurrentUser(null);
    setIsPurchaseModalOpen(false);
    setActiveView('landing');
    clearProtectedRoute();
  }, []);

  const redirectToLogin = useCallback(() => {
    forceSignedOut();
    setAuthModalMode('signin');
    setIsAuthModalOpen(true);
    if (window.location.pathname !== '/') {
      window.history.replaceState({}, '', '/');
    }
  }, [forceSignedOut]);

  // Tier Purchase state
  const [isPurchaseModalOpen, setIsPurchaseModalOpen] = useState(false);
  const [selectedPlanForPurchase, setSelectedPlanForPurchase] = useState<PricingPlan | null>(null);
  const [purchaseIsAnnual, setPurchaseIsAnnual] = useState(true);

  // localStorage is only a cache. The Credentials table is authoritative for
  // the plan tier, so re-read it on load and whenever the tab regains focus
  // (e.g. after changing Tier directly in the Supabase table editor).
  const syncUserFromSupabase = useCallback(async () => {
    if (!isSupabaseConfigured) return;
    try {
      const stored = localStorage.getItem(STORAGE_KEY_USER);
      if (!stored) return;
      const cached: UserAccount = JSON.parse(stored);
      const remote = await fetchRemoteAccountState(cached);
      if (!remote) return;

      if (remote.passwordChangedAt) {
        const changedAtMs = Date.parse(remote.passwordChangedAt);
        const authAtMs = cached.authenticatedAt ? Date.parse(cached.authenticatedAt) : NaN;
        if (!Number.isNaN(changedAtMs) && (Number.isNaN(authAtMs) || authAtMs < changedAtMs)) {
          try {
            localStorage.removeItem(STORAGE_KEY_USER);
          } catch {}
          setCurrentUser(null);
          setActiveView((prev) => (prev === 'dashboard' ? 'landing' : prev));
          if (isDashboardPath(window.location.pathname)) {
            window.history.pushState({}, '', '/');
          }
          return;
        }
      }

      const mergeRemote = (account: UserAccount): UserAccount => ({
        ...account,
        ...(remote.tier && account.planTier !== remote.tier ? { planTier: remote.tier } : {}),
        ...(remote.uid && (account.customer_uid !== remote.uid || account.uid !== remote.uid)
          ? { customer_uid: remote.uid, uid: remote.uid }
          : {}),
        ...(remote.name && account.name !== remote.name ? { name: remote.name } : {}),
        ...(remote.companyName && account.companyName !== remote.companyName
          ? { companyName: remote.companyName }
          : {}),
        ...(remote.companyLogo && account.companyLogo !== remote.companyLogo
          ? { companyLogo: remote.companyLogo }
          : {}),
        ...(remote.connectedEmail && account.connected_email !== remote.connectedEmail
          ? { connected_email: remote.connectedEmail }
          : {}),
        ...(remote.currency && account.currency !== remote.currency
          ? { currency: remote.currency }
          : {}),
        ...(remote.planExpiresAt && account.planExpiresAt !== remote.planExpiresAt
          ? { planExpiresAt: remote.planExpiresAt }
          : {}),
      });

      const updated = mergeRemote(cached);
      if (JSON.stringify(updated) !== JSON.stringify(cached)) {
        try {
          localStorage.setItem(STORAGE_KEY_USER, JSON.stringify(updated));
        } catch {}
      }

      setCurrentUser((prev) => (prev ? mergeRemote(prev) : updated));
    } catch (err) {
      console.warn('Failed to sync account from Supabase:', err);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    const hydrateSession = async () => {
      try {
        if (isSupabaseConfigured && supabase) {
          const { data, error } = await supabase.auth.getUser();
          if (cancelled) return;

          // Auth callback/reset pages own their own session flow; don't clear
          // them while a PKCE code exchange or OTP verification is in flight.
          if (isAuthHandlingPath()) return;

          if (error || !data?.user) {
            forceSignedOut();
            return;
          }

          const { account, error: resolveError } = await resolveAuthenticatedAccount(data.user);
          if (cancelled) return;

          if (!account) {
            // Valid Supabase session but profile lookup failed (e.g. RLS/schema mismatch).
            // Keep cached account rather than logging the user out unexpectedly.
            console.warn('Account profile resolution failed during hydration:', resolveError);
            const cached = readStoredUser();
            if (cached) {
              setCurrentUser(cached);
            } else {
              forceSignedOut();
            }
            return;
          }

          setCurrentUser(account);
        } else {
          // Local dev mode (no Supabase env) still uses the cached local account.
          const stored = readStoredUser();
          if (stored) setCurrentUser(stored);
        }

        void syncUserFromSupabase();
      } finally {
        if (!cancelled) setIsAuthHydrating(false);
      }
    };

    void hydrateSession();
    return () => {
      cancelled = true;
    };
  }, [forceSignedOut, syncUserFromSupabase]);

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    let lastSync = 0;
    const syncIfStale = () => {
      const now = Date.now();
      if (now - lastSync < 5000) return;
      lastSync = now;
      void syncUserFromSupabase();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') syncIfStale();
    };
    window.addEventListener('focus', syncIfStale);
    window.addEventListener('pageshow', syncIfStale);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('focus', syncIfStale);
      window.removeEventListener('pageshow', syncIfStale);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [syncUserFromSupabase]);

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return;
    const { data: subscription } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') return;
      if (event === 'SIGNED_OUT') {
        if (isAuthHandlingPath()) {
          // Keep callback/reset screens mounted so they can show errors (e.g. blocked personal email).
          clearCachedSession();
          setCurrentUser(null);
          return;
        }
        forceSignedOut();
        return;
      }
      if ((event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') && session?.user) {
        if (isAuthHandlingPath()) return;
        void resolveAuthenticatedAccount(session.user).then(({ account, error }) => {
          if (account) {
            setCurrentUser(account);
            return;
          }
          // Don't nuke an active session on transient/RLS profile-resolution failures.
          // Keep the cached/local account if we have one.
          console.warn('Account profile resolution failed after auth event:', error);
          const cached = readStoredUser();
          if (cached) {
            setCurrentUser((prev) => prev || cached);
          }
        });
      }
    });
    return () => {
      subscription?.subscription?.unsubscribe();
    };
  }, [forceSignedOut]);

  // Synchronize route with URL (supports /upgrade, dashboard page routes, and /)
  useEffect(() => {
    const syncRouteFromUrl = () => {
      const path = window.location.pathname.toLowerCase();
      const hash = window.location.hash.toLowerCase();

      const params = new URLSearchParams(window.location.search);
      const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
      const hasSupabaseAuthCallback =
        params.has('code') ||
        params.has('token_hash') ||
        hashParams.has('access_token') ||
        hashParams.has('refresh_token') ||
        hashParams.has('error_description');

      // Check Gmail mailbox OAuth (/auth/callback/google) BEFORE general /auth/callback.
      if (path.startsWith('/auth/callback/google')) {
        setActiveView('oauth-callback');
        setIsPurchaseModalOpen(false);
      } else if (
        path.startsWith('/auth/google/callback') ||
        path === '/auth/callback' ||
        (hasSupabaseAuthCallback &&
          path !== '/reset-password' &&
          !path.startsWith('/auth/callback/google') &&
          !path.startsWith('/portal') &&
          !path.startsWith('/pay'))
      ) {
        setActiveView('google-auth-callback');
        setIsPurchaseModalOpen(false);
      } else if (path === '/auth') {
        const params = new URLSearchParams(window.location.search);
        setAuthModalMode(params.get('mode') === 'signup' ? 'signup' : 'signin');
        setIsAuthModalOpen(true);
        setActiveView('landing');
        setIsPurchaseModalOpen(false);
      } else if (path === '/reset-password') {
        setActiveView('reset-password');
        setIsPurchaseModalOpen(false);
      } else if (path === '/portal' || path === '/pay') {
        setActiveView('customer-portal');
        setIsPurchaseModalOpen(false);
      } else if (path === '/privacy-policy' || path === '/privacy') {
        setActiveView('privacy-policy');
        setIsPurchaseModalOpen(false);
      } else if (path === '/terms-of-service' || path === '/terms') {
        setActiveView('terms-of-service');
        setIsPurchaseModalOpen(false);
      } else if (path === '/upgrade' || hash === '#upgrade') {
        setIsPurchaseModalOpen(true);
        // If user session exists, show behind dashboard, else behind landing
        setActiveView(currentUserRef.current ? 'dashboard' : 'landing');
      } else if (isDashboardPath(path)) {
        // Wait for Supabase session verification before deciding this is an
        // unauthenticated visit to a protected route.
        if (isAuthHydrating) return;
        if (!currentUserRef.current) {
          redirectToLogin();
        } else {
          setActiveView('dashboard');
          setIsPurchaseModalOpen(false);
        }
      } else {
        setActiveView('landing');
        setIsPurchaseModalOpen(false);
      }
    };

    syncRouteFromUrl();
    window.addEventListener('popstate', syncRouteFromUrl);
    return () => window.removeEventListener('popstate', syncRouteFromUrl);
  }, [isAuthHydrating, redirectToLogin]);

  // Safety net: if the session disappears while a protected view is active
  // (sign-out, expired/changed password, storage cleared in another tab), never
  // keep rendering the dashboard.
  useEffect(() => {
    if (activeView === 'dashboard' && !currentUser && !isAuthHydrating) {
      redirectToLogin();
    }
  }, [activeView, currentUser, isAuthHydrating, redirectToLogin]);

  // Auth Handlers
  const handleOpenAuth = (mode: 'signup' | 'signin' | 'forgot' = 'signup') => {
    setAuthModalMode(mode);
    setIsAuthModalOpen(true);
  };

  const handleSignOut = async () => {
    await signOutUser();
    forceSignedOut();
    setAuthModalMode('signin');
    setIsAuthModalOpen(true);
  };

  // On Login/Signup Success: save user and automatically switch directly to the Dashboard!
  const handleAuthSuccess = (account: UserAccount) => {
    setCurrentUser(account);
    setActiveView('dashboard');
    if (!isDashboardPath(window.location.pathname) && window.location.pathname !== '/upgrade') {
      window.history.pushState({ view: 'dashboard' }, '', '/dashboard');
    }
  };

  const handleReturnToLogin = () => {
    setActiveView('landing');
    setAuthModalMode('signin');
    setIsAuthModalOpen(true);
    if (window.location.pathname !== '/') {
      window.history.pushState({}, '', '/');
    }
  };

  // Plan Selection & Purchase Handlers with dedicated /upgrade URL
  const handleSelectPlan = (plan: PricingPlan, isAnnual: boolean) => {
    setSelectedPlanForPurchase(plan);
    setPurchaseIsAnnual(isAnnual);
    setIsPurchaseModalOpen(true);
    if (window.location.pathname !== '/upgrade') {
      window.history.pushState({ view: 'upgrade', plan: plan.id }, '', '/upgrade');
    }
  };

  const handleOpenUpgradeFromNavbar = () => {
    setSelectedPlanForPurchase(null);
    setPurchaseIsAnnual(true);
    setIsPurchaseModalOpen(true);
    if (window.location.pathname !== '/upgrade') {
      window.history.pushState({ view: 'upgrade' }, '', '/upgrade');
    }
  };

  const handleClosePurchaseModal = () => {
    setIsPurchaseModalOpen(false);
    setSelectedPlanForPurchase(null);
    if (window.location.pathname === '/upgrade') {
      const fallbackUrl = activeView === 'dashboard' ? '/dashboard' : '/';
      window.history.pushState({}, '', fallbackUrl);
    }
  };

  const handleSwitchToDashboard = () => {
    if (!currentUserRef.current) {
      redirectToLogin();
      return;
    }
    setActiveView('dashboard');
    if (!isDashboardPath(window.location.pathname)) {
      window.history.pushState({ view: 'dashboard' }, '', '/dashboard');
    }
  };

  const handleSwitchToLanding = () => {
    setActiveView('landing');
    if (window.location.pathname !== '/') {
      window.history.pushState({ view: 'landing' }, '', '/');
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenLegal = (doc: LegalDocType) => {
    const nextView = doc === 'privacy' ? 'privacy-policy' : 'terms-of-service';
    const nextPath = doc === 'privacy' ? '/privacy-policy' : '/terms-of-service';
    setActiveView(nextView);
    if (window.location.pathname !== nextPath) {
      window.history.pushState({ view: nextView }, '', nextPath);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Deep link to the signed-in user's account details page.
  const handleOpenAccount = () => {
    if (!currentUser) {
      handleOpenAuth('signin');
      return;
    }
    setActiveView('dashboard');
    if (window.location.pathname !== '/account') {
      window.history.pushState({ view: 'dashboard', tab: 'account' }, '', '/account');
    }
  };

  const handleUserUpdated = (account: UserAccount) => setCurrentUser(account);

  const handleUpgradeSuccess = async (newTier: PlanTierType, cycle: 'monthly' | 'annual') => {
    if (currentUser) {
      const expiry = nextPlanExpiry(new Date(), cycle);
      const updated: UserAccount = {
        ...currentUser,
        planTier: newTier,
        billingCycle: cycle,
        planExpiresAt: expiry,
      };
      setCurrentUser(updated);
      const targetUserId = currentUser.customer_uid || currentUser.uid || currentUser.id || '';
      await updatePlanTierInSupabase(
        targetUserId,
        newTier,
        cycle,
        currentUser.email,
        currentUser.customer_uid || currentUser.uid,
        expiry
      );
    }
  };

  const handleHeroCta = () => {
    if (!currentUser) {
      handleOpenAuth('signup');
    } else {
      setActiveView('dashboard');
    }
  };

  const handleGmailOAuthComplete = useCallback(() => {
    setActiveView('dashboard');
    if (window.location.pathname !== '/dashboard') {
      window.history.pushState({ view: 'dashboard' }, '', '/dashboard');
    }
  }, []);

  // Google sign-in/sign-up callback (/auth/google/callback)
  if (activeView === 'google-auth-callback') {
    return (
      <GoogleAuthCallbackHandler
        onComplete={handleAuthSuccess}
        onCancel={handleReturnToLogin}
      />
    );
  }

  // One-time password reset page (/reset-password?token=...)
  if (activeView === 'reset-password') {
    return <ResetPasswordPage onDone={handleReturnToLogin} />;
  }

  // Independent debtor customer portal (/portal?token=...) — never renders SaaS dashboard
  if (activeView === 'customer-portal') {
    return (
      <CustomerPortalPage
        isDark={isDark}
        onToggleTheme={() => setIsDark((prev) => !prev)}
      />
    );
  }

  // Legal pages (/privacy-policy and /terms-of-service)
  if (activeView === 'privacy-policy' || activeView === 'terms-of-service') {
    return (
      <LegalPage
        docType={activeView === 'privacy-policy' ? 'privacy' : 'terms'}
        isDark={isDark}
        onToggleTheme={() => setIsDark((prev) => !prev)}
        onSwitchDoc={handleOpenLegal}
        onBackHome={handleSwitchToLanding}
        onGoToDashboard={handleSwitchToDashboard}
        hasSession={Boolean(currentUser)}
      />
    );
  }

  // Gmail mailbox connection callback (/auth/callback/google)
  if (activeView === 'oauth-callback') {
    return <OAuthCallbackHandler onComplete={handleGmailOAuthComplete} />;
  }

  // If user is logged in and viewing Dashboard, render full Recovery SaaS system
  if (activeView === 'dashboard' && currentUser) {
    return (
      <div className="min-h-screen bg-[#F8F9FD] dark:bg-[#07080D] text-zinc-900 dark:text-zinc-100 flex flex-col font-sans transition-colors duration-200 antialiased">
        <DashboardView
          currentUser={currentUser}
          onUserUpdated={handleUserUpdated}
          onSignOut={handleSignOut}
          onSwitchToLanding={handleSwitchToLanding}
          onOpenUpgrade={handleOpenUpgradeFromNavbar}
          isDark={isDark}
          setIsDark={setIsDark}
        />

        {/* Tier Purchase / Upgrade Checkout Modal */}
        <TierPurchaseModal
          isOpen={isPurchaseModalOpen}
          plan={selectedPlanForPurchase}
          isAnnual={purchaseIsAnnual}
          currentUser={currentUser}
          onClose={handleClosePurchaseModal}
          onUpgradeSuccess={handleUpgradeSuccess}
          onRequireAuth={() => handleOpenAuth('signup')}
        />

        {/* Floating AI assistant (n8n-backed chat) */}
        <AIChatWidget uid={currentUser?.customer_uid || currentUser?.uid || currentUser?.id || ''} />
      </div>
    );
  }

  // Otherwise, render High-Tech Landing Page
  return (
    <div className="min-h-screen bg-[#F8F9FD] dark:bg-[#07080D] text-zinc-900 dark:text-zinc-100 flex flex-col font-sans transition-colors duration-200 antialiased">
      
      {/* Top Minimal Sticky Navigation with User Account state & Go to Dashboard */}
      <Navbar
        currentUser={currentUser}
        onOpenAuth={handleOpenAuth}
        onSignOut={handleSignOut}
        onOpenUpgrade={handleOpenUpgradeFromNavbar}
        onSwitchToDashboard={handleSwitchToDashboard}
        onOpenAccount={handleOpenAccount}
        isDark={isDark}
        onToggleTheme={() => setIsDark((prev) => !prev)}
      />

      {/* Main Marketing Page Flow */}
      <main className="flex-1">
        {/* 1. Minimal High-Tech Hero with 3D Centerpiece */}
        <HeroSection onGetStarted={handleHeroCta} />

        {/* 2. Four-Pillar Wireframe Architecture */}
        <ArchitectureSection />

        {/* 3. Enterprise Benchmark Matrix (Autonomous vs Agencies vs Manual Excel) */}
        <ComparisonTable />

        {/* 4. Minimal Transparent Pricing with 4 BRD Tiers and Purchase capability */}
        <PricingSection
          currentUser={currentUser}
          onSelectPlan={handleSelectPlan}
          onOpenAuth={handleOpenAuth}
        />

        {/* 5. Concise FAQ Accordion */}
        <FaqSection />
      </main>

      {/* 8. Minimalist Tech Footer */}
      <Footer onOpenLegal={handleOpenLegal} />

      {/* Interactive Signup / Login Modal with Supabase Bcrypt Encryption */}
      <AuthModal
        isOpen={isAuthModalOpen}
        initialMode={authModalMode}
        onClose={() => setIsAuthModalOpen(false)}
        onSuccess={handleAuthSuccess}
      />

      {/* Tier Purchase / Upgrade Checkout Modal */}
      <TierPurchaseModal
        isOpen={isPurchaseModalOpen}
        plan={selectedPlanForPurchase}
        isAnnual={purchaseIsAnnual}
        currentUser={currentUser}
        onClose={handleClosePurchaseModal}
        onUpgradeSuccess={handleUpgradeSuccess}
        onRequireAuth={() => handleOpenAuth('signup')}
      />

      {/* Floating AI assistant (n8n-backed chat) */}
      <AIChatWidget uid={currentUser?.customer_uid || currentUser?.uid || currentUser?.id || ''} />
    </div>
  );
}

export default App;
