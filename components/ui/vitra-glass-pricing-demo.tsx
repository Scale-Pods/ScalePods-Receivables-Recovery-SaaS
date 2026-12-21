"use client";

import VitraPricing from "@/components/ui/vitra-glass-pricing";

const settings = {
  defaultYearly: false,
  tilt: 11,
  water: true,
  currency: "$",
  ctaLabel: "Get Started",
};

export default function VitraGlassPricingDemo(props: Partial<typeof settings> = {}) {
  const s = { ...settings, ...props };
  return (
    <VitraPricing
      key={String(s.defaultYearly)}
      defaultYearly={s.defaultYearly}
      tilt={s.tilt}
      water={s.water}
      currency={s.currency}
      ctaLabel={s.ctaLabel}
    />
  );
}
