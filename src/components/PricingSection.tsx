import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import VitraPricing, { type VitraBilling, type VitraPlan } from '@/components/ui/vitra-glass-pricing';
import type { PricingPlan } from '../data/landingData';
import type { UserAccount } from '../types/auth';
import { buildPricingPlans, fetchPlanLimits } from '../lib/planLimits';

interface PricingSectionProps {
  currentUser: UserAccount | null;
  onSelectPlan: (plan: PricingPlan, isAnnual: boolean) => void;
  onOpenAuth: (mode?: 'signup' | 'signin') => void;
}

function toVitraPlan(plan: PricingPlan, currentUser: UserAccount | null): VitraPlan {
  const isCurrent = currentUser?.planTier === plan.id;
  const isFree = plan.monthlyPriceINR === 0 && plan.annualPriceINR === 0 && !plan.isCustomPrice;
  const isTest = plan.id === 'basic' && plan.monthlyPriceINR === 1 && plan.annualPriceINR === 1;

  // Notes override the auto billing note. Use them for special cases; leave
  // normal paid plans undefined so the glass card switches note with the toggle.
  let note: string | undefined;
  if (isFree) note = 'Free forever — No credit card';
  if (isTest) note = 'Test payment plan — ₹1 charge';
  if (plan.isCustomPrice) note = plan.priceLabel === 'Custom' ? 'Tailored volume & custom SLA' : 'Contact sales for pricing';

  const ctaLabel = isCurrent
    ? 'Current Active Plan'
    : currentUser
      ? plan.isCustomPrice
        ? 'Contact for Enterprise'
        : `Upgrade to ${plan.name}`
      : plan.ctaLabel;

  return {
    id: plan.id,
    name: plan.name,
    monthly: plan.isCustomPrice ? 0 : plan.monthlyPriceINR,
    yearly: plan.isCustomPrice ? 0 : plan.annualPriceINR,
    features: plan.features,
    popular: Boolean(plan.highlighted),
    badge: isCurrent ? 'Your Current Plan' : plan.badge,
    note,
    priceLabel: plan.isCustomPrice ? plan.priceLabel || 'Custom' : undefined,
    ctaLabel,
    isCurrent,
  };
}

export const PricingSection: React.FC<PricingSectionProps> = ({
  currentUser,
  onSelectPlan,
  onOpenAuth,
}) => {
  const [plans, setPlans] = useState<PricingPlan[] | null>(null);
  const [pricingError, setPricingError] = useState(false);

  const loadPlans = useCallback(async () => {
    setPricingError(false);
    // Force refresh so DB price edits appear on the next page load.
    const rows = await fetchPlanLimits(true);
    if (rows.length) {
      setPlans(buildPricingPlans(rows));
    } else {
      setPlans(null);
      setPricingError(true);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchPlanLimits(true).then((rows) => {
      if (cancelled) return;
      if (rows.length) {
        setPlans(buildPricingPlans(rows));
        setPricingError(false);
      } else {
        setPlans(null);
        setPricingError(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const vitraPlans = useMemo(() => (plans ?? []).map((p) => toVitraPlan(p, currentUser)), [plans, currentUser]);

  const handleSelect = useCallback(
    (vitraPlan: VitraPlan, billing: VitraBilling) => {
      const original = (plans ?? []).find((p) => p.id === vitraPlan.id);
      if (!original) return;

      if (!currentUser && original.id === 'free') {
        onOpenAuth('signup');
        return;
      }

      onSelectPlan(original, billing === 'yearly');
    },
    [plans, currentUser, onOpenAuth, onSelectPlan],
  );

  const header = (
    <div className="space-y-4">
      <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full border border-white/20 bg-white/10 text-xs font-mono text-white/85 backdrop-blur-sm">
        <span>Simple, Transparent Pricing</span>
      </div>

      <h2 className="text-3xl sm:text-5xl font-extrabold text-white tracking-tight">
        <span className="bg-gradient-to-r from-white via-zinc-200 to-zinc-400 bg-clip-text text-transparent">
          Keep 100% of Every Rupee Recovered.
        </span>
      </h2>

      <p className="text-white/75 text-sm sm:text-base leading-relaxed max-w-2xl mx-auto">
        No commission cuts. No hidden percentage take rates. Pick a plan and start recovering overdue invoices with a workflow that stays professional.
      </p>

      {!plans && !pricingError && (
        <div className="pt-2 flex items-center justify-center gap-2 text-sm text-white/75">
          <Loader2 className="w-4 h-4 animate-spin text-zinc-300" />
          Loading live pricing...
        </div>
      )}

      {pricingError && (
        <div className="mx-auto max-w-xl rounded-2xl border border-red-400/30 bg-red-500/10 p-4 text-center text-sm text-red-100 backdrop-blur-sm">
          Live pricing could not be loaded.{' '}
          <button
            type="button"
            onClick={loadPlans}
            className="inline-flex items-center gap-1 font-semibold underline underline-offset-2 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Retry
          </button>
        </div>
      )}
    </div>
  );

  return (
    <VitraPricing
      id="pricing"
      plans={vitraPlans}
      defaultYearly={true}
      currency="₹"
      ctaLabel="Get Started"
      tilt={11}
      water={true}
      onSelect={handleSelect}
      header={header}
      className="scroll-mt-20"
    />
  );
};
