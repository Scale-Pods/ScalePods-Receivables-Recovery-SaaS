import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { 
  X, 
  Check, 
  Sparkles, 
  ArrowRight, 
  Lock, 
  CreditCard, 
  Loader2,
  RefreshCw
} from 'lucide-react';
import confetti from 'canvas-confetti';
import VitraPricing, { type VitraBilling, type VitraPlan } from '@/components/ui/vitra-glass-pricing';
import { convertCurrencyAmount, fetchLiveExchangeRates } from '../lib/fxRates';
import { CURRENCY_OPTIONS, getCurrencySymbol } from '../lib/currency';
import { UserAccount, PlanTierType } from '../types/auth';
import { initiateRazorpayPayment } from '../lib/razorpay';
import {
  createRazorpayOrderViaWebhook, 
  sendPaymentVerificationWebhook 
} from '../lib/webhook';
import {
  buildEntitlements,
  fetchPlanLimits,
  type PlanEntitlement
} from '../lib/planLimits';

function toUpgradeVitraPlan(
  plan: PlanEntitlement,
  currentTier: PlanTierType,
  selectedTierId: PlanTierType,
  displayCurrency: string,
  rates: Record<string, number>
): VitraPlan {
  const isCurrent = currentTier === plan.id;
  const isSelected = selectedTierId === plan.id;
  const isFree = plan.id === 'free' || (plan.monthlyPrice === 0 && plan.annualPrice === 0 && !plan.isCustomPrice);
  const isTest = plan.id === 'basic' && plan.monthlyPrice === 1 && plan.annualPrice === 1;
  const symbol = getCurrencySymbol(displayCurrency, displayCurrency);

  const convert = (amountInINR: number) => {
    if (displayCurrency === 'INR') return amountInINR;
    const converted = convertCurrencyAmount(amountInINR, 'INR', displayCurrency, rates);
    return converted.converted ? converted.amount : amountInINR;
  };

  let note: string | undefined;
  if (isFree) note = 'Free forever — No credit card';
  else if (isTest) {
    const testAmount = convert(plan.monthlyPrice);
    const formatted = Number.isInteger(testAmount)
      ? testAmount.toLocaleString('en-IN')
      : testAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    note = `Test payment plan — ${symbol}${formatted} charge`;
  } else if (plan.isCustomPrice) {
    note = plan.priceLabel === 'Custom' ? 'Tailored volume & custom SLA' : 'Contact sales for pricing';
  }

  const ctaLabel = isCurrent
    ? 'Current Active Plan'
    : isSelected
      ? 'Selected for Upgrade'
      : `Select ${plan.name}`;

  return {
    id: plan.id,
    name: plan.name,
    monthly: plan.isCustomPrice ? 0 : convert(plan.monthlyPrice),
    yearly: plan.isCustomPrice ? 0 : convert(plan.annualPrice),
    features: [
      `Volume: ${plan.invoiceQuota}`,
      `Channels: ${plan.channels}`,
      `AI Voice Calls: ${plan.callQuota}`,
      `Sequences: ${plan.sequences}`,
      `AI Engine: ${plan.aiFeatures}`,
    ],
    popular: Boolean(plan.isPopular),
    badge: isCurrent ? 'Your Current Plan' : plan.badge,
    note,
    priceLabel: plan.isCustomPrice ? plan.priceLabel || 'Custom' : undefined,
    ctaLabel,
    isCurrent,
  };
}

interface TierPurchaseModalProps {
  isOpen: boolean;
  plan?: { id: string } | null;
  isAnnual?: boolean;
  currentUser: UserAccount | null;
  onClose: () => void;
  onUpgradeSuccess: (newTier: PlanTierType, cycle: 'monthly' | 'annual') => void | Promise<void>;
  onRequireAuth: () => void;
}

export const TierPurchaseModal: React.FC<TierPurchaseModalProps> = ({
  isOpen,
  plan,
  isAnnual = true,
  currentUser,
  onClose,
  onUpgradeSuccess,
  onRequireAuth,
}) => {
  // Current active tier
  const currentTier = (currentUser?.planTier?.toLowerCase() || 'free') as PlanTierType;

  // Plan rows are loaded from /api/plan-limits (server-only read of Price).
  const [entitlements, setEntitlements] = useState<PlanEntitlement[] | null>(null);
  const [pricingError, setPricingError] = useState(false);
  const [displayCurrency, setDisplayCurrency] = useState('INR');
  const [rates, setRates] = useState<Record<string, number>>({
    USD: 1, INR: 85, EUR: 0.92, GBP: 0.79, AED: 3.67, SGD: 1.34, AUD: 1.53,
  });

  // Selected plan to switch to / pay for
  const [selectedTierId, setSelectedTierId] = useState<PlanTierType>('growth');
  const [billingAnnual, setBillingAnnual] = useState<boolean>(isAnnual);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isComplete, setIsComplete] = useState(false);
  const [upgradeOrderId, setUpgradeOrderId] = useState<string | null>(null);
  const [isWebhookConfirmed, setIsWebhookConfirmed] = useState(false);
  const checkoutRef = useRef<HTMLDivElement>(null);

  const loadPlans = useCallback(async () => {
    setPricingError(false);
    const rows = await fetchPlanLimits(true);
    if (rows.length) {
      setEntitlements(buildEntitlements(rows));
    } else {
      setEntitlements(null);
      setPricingError(true);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchPlanLimits(true).then((rows) => {
      if (cancelled) return;
      if (rows.length) {
        setEntitlements(buildEntitlements(rows));
        setPricingError(false);
      } else {
        setEntitlements(null);
        setPricingError(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchLiveExchangeRates().then((snapshot) => {
      if (!cancelled && snapshot?.rates) setRates(snapshot.rates);
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Sync state when modal opens
  useEffect(() => {
    if (plan?.id) {
      setSelectedTierId(plan.id as PlanTierType);
    } else if (currentTier === 'free') {
      setSelectedTierId('growth');
    } else if (currentTier === 'basic') {
      setSelectedTierId('growth');
    } else if (currentTier === 'growth') {
      setSelectedTierId('enterprise');
    } else {
      setSelectedTierId('growth');
    }
    setBillingAnnual(isAnnual);
    setIsComplete(false);
    setIsProcessing(false);
    setUpgradeOrderId(null);
    setIsWebhookConfirmed(false);
  }, [isOpen, plan, isAnnual, currentTier]);

  const vitraPlans = useMemo(
    () => (entitlements ?? []).map((p) => toUpgradeVitraPlan(p, currentTier, selectedTierId, displayCurrency, rates)),
    [entitlements, currentTier, selectedTierId, displayCurrency, rates]
  );

  const displayCurrencySymbol = getCurrencySymbol(displayCurrency, displayCurrency);
  const formatDisplayPrice = useCallback(
    (value: number) => {
      if (Number.isInteger(value)) {
        return value.toLocaleString(displayCurrency === 'INR' ? 'en-IN' : 'en-US');
      }
      return value.toLocaleString(displayCurrency === 'INR' ? 'en-IN' : 'en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
    },
    [displayCurrency]
  );

  const handleVitraSelect = useCallback((vitraPlan: VitraPlan) => {
    setSelectedTierId(vitraPlan.id as PlanTierType);
    window.requestAnimationFrame(() => {
      checkoutRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }, []);

  const handleVitraBillingChange = useCallback((billing: VitraBilling) => {
    setBillingAnnual(billing === 'yearly');
  }, []);

  useEffect(() => {
    if (!isOpen || isProcessing || isComplete) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, isProcessing, isComplete, onClose]);

  if (!isOpen) return null;

  // If user is not logged in, prompt signup/login first
  if (!currentUser) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-in fade-in duration-200">
        <div 
          className="w-full max-w-md glass-card rounded-2xl border border-purple-500/30 p-6 sm:p-7 text-white shadow-2xl relative bg-[#0C0D18] text-center space-y-4"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={onClose}
            className="absolute top-4 right-4 p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800/60 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>

          <div className="w-12 h-12 rounded-2xl bg-purple-500/10 border border-purple-500/20 text-purple-400 flex items-center justify-center mx-auto">
            <Lock className="w-6 h-6" />
          </div>

          <h3 className="text-xl font-bold text-white tracking-tight">
            Account Required to Upgrade
          </h3>
          <p className="text-xs text-zinc-400 leading-relaxed max-w-sm mx-auto">
            Please create an account or log in first. All new accounts start on the <strong>Free Tier</strong> and can upgrade anytime.
          </p>

          <div className="pt-2 flex flex-col gap-2.5">
            <button
              onClick={() => { onClose(); onRequireAuth(); }}
              className="w-full py-3 rounded-xl font-bold text-sm text-white bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 hover:opacity-95 shadow-lg shadow-purple-600/30 transition-all cursor-pointer"
            >
              Log In or Create Account
            </button>
            <button
              onClick={onClose}
              className="w-full py-2.5 rounded-xl text-xs font-semibold text-zinc-400 hover:text-white transition-colors cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!entitlements) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 dark:bg-black/85 backdrop-blur-sm">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-purple-500/30 bg-white dark:bg-[#0C0D18] p-7 text-center text-zinc-900 dark:text-white shadow-2xl space-y-4 relative">
          <button
            onClick={onClose}
            className="absolute top-4 right-4 p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-slate-100 dark:text-zinc-400 dark:hover:text-white dark:hover:bg-zinc-800/60 transition-colors cursor-pointer"
            aria-label="Close upgrade modal"
          >
            <X className="w-5 h-5" />
          </button>
          {pricingError ? (
            <>
              <h3 className="text-lg font-bold text-zinc-900 dark:text-white">Live pricing unavailable</h3>
              <p className="text-xs text-zinc-600 dark:text-zinc-400">
                Plan prices could not be loaded from the server. No cached prices are shown.
              </p>
              <button
                onClick={loadPlans}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold text-white bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-600 hover:opacity-95 shadow-md shadow-purple-600/30 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Retry
              </button>
            </>
          ) : (
            <>
              <Loader2 className="w-7 h-7 animate-spin text-purple-600 dark:text-purple-400 mx-auto" />
              <h3 className="text-lg font-bold text-zinc-900 dark:text-white">Loading live plan pricing...</h3>
            </>
          )}
        </div>
      </div>
    );
  }

  // Active target plan
  const targetPlan = entitlements.find(p => p.id === selectedTierId) || entitlements[2];
  const isSelectedCurrent = targetPlan.id === currentTier;
  const isFreePlan = targetPlan.id === 'free';
  const isCustomPrice = targetPlan.isCustomPrice;
  const activeRate = billingAnnual ? targetPlan.annualPrice : targetPlan.monthlyPrice;
  const formattedPrice = isCustomPrice || isFreePlan
    ? targetPlan.priceLabel || (isFreePlan ? '₹0' : 'Custom')
    : `₹${activeRate.toLocaleString('en-IN')}`;
  const yearlyDiscountPercent = (plan: PlanEntitlement) => {
    const monthlyX12 = plan.monthlyPrice * 12;
    if (plan.isCustomPrice || monthlyX12 <= 0 || plan.annualPrice <= 0) return 0;
    return Math.max(0, Math.round((1 - plan.annualPrice / monthlyX12) * 100));
  };
  const targetDiscountPercent = yearlyDiscountPercent(targetPlan);

  // Persist the purchased tier, land on the dashboard and reload so all
  // plan-gated features are re-evaluated from the upgraded account.
  const handleUpgradeAcknowledged = async () => {
    await Promise.resolve(
      onUpgradeSuccess(targetPlan.id, billingAnnual ? 'annual' : 'monthly')
    );
    if (window.location.pathname !== '/dashboard') {
      window.history.replaceState({ view: 'dashboard' }, '', '/dashboard');
    }
    window.location.reload();
  };

  // Execute payment & plan switch via Razorpay
  const handleConfirmSwitch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSelectedCurrent) return;

    // Price_yearly is the total annual amount; do not multiply it by 12.
    const payableAmount = billingAnnual ? targetPlan.annualPrice : targetPlan.monthlyPrice;

    // Free tier downgrade doesn't require payment
    if (isFreePlan) {
      setIsProcessing(true);
      setTimeout(() => {
        setIsProcessing(false);
        setIsComplete(true);
        onUpgradeSuccess('free', 'monthly');
      }, 500);
      return;
    }

    // Enterprise custom plan activation
    if (isCustomPrice) {
      setIsProcessing(true);
      setTimeout(() => {
        setIsProcessing(false);
        setIsComplete(true);
        onUpgradeSuccess(targetPlan.id, 'annual');
      }, 1000);
      return;
    }

    setIsProcessing(true);

    // 1. Create Razorpay Order via n8n server-side webhook
    let generatedOrderId: string | null = null;
    let orderAmountInPaise: number | null = null;
    let orderCurrency: string = 'INR';
    let orderKeyId: string | null = null;

    if (currentUser) {
      try {
        const orderResult = await createRazorpayOrderViaWebhook({
          name: currentUser.name,
          email: currentUser.email,
          companyName: currentUser.companyName,
          plan: targetPlan.name,
          planId: targetPlan.id,
          billingCycle: billingAnnual ? 'annual' : 'monthly',
          amount: payableAmount,
        });

        if (orderResult.orderId) {
          generatedOrderId = orderResult.orderId;
          if (orderResult.amountInPaise) orderAmountInPaise = orderResult.amountInPaise;
          if (orderResult.currency) orderCurrency = orderResult.currency;
          if (orderResult.keyId) orderKeyId = orderResult.keyId;
        }
      } catch (e) {
        console.warn('Order webhook call notice:', e);
      }
    }

    // 2. Open Razorpay Checkout modal with the generated order_id & key_id
    await initiateRazorpayPayment({
      amountInINR: payableAmount,
      amountInPaise: orderAmountInPaise,
      currency: orderCurrency,
      orderId: generatedOrderId,
      keyId: orderKeyId,
      planName: targetPlan.name,
      planId: targetPlan.id,
      billingCycle: billingAnnual ? 'annual' : 'monthly',
      companyName: currentUser.companyName,
      userEmail: currentUser.email,
      userName: currentUser.name,
      onSuccess: async (response) => {
        setIsProcessing(false);

        // 3. Send payment details (payment_id, order_id, signature) for verification.
        // The n8n webhook responds with `{ success, order_id, amount, currency, key_id }`;
        // the upgrade dialog appears once that response is received.
        const verification = await sendPaymentVerificationWebhook({
          razorpay_payment_id: response.razorpay_payment_id,
          razorpay_order_id: response.razorpay_order_id || generatedOrderId || undefined,
          razorpay_signature: response.razorpay_signature,
          name: currentUser.name,
          email: currentUser.email,
          companyName: currentUser.companyName,
          plan: targetPlan.name,
          planId: targetPlan.id,
          billingCycle: billingAnnual ? 'annual' : 'monthly',
          amount: payableAmount,
        });

        const resolvedOrderId =
          verification.orderId || response.razorpay_order_id || generatedOrderId;
        setUpgradeOrderId(
          resolvedOrderId && resolvedOrderId.startsWith('order_') ? resolvedOrderId : null
        );
        setIsWebhookConfirmed(Boolean(verification.success));

        // Confetti celebration
        confetti({
          particleCount: 100,
          spread: 80,
          origin: { y: 0.6 }
        });

        setIsComplete(true);
      },
      onDismiss: () => {
        setIsProcessing(false);
      },
      onError: (err) => {
        setIsProcessing(false);
        console.warn('Payment failed or cancelled:', err);
      }
    });
  };

  const upgradeHeader = (
    <div className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-4">
        <div className="text-left space-y-1.5">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full border border-white/20 bg-white/10 text-xs font-mono text-white/90 backdrop-blur-sm">
            <Sparkles className="w-3.5 h-3.5 text-amber-300" />
            <span>
              Active Tier: <strong className="uppercase text-white">{currentTier}</strong> • {currentUser.companyName}
            </span>
          </div>
          <h2 className="text-2xl sm:text-4xl font-extrabold text-white tracking-tight">
            Upgrade Your Recovery Plan
          </h2>
          <p className="text-xs sm:text-sm text-white/75 max-w-2xl">
            Compare live tier entitlements, toggle monthly or annual billing, and complete checkout seamlessly via Razorpay.
          </p>
          <div className="pt-1 flex flex-wrap items-center gap-2 text-xs text-white/75">
            <label htmlFor="upgrade-currency" className="text-white/70">Currency</label>
            <select
              id="upgrade-currency"
              value={displayCurrency}
              onChange={(e) => setDisplayCurrency(e.target.value)}
              className="rounded-lg border border-white/25 bg-zinc-900/90 px-2.5 py-1.5 text-xs font-medium text-white backdrop-blur-sm outline-none focus:border-white/50 cursor-pointer [color-scheme:dark]"
            >
              {(['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'AUD'] as const).map((code) => {
                const option = CURRENCY_OPTIONS.find((c) => c.code === code);
                const label = option ? `${code} (${option.symbol})` : code;
                return (
                  <option key={code} value={code} className="bg-zinc-900 text-white">
                    {label}
                  </option>
                );
              })}
            </select>
            {displayCurrency !== 'INR' && (
              <span className="text-white/55">Approx. conversion · charged in INR</span>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          disabled={isProcessing}
          className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full border border-white/25 bg-black/40 hover:bg-white/15 text-white/90 hover:text-white text-xs font-medium backdrop-blur-md transition-colors cursor-pointer disabled:opacity-50"
          aria-label="Close upgrade page"
        >
          <X className="w-4 h-4" />
          <span className="hidden sm:inline">Close</span>
        </button>
      </div>
    </div>
  );

  const upgradeCheckoutFooter = (
    <div ref={checkoutRef} className="w-full">
      {!isSelectedCurrent ? (
        <form
          onSubmit={handleConfirmSwitch}
          className="rounded-3xl border border-white/20 bg-black/55 backdrop-blur-xl p-5 sm:p-6 space-y-4 shadow-[0_24px_60px_-20px_rgba(0,0,0,0.85)] text-white"
        >
          {/* Summary Banner */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/15 pb-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-white/10 border border-white/20 text-amber-300 flex items-center justify-center shrink-0">
                <CreditCard className="w-5 h-5" />
              </div>
              <div>
                <div className="text-sm font-bold text-white flex flex-wrap items-center gap-2">
                  <span>Payment for {targetPlan.name} Tier</span>
                  <span className="text-xs px-2.5 py-0.5 rounded-full bg-white/10 border border-white/20 text-amber-200 font-mono font-semibold">
                    {billingAnnual
                      ? targetDiscountPercent > 0
                        ? `Annual Billing (-${targetDiscountPercent}%)`
                        : 'Annual Billing'
                      : 'Monthly Billing'}
                  </span>
                </div>
                <div className="text-xs text-white/70 font-mono mt-0.5">
                  Subscriber: <strong className="text-white">{currentUser.companyName}</strong> ({currentUser.email})
                </div>
              </div>
            </div>

            <div className="text-left sm:text-right">
              <div className="text-2xl font-black font-mono text-white">
                {formattedPrice}
                {!isCustomPrice && !isFreePlan && (
                  <span className="text-xs font-normal text-white/70 ml-1">
                    {billingAnnual ? '/yr' : '/mo'}
                  </span>
                )}
              </div>
              {!isCustomPrice && !isFreePlan && (
                <div className="text-[11px] text-white/65 font-mono">
                  {billingAnnual
                    ? targetDiscountPercent > 0
                      ? `₹${targetPlan.annualPrice.toLocaleString('en-IN')}/year total (Saved ₹${Math.max(0, targetPlan.monthlyPrice * 12 - targetPlan.annualPrice).toLocaleString('en-IN')})`
                      : `₹${targetPlan.annualPrice.toLocaleString('en-IN')}/year total`
                    : 'Billed monthly recurring'}
                </div>
              )}
            </div>
          </div>

          {/* If Free Tier: confirmation note */}
          {isFreePlan && (
            <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-400/30 text-amber-200 text-xs">
              Switching to the <strong>Free Tier</strong> will restrict monthly recovery to {targetPlan.invoiceQuota} and email-only reminders. No payment is charged.
            </div>
          )}

          {/* SUBMIT BUTTON: ONLY AFTER PAYMENT HANDSHAKE */}
          <button
            type="submit"
            disabled={isProcessing}
            className="w-full py-3.5 px-6 rounded-full font-bold text-sm text-[#0d0d0d] bg-[#f6f5f2] hover:bg-white shadow-lg shadow-black/40 transition-all cursor-pointer flex items-center justify-center gap-2 disabled:opacity-60"
          >
            {isProcessing ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin text-[#0d0d0d]" />
                <span>Opening Razorpay & Verifying Credentials...</span>
              </>
            ) : (
              <>
                <span>
                  {isFreePlan
                    ? 'Confirm Downgrade to Free Tier'
                    : isCustomPrice
                      ? 'Request Enterprise Contract Activation'
                      : `Pay ${formattedPrice} via Razorpay & Switch to ${targetPlan.name}`}
                </span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </form>
      ) : (
        <div className="p-4 rounded-2xl bg-black/50 backdrop-blur-xl border border-white/20 text-center text-xs text-white/80 font-mono">
          You are currently active on the <strong className="text-white">{targetPlan.name} Tier</strong>. Select any other tier above to view payment options and upgrade.
        </div>
      )}
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-50 overflow-y-auto bg-[#101010] animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-label="Upgrade Plan"
    >
      {!isComplete ? (
        <VitraPricing
          plans={vitraPlans}
          yearly={billingAnnual}
          selectedId={selectedTierId}
          selectOnCardClick={true}
          currency={displayCurrencySymbol}
          ctaLabel="Select Plan"
          tilt={11}
          water={true}
          onSelect={handleVitraSelect}
          onBillingChange={handleVitraBillingChange}
          formatPrice={formatDisplayPrice}
          header={upgradeHeader}
          footer={upgradeCheckoutFooter}
        />
      ) : (
        <div className="min-h-full flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-3xl border border-white/20 p-6 sm:p-8 text-white shadow-2xl relative overflow-hidden bg-[#0C0D18]/95 backdrop-blur-xl">
            <div className="absolute top-0 left-0 right-0 h-[2px] bg-gradient-to-r from-purple-500 via-indigo-500 to-purple-600" />
            <button
              onClick={handleUpgradeAcknowledged}
              className="absolute top-4 right-4 p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800/60 transition-colors cursor-pointer"
              aria-label="Close upgrade modal"
            >
              <X className="w-5 h-5" />
            </button>

            {/* CONFIRMATION SUCCESS VIEW */}
            <div className="py-6 text-center space-y-4 animate-in zoom-in-95 duration-200">
              <div className="w-16 h-16 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center mx-auto border border-emerald-500/40 shadow-[0_0_30px_rgba(16,185,129,0.3)]">
                <Check className="w-8 h-8 stroke-[3]" />
              </div>

              <h3 className="text-2xl font-black text-white">
                Your plan has been upgraded!
              </h3>

              <p className="text-xs text-zinc-300 max-w-md mx-auto leading-relaxed">
                <strong className="text-white">{currentUser.companyName}</strong> is now on the <strong className="text-purple-300">{targetPlan.name} Tier</strong>.
                Your higher limits and plan features are ready.
              </p>

              {upgradeOrderId && (
                <p className="text-[11px] font-mono text-zinc-400">
                  Order ID: <span className="text-zinc-200">{upgradeOrderId}</span>
                </p>
              )}

              {isFreePlan ? (
                <p className="text-[11px] text-zinc-400">Your workspace is now on the Free Tier.</p>
              ) : isCustomPrice ? (
                <p className="text-[11px] text-zinc-400">Enterprise activation has been requested.</p>
              ) : isWebhookConfirmed ? (
                <p className="text-[11px] text-emerald-400 font-semibold">Payment verified by ScalePods.</p>
              ) : (
                <p className="text-[11px] text-zinc-400">Payment received. Plan activation is being synced.</p>
              )}

              <div className="pt-3 space-y-2">
                <button
                  onClick={handleUpgradeAcknowledged}
                  className="px-8 py-2.5 rounded-xl font-bold text-xs text-white bg-gradient-to-r from-purple-600 to-indigo-600 hover:opacity-95 shadow-md shadow-purple-600/30 transition-colors cursor-pointer"
                >
                  OK
                </button>
                <p className="text-[11px] text-zinc-400">
                  Click OK to refresh and open {targetPlan.name} features in your dashboard.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
