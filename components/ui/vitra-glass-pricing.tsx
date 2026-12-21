/**
 * Vitra — Glass Pricing Section, a free piece by Code and Chill.
 * More components: https://codeandchill.store/components?utm_source=21st&utm_medium=code
 *
 * Adapted for ScalePods: supports INR/whole-number pricing, 4 plans,
 * custom-price plans, current-plan state, white/grey moving gradient backdrop,
 * and app-specific callbacks.
 */
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { motion, useMotionValue, useReducedMotion, useSpring } from "motion/react";
import { ArrowRight, Check } from "lucide-react";
import { MeshDriftShader } from "./mesh-drift-shader";

/** Optional backdrop image (unused when using the default moving gradient). */
export const IMAGES = {
  backdrop: "",
};

export type VitraPlan = {
  id: string;
  name: string;
  /** Price per month, billed monthly. 0 = free. */
  monthly: number;
  /** Price per year (total), billed yearly. 0 = free. */
  yearly: number;
  features: string[];
  popular?: boolean;
  /** Replaces the default billing note. */
  note?: string;
  /** Replaces the numeric price (e.g. "Custom"). */
  priceLabel?: string;
  /** Per-plan CTA label override. */
  ctaLabel?: string;
  /** Mark as the user's current active plan. */
  isCurrent?: boolean;
  /** Optional badge text (overrides "Popular" when popular). */
  badge?: string;
};

export type VitraBilling = "monthly" | "yearly";

export type VitraPricingProps = {
  plans?: VitraPlan[];
  /** Backdrop photo the glass bends. */
  image?: string;
  defaultYearly?: boolean;
  /** Optional controlled billing state. */
  yearly?: boolean;
  defaultSelected?: string;
  /** Optional controlled selected plan id. */
  selectedId?: string;
  /** Allow clicking anywhere on a non-current card to select it. */
  selectOnCardClick?: boolean;
  /** Currency symbol/prefix, e.g. "$" or "₹". */
  currency?: string;
  ctaLabel?: string;
  /** Max card tilt in degrees on hover. 0 turns it off. */
  tilt?: number;
  /** Ripple the photo through the glass (Chromium); other browsers frost it. */
  water?: boolean;
  onSelect?: (plan: VitraPlan, billing: VitraBilling) => void;
  onBillingChange?: (billing: VitraBilling) => void;
  /** Format a numeric price (without currency). Defaults to locale string. */
  formatPrice?: (value: number, billing: VitraBilling) => string;
  /** Optional content rendered above the cards (title, subtitle, etc.). */
  header?: ReactNode;
  /** Optional content rendered below the billing switch (e.g. checkout bar). */
  footer?: ReactNode;
  /** Section id for anchor links. */
  id?: string;
  className?: string;
};

export const DEFAULT_PLANS: VitraPlan[] = [
  {
    id: "free",
    name: "Free Plan",
    monthly: 0,
    yearly: 0,
    features: [
      "Send up to 2 transfers per month",
      "Basic transaction history",
      "Email support",
      "Limited currency support (USD, EUR, GBP)",
      "Basic security features",
    ],
  },
  {
    id: "standard",
    name: "Standard Plan",
    monthly: 9.99,
    yearly: 95.88,
    popular: true,
    features: [
      "Unlimited transfers",
      "Transaction history with export options",
      "Priority email support",
      "Expanded currency support",
      "Advanced security features",
    ],
  },
  {
    id: "pro",
    name: "Pro Plan",
    monthly: 19.99,
    yearly: 191.88,
    features: [
      "Unlimited transfers with priority processing",
      "Comprehensive transaction analytics",
      "24/7 priority support",
      "Full currency support",
      "Enhanced security features",
    ],
  },
];

const EASE = [0.16, 1, 0.3, 1] as const;

function useFinePointer() {
  const [fine, setFine] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(hover: hover) and (pointer: fine)");
    setFine(mq.matches);
    const on = () => setFine(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return fine;
}

function defaultFormatPrice(value: number): string {
  if (Number.isInteger(value)) return value.toLocaleString("en-IN");
  return value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/* ───────────────────────── price display ───────────────────────── */

function PriceDisplay({
  value,
  live,
  currency,
  priceLabel,
  billing,
  format,
}: {
  value: number;
  live: boolean;
  currency: string;
  priceLabel?: string;
  billing: VitraBilling;
  format: (value: number, billing: VitraBilling) => string;
}) {
  if (priceLabel) return <span className="vt-price">{priceLabel}</span>;
  if (value === 0) return <span className="vt-price">Free</span>;

  const shown = live ? value : 0;
  const text = format(shown, billing);
  const suffix = billing === "yearly" ? "/yr" : "/mo";

  return (
    <span className="vt-price" aria-hidden="true">
      <span className="vt-price-num" key={`${billing}-${text}`}>
        <span className="vt-currency">{currency}</span>
        {text}
      </span>
      <span className="vt-per">{suffix}</span>
    </span>
  );
}

/* ───────────────────────── call to action ───────────────────────── */

type Phase = "idle" | "busy" | "done";
type Ripple = { id: number; x: number; y: number; to: number };

function CtaButton({
  label,
  planName,
  selected,
  disabled,
  fine,
  reduce,
  index,
  onConfirm,
}: {
  label: string;
  planName: string;
  selected: boolean;
  disabled?: boolean;
  fine: boolean;
  reduce: boolean;
  index: number;
  onConfirm: () => void;
}) {
  const body = useRef<HTMLSpanElement>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [pressed, setPressed] = useState(false);
  const [ripples, setRipples] = useState<Ripple[]>([]);
  const lx = useSpring(0, { stiffness: 220, damping: 26 });
  const ly = useSpring(0, { stiffness: 220, damping: 26 });

  useEffect(() => {
    if (phase === "idle") return;
    const t = window.setTimeout(
      () => {
        if (phase === "busy") {
          onConfirm();
          setPhase("done");
        } else setPhase("idle");
      },
      phase === "busy" ? (reduce ? 200 : 750) : 1800,
    );
    return () => window.clearTimeout(t);
  }, [phase, onConfirm, reduce]);

  const move = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!fine || reduce || disabled) return;
    const r = e.currentTarget.getBoundingClientRect();
    lx.set(((e.clientX - r.left) / r.width - 0.5) * 10);
    ly.set(((e.clientY - r.top) / r.height - 0.5) * 6);
  };
  const release = () => {
    setPressed(false);
    lx.set(0);
    ly.set(0);
  };

  const down = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (disabled) return;
    setPressed(true);
    if (reduce || phase !== "idle" || !body.current) return;
    const r = body.current.getBoundingClientRect();
    setRipples((rs) => [
      ...rs,
      { id: e.timeStamp, x: e.clientX - r.left, y: e.clientY - r.top, to: (r.width / 40) * 2.4 },
    ]);
  };

  const text = (
    <>
      <span>{label}</span>
      <span>{label}</span>
    </>
  );

  if (disabled) {
    return (
      <div
        className="vt-cta vt-in-up is-on is-current"
        style={{ "--vt-d": `${1.2 + index * 0.1}s` } as CSSProperties}
        aria-label={`Current plan: ${planName}`}
      >
        <span className="vt-cta-body">
          <span className="vt-cta-fill" />
          <span className="vt-labels vt-labels-dark" style={{ opacity: 1, transform: "none" }}>
            <span>Current Active Plan</span>
          </span>
          <span className="vt-chip">
            <span className="vt-chip-bg" />
            <span className="vt-arrows" style={{ color: "var(--vt-ink)" }}>
              <Check size={14} strokeWidth={2.2} />
            </span>
          </span>
        </span>
      </div>
    );
  }

  return (
    <button
      type="button"
      className={`vt-cta vt-in-up${selected ? " is-on" : ""} is-${phase}`}
      style={{ "--vt-d": `${1.2 + index * 0.1}s` } as CSSProperties}
      aria-busy={phase === "busy"}
      aria-disabled={phase !== "idle"}
      onPointerMove={move}
      onPointerDown={down}
      onPointerUp={() => setPressed(false)}
      onPointerLeave={release}
      onPointerCancel={release}
      onClick={() => {
        if (phase === "idle") setPhase("busy");
      }}
    >
      <motion.span
        ref={body}
        className="vt-cta-body"
        aria-hidden="true"
        style={{ x: lx, y: ly }}
        animate={{ scale: pressed && !reduce ? 0.965 : 1 }}
        transition={pressed ? { duration: 0.18, ease: "easeOut" } : { type: "spring", stiffness: 420, damping: 20 }}
      >
        <span className="vt-cta-fill" />
        <span className="vt-cta-shine" />
        {ripples.map((r) => (
          <motion.span
            key={r.id}
            className="vt-ripple"
            style={{ left: r.x, top: r.y }}
            initial={{ scale: 0, opacity: 0.55 }}
            animate={{ scale: r.to, opacity: 0 }}
            transition={{ duration: 0.9, ease: [0.25, 1, 0.5, 1] }}
            onAnimationComplete={() => setRipples((rs) => rs.filter((x) => x.id !== r.id))}
          />
        ))}
        <span className="vt-labels vt-labels-light">{text}</span>
        <span className="vt-labels vt-labels-dark">{text}</span>
        <span className="vt-chip">
          <span className="vt-chip-bg" />
          <span className="vt-arrows">
            <ArrowRight size={14} strokeWidth={2} />
            <ArrowRight size={14} strokeWidth={2} />
          </span>
        </span>
        <span className="vt-spin" />
        <span className="vt-done">
          <Check size={14} strokeWidth={2.4} /> Plan selected
        </span>
      </motion.span>
      <span className="vt-sr">
        {phase === "busy" ? `Selecting the ${planName}` : `${label} with the ${planName}`}
      </span>
    </button>
  );
}
/* ───────────────────────── plan card ───────────────────────── */

function PlanCard({
  plan,
  index,
  yearly,
  live,
  ready,
  selected,
  selectOnCardClick,
  sweep,
  currency,
  ctaLabel,
  tilt,
  fine,
  reduce,
  format,
  onSelect,
}: {
  plan: VitraPlan;
  index: number;
  yearly: boolean;
  live: boolean;
  ready: boolean;
  selected: boolean;
  selectOnCardClick?: boolean;
  sweep: number;
  currency: string;
  ctaLabel: string;
  tilt: number;
  fine: boolean;
  reduce: boolean;
  format: (value: number, billing: VitraBilling) => string;
  onSelect: (id: string) => void;
}) {
  const rx = useSpring(0, { stiffness: 120, damping: 20 });
  const ry = useSpring(0, { stiffness: 120, damping: 20 });
  const gx = useSpring(0, { stiffness: 260, damping: 30 });
  const gy = useSpring(0, { stiffness: 260, damping: 30 });
  const [glare, setGlare] = useState(false);
  const canTilt = fine && !reduce && ready && tilt > 0;

  const move = (e: ReactPointerEvent<HTMLElement>) => {
    if (!canTilt) return;
    const r = e.currentTarget.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width;
    const py = (e.clientY - r.top) / r.height;
    ry.set((px - 0.5) * tilt);
    rx.set((0.5 - py) * tilt * 0.82);
    gx.set(e.clientX - r.left);
    gy.set(e.clientY - r.top);
    if (!glare) setGlare(true);
  };
  const leave = () => {
    rx.set(0);
    ry.set(0);
    setGlare(false);
  };

  const confirm = useCallback(() => onSelect(plan.id), [onSelect, plan.id]);
  const billing: VitraBilling = yearly ? "yearly" : "monthly";
  const value = yearly ? plan.yearly : plan.monthly;
  const money = (n: number) => `${currency}${format(n, billing)}`;

  let meta: string;
  if (plan.note) {
    meta = plan.note;
  } else if (plan.priceLabel) {
    meta = "Tailored to your volume";
  } else if (plan.monthly === 0 && plan.yearly === 0) {
    meta = "Free forever";
  } else if (yearly) {
    const monthlyTotal = plan.monthly * 12;
    const discount =
      monthlyTotal > 0 && plan.yearly > 0
        ? Math.max(0, Math.round((1 - plan.yearly / monthlyTotal) * 100))
        : 0;
    meta =
      discount > 0
        ? `${money(plan.yearly)} billed yearly · Save ${discount}%`
        : `${money(plan.yearly)} billed yearly`;
  } else {
    meta = "Billed monthly, cancel anytime";
  }

  const spoken = plan.priceLabel
    ? plan.priceLabel
    : plan.monthly === 0 && plan.yearly === 0
      ? "Free"
      : `${money(value)} per ${yearly ? "year" : "month"}`;
  const d = (s: number) => ({ "--vt-d": `${s}s` }) as CSSProperties;
  const planCta = plan.isCurrent ? "Current Active Plan" : (plan.ctaLabel ?? ctaLabel);
  const badge = plan.badge ?? (plan.popular ? "Popular" : undefined);

  const canCardSelect = Boolean(selectOnCardClick && !plan.isCurrent);

  return (
    <article
      className={`vt-slot${plan.popular ? " is-popular" : ""}${selected ? " is-selected" : ""}${plan.isCurrent ? " is-current" : ""}${canCardSelect ? " is-selectable" : ""}`}
      aria-labelledby={`${plan.id}-vt-name`}
      onPointerMove={move}
      onPointerLeave={leave}
      onClick={
        canCardSelect
          ? (e) => {
              if ((e.target as HTMLElement).closest(".vt-cta")) return;
              confirm();
            }
          : undefined
      }
    >
      <div className="vt-lift" style={d(0.3 + index * 0.13)}>
        <motion.div
          className="vt-card"
          style={{ rotateX: rx, rotateY: ry, transformPerspective: 1100, ...d(0.3 + index * 0.13) }}
        >
          <div className="vt-rim" aria-hidden="true">
            <i />
          </div>
          <div className="vt-sheen" aria-hidden="true" />
          <motion.div
            className="vt-glare"
            aria-hidden="true"
            style={{ x: gx, y: gy }}
            animate={{ opacity: glare ? 1 : 0 }}
            transition={{ duration: glare ? 0.45 : 0.7, ease: EASE }}
          />
          {sweep > 0 && !reduce && (
            <div key={sweep} className="vt-sweep" aria-hidden="true" style={{ animationDelay: `${index * 0.09}s` }} />
          )}

          {badge && (
            <span className={`vt-pop vt-in-pop${plan.isCurrent ? " is-current" : ""}`} style={d(1.25)}>
              {badge}
            </span>
          )}

          <header className="vt-head">
            <h3 className="vt-amount">
              <PriceDisplay
                value={value}
                live={live}
                currency={currency}
                priceLabel={plan.priceLabel}
                billing={billing}
                format={format}
              />
              <span className="vt-sr">{spoken}</span>
            </h3>
            <p className="vt-name vt-in-up" id={`${plan.id}-vt-name`} style={d(0.85 + index * 0.06)}>
              {plan.name}
            </p>
            <p className="vt-meta vt-in-up" style={d(0.91 + index * 0.06)}>
              <span key={meta}>{meta}</span>
            </p>
          </header>

          <hr className="vt-rule" style={d(0.85 + index * 0.12)} />

          <ul className="vt-feats">
            {plan.features.map((f, j) => (
              <li className="vt-feat" key={`${plan.id}-${j}`} style={d(0.9 + (index * plan.features.length + j) * 0.035)}>
                <span className="vt-feat-ic">
                  <Check size={12} strokeWidth={2.2} />
                </span>
                <span>{f}</span>
              </li>
            ))}
          </ul>

          <CtaButton
            label={planCta}
            planName={plan.name}
            selected={selected}
            disabled={plan.isCurrent}
            fine={fine}
            reduce={reduce}
            index={index}
            onConfirm={confirm}
          />
        </motion.div>
      </div>
    </article>
  );
}
/* ───────────────────────── section ───────────────────────── */

/**
 * Vitra: glass pricing cards over a photo. The panes tilt toward the cursor
 * with a glare, an iridescent rim circles each edge, prices roll in and a
 * monthly / yearly switch sends a light sweep across them.
 */
export default function VitraPricing({
  plans = DEFAULT_PLANS,
  image: _image,
  defaultYearly = false,
  yearly: controlledYearly,
  defaultSelected,
  selectedId: controlledSelectedId,
  selectOnCardClick = false,
  currency = "$",
  ctaLabel = "Get Started",
  tilt = 11,
  water = true,
  onSelect,
  onBillingChange,
  formatPrice = defaultFormatPrice,
  header,
  footer,
  id,
  className = "",
}: VitraPricingProps) {
  const reduce = useReducedMotion() ?? false;
  const fine = useFinePointer();
  const grid = useRef<HTMLDivElement>(null);
  const [uncontrolledYearly, setUncontrolledYearly] = useState(defaultYearly);
  const yearly = controlledYearly ?? uncontrolledYearly;
  const [live, setLive] = useState(false);
  const [ready, setReady] = useState(false);
  const [sweep, setSweep] = useState(0);
  const [msg, setMsg] = useState("");
  const [uncontrolledSelected, setUncontrolledSelected] = useState(
    defaultSelected ?? plans.find((p) => p.popular)?.id ?? plans[0]?.id ?? "",
  );
  const selected = controlledSelectedId ?? uncontrolledSelected;
  const filterId = `vt-water-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;

  // Biggest yearly saving across the paid plans, e.g. 20.
  const save = Math.max(
    0,
    ...plans
      .filter((p) => p.monthly > 0 && p.yearly > 0 && !p.priceLabel)
      .map((p) => {
        const monthlyTotal = p.monthly * 12;
        if (monthlyTotal <= 0) return 0;
        return Math.round((1 - p.yearly / monthlyTotal) * 100);
      }),
  );

  // The intro lands, then prices roll and tilt wakes up.
  useEffect(() => {
    if (reduce) {
      setLive(true);
      setReady(true);
      return;
    }
    const a = window.setTimeout(() => setLive(true), 800);
    const b = window.setTimeout(() => setReady(true), 2400);
    return () => {
      window.clearTimeout(a);
      window.clearTimeout(b);
    };
  }, [reduce]);

  // Phones: open the swipe row on the popular plan.
  useLayoutEffect(() => {
    const g = grid.current;
    if (!g || g.scrollWidth <= g.clientWidth) return;
    const i = Math.max(
      0,
      plans.findIndex((p) => p.popular),
    );
    const el = g.children[i] as HTMLElement | undefined;
    if (el) g.scrollLeft = el.offsetLeft - (g.clientWidth - el.offsetWidth) / 2;
  }, [plans]);

  // The photo leans away from the cursor, under the glass.
  const px = useMotionValue(0);
  const py = useMotionValue(0);
  const sx = useSpring(px, { stiffness: 40, damping: 18 });
  const sy = useSpring(py, { stiffness: 40, damping: 18 });
  const lean = (e: ReactPointerEvent<HTMLElement>) => {
    if (!fine || reduce || !ready) return;
    const r = e.currentTarget.getBoundingClientRect();
    px.set(((e.clientX - r.left) / r.width - 0.5) * -34);
    py.set(((e.clientY - r.top) / r.height - 0.5) * -20);
  };

  const toggle = () => {
    const next = !yearly;
    if (controlledYearly === undefined) {
      setUncontrolledYearly(next);
    }
    setSweep((s) => s + 1);
    setMsg(next ? `Billed yearly. You save ${save} percent.` : "Billed monthly.");
    onBillingChange?.(next ? "yearly" : "monthly");
  };

  const choose = useCallback(
    (id: string) => {
      if (controlledSelectedId === undefined) {
        setUncontrolledSelected(id);
      }
      const plan = plans.find((p) => p.id === id);
      if (!plan) return;
      setMsg(`${plan.name} selected.`);
      onSelect?.(plan, yearly ? "yearly" : "monthly");
    },
    [controlledSelectedId, plans, onSelect, yearly],
  );

  const cols = Math.max(1, plans.length);

  return (
    <section
      id={id}
      className={`vt-stage${reduce ? " vt-still" : ""} ${className}`}
      aria-label="Pricing"
      onPointerMove={lean}
      style={{ "--vt-cols": String(cols) } as CSSProperties}
    >
      <style>{css(water ? filterId : null)}</style>

      <div className="vt-photo" aria-hidden="true">
        <MeshDriftShader />
      </div>
      <div className="vt-shade" aria-hidden="true" />

      {water && (
        <svg className="vt-defs" aria-hidden="true" width="0" height="0">
          <filter id={filterId} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
            <feTurbulence type="fractalNoise" baseFrequency="0.006 0.011" numOctaves={2} seed={7} result="n" />
            <feDisplacementMap in="SourceGraphic" in2="n" scale={46} xChannelSelector="R" yChannelSelector="G" result="d" />
            <feGaussianBlur in="d" stdDeviation={7} result="b" />
            <feColorMatrix in="b" type="saturate" values="1.45" />
          </filter>
        </svg>
      )}

      {header ? <div className="vt-header">{header}</div> : null}

      {plans.length > 0 && (
        <div ref={grid} className="vt-grid">
          {plans.map((p, i) => (
            <PlanCard
              key={p.id}
              plan={p}
              index={i}
              yearly={yearly}
              live={live}
              ready={ready}
              selected={selected === p.id}
              selectOnCardClick={selectOnCardClick}
              sweep={sweep}
              currency={currency}
              ctaLabel={ctaLabel}
              tilt={tilt}
              fine={fine}
              reduce={reduce}
              format={formatPrice}
              onSelect={choose}
            />
          ))}
        </div>
      )}

      {plans.length > 0 && (
        <div className="vt-billing-row vt-in-up" style={{ "--vt-d": "1.45s" } as CSSProperties}>
          <button
            type="button"
            role="switch"
            aria-checked={yearly}
            className={`vt-billing${yearly ? " is-on" : ""}`}
            onClick={toggle}
          >
            <span className="vt-switch" aria-hidden="true">
              <span className="vt-switch-on" />
              <span className="vt-knob">
                <i>
                  <b />
                </i>
              </span>
            </span>
            <span>Billed Yearly</span>
            {save > 0 && (
              <span className="vt-save" aria-hidden={!yearly}>
                Save up to {save}%
              </span>
            )}
          </button>
        </div>
      )}

      {footer ? <div className="vt-footer">{footer}</div> : null}

      <p className="vt-sr" aria-live="polite">
        {msg}
      </p>
    </section>
  );
}
/* ───────────────────────── styles ───────────────────────── */

const css = (filterId: string | null) => `
.vt-stage{
  --vt-cream:#f6f5f2; --vt-ink:#0d0d0d; --vt-amber:#ffbe73; --vt-cyan:#7fd6ff;
  --vt-ease:cubic-bezier(.22,1,.36,1); --vt-expo:cubic-bezier(.16,1,.3,1); --vt-spring:cubic-bezier(.34,1.56,.64,1);
  --vt-cols:3;
  position:relative; isolation:isolate; min-height:100dvh; width:100%;
  display:flex; flex-direction:column; align-items:center; justify-content:center;
  padding:clamp(28px,6vh,72px) 16px clamp(28px,5vh,56px); overflow:hidden;
  background:#101010; color:rgba(246,245,242,.92);
  font:400 14px/1.45 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;
  -webkit-font-smoothing:antialiased; color-scheme:dark;
}
.vt-stage *,.vt-stage *::before,.vt-stage *::after{box-sizing:border-box}
.vt-stage button{font:inherit;color:inherit}
.vt-sr{position:absolute!important;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}

/* WebGL Mesh drift backdrop */
.vt-photo{position:absolute;inset:0;z-index:0;overflow:hidden;pointer-events:none;animation:vt-fade 1.2s ease-out both}
.vt-shade{position:absolute;inset:0;z-index:0;pointer-events:none;background:
  radial-gradient(120% 90% at 50% 45%,rgba(16,16,16,.14),rgba(16,16,16,.58)),
  linear-gradient(180deg,rgba(16,16,16,.46),rgba(16,16,16,.14) 45%,rgba(16,16,16,.48))}
.vt-defs{position:absolute;width:0;height:0}
@keyframes vt-fade{from{opacity:0}}

/* intro: each part rises on its own delay (--vt-d) */
.vt-lift{display:flex;flex:1;animation:vt-lift 1.6s var(--vt-expo) var(--vt-d) both;transform-origin:50% 100%}
.vt-in-up{animation:vt-up .9s var(--vt-expo) var(--vt-d) both}
.vt-in-pop{animation:vt-pop .8s var(--vt-spring) var(--vt-d) both}
@keyframes vt-lift{from{transform:translateY(90px) scale(.97)}}
@keyframes vt-up{from{transform:translateY(16px);opacity:0}}
@keyframes vt-pop{from{transform:scale(.6);opacity:0}}
@keyframes vt-in{from{opacity:0}}
@keyframes vt-draw{from{transform:scaleX(0)}}
@keyframes vt-feat{from{transform:translateX(-16px);opacity:0}}
@keyframes vt-ic{from{transform:scale(0) rotate(-90deg)}}

/* header & footer */
.vt-header{position:relative;z-index:2;width:100%;max-width:1280px;margin:0 auto clamp(28px,5vh,52px);text-align:center}
.vt-footer{position:relative;z-index:2;width:100%;max-width:1160px;margin:clamp(20px,3.5vh,36px) auto 0}

/* grid */
.vt-grid{position:relative;z-index:2;display:grid;grid-template-columns:repeat(var(--vt-cols),minmax(0,330px));justify-content:center;gap:18px;width:100%;max-width:1400px}
.vt-slot{position:relative;display:flex;min-width:0}
.vt-slot.is-selectable .vt-card{cursor:pointer}

.vt-card{
  position:relative;flex:1;display:flex;flex-direction:column;min-height:540px;min-width:0;
  border-radius:26px;border:1px solid rgba(255,255,255,.22);
  background:linear-gradient(150deg,rgba(255,255,255,.2),rgba(255,255,255,.06) 34%,rgba(255,255,255,.02) 62%,rgba(255,255,255,.12)),rgba(10,12,16,.34);
  -webkit-backdrop-filter:blur(14px) saturate(160%);backdrop-filter:blur(14px) saturate(160%);
  ${filterId ? `backdrop-filter:url(#${filterId}) brightness(1.04);` : ""}
  box-shadow:inset 1.5px 1.5px 0 rgba(255,255,255,.55),inset -1px -1px 0 rgba(255,255,255,.14),inset 0 0 0 1px rgba(255,255,255,.06),
    inset 0 18px 40px -18px rgba(255,255,255,.22),inset 0 -30px 60px -30px rgba(255,255,255,.12),0 30px 70px -28px rgba(0,0,0,.75);
  text-shadow:0 1px 14px rgba(0,0,0,.45);overflow:hidden;
  animation:vt-in 1.6s var(--vt-expo) var(--vt-d) both;
}

/* iridescent rim: a turning conic masked to the 1px edge */
.vt-rim{position:absolute;inset:0;z-index:3;border-radius:inherit;padding:1px;
  -webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;
  mask:linear-gradient(#000 0 0) content-box exclude,linear-gradient(#000 0 0);
  overflow:hidden;pointer-events:none;opacity:.5;transition:opacity .7s var(--vt-ease)}
.vt-rim i{position:absolute;inset:-60%;animation:vt-spin 10s linear infinite;background:conic-gradient(from 0deg,
  transparent 0 6%,var(--vt-amber) 11%,transparent 17%,transparent 30%,rgba(255,255,255,.95) 36%,transparent 42%,
  transparent 55%,var(--vt-cyan) 61%,transparent 67%,transparent 80%,rgba(255,255,255,.7) 86%,transparent 92%)}
.vt-slot:nth-child(2) .vt-rim i{animation-duration:8s;animation-direction:reverse}
.vt-slot:nth-child(3) .vt-rim i{animation-duration:12s}
.vt-slot:nth-child(4) .vt-rim i{animation-duration:9s;animation-direction:reverse}
.vt-slot.is-selected .vt-rim,.vt-slot:hover .vt-rim{opacity:1}
@keyframes vt-spin{to{transform:rotate(1turn)}}

/* the popular plan: taller, a brighter rim that never dims, a soft halo */
.vt-slot.is-popular{margin-block:-16px;z-index:1}
.vt-slot.is-popular .vt-head{padding-top:88px}
.vt-slot.is-popular::before{content:"";position:absolute;inset:-40px -30px;z-index:-1;pointer-events:none;border-radius:60px;
  background:radial-gradient(50% 50% at 50% 40%,rgba(255,255,255,.14),rgba(255,255,255,.04) 55%,transparent 75%)}
.vt-slot.is-popular .vt-card{border-color:rgba(255,255,255,.26);box-shadow:inset 0 1px 0 rgba(255,255,255,.45),inset 0 0 30px rgba(255,255,255,.04),
  0 40px 90px -30px rgba(0,0,0,.95),0 0 90px -12px rgba(255,255,255,.22)}
.vt-slot.is-popular .vt-rim{padding:1.5px;opacity:1}
.vt-slot.is-popular .vt-rim::before{content:"";position:absolute;inset:0;
  background:linear-gradient(180deg,rgba(255,255,255,.85),rgba(255,255,255,.25) 30%,rgba(255,255,255,.12) 70%,rgba(255,255,255,.5))}
.vt-slot.is-popular .vt-rim i{background:conic-gradient(from 0deg,
  transparent 0 4%,var(--vt-amber) 10%,#fff 13%,transparent 20%,transparent 28%,var(--vt-cyan) 35%,#fff 38%,transparent 45%,
  transparent 53%,var(--vt-amber) 60%,transparent 66%,transparent 76%,#fff 82%,var(--vt-cyan) 86%,transparent 93%)}

.vt-sheen{position:absolute;inset:0;pointer-events:none;background:
  radial-gradient(70% 34% at 18% 0%,rgba(255,255,255,.34),transparent 70%),
  radial-gradient(60% 22% at 90% 100%,rgba(255,255,255,.14),transparent 70%),
  linear-gradient(115deg,transparent 38%,rgba(255,255,255,.07) 46%,transparent 54%)}
.vt-glare{position:absolute;left:0;top:0;width:460px;height:460px;margin:-230px 0 0 -230px;border-radius:50%;pointer-events:none;opacity:0;
  background:radial-gradient(circle,rgba(255,255,255,.14),rgba(255,255,255,.04) 35%,transparent 62%)}
.vt-sweep{position:absolute;top:-10%;bottom:-10%;left:0;width:70%;pointer-events:none;
  background:linear-gradient(100deg,transparent 20%,rgba(255,255,255,.08) 42%,rgba(255,255,255,.2) 50%,rgba(255,255,255,.08) 58%,transparent 80%);
  animation:vt-sweep 1.15s cubic-bezier(.65,0,.35,1) both}
@keyframes vt-sweep{from{transform:translateX(-170%)}to{transform:translateX(170%)}}

.vt-head,.vt-rule,.vt-feats,.vt-cta,.vt-pop{position:relative;z-index:2}
.vt-pop{position:absolute;top:22px;right:22px;padding:5px 11px;border-radius:999px;overflow:hidden;
  font-size:11px;font-weight:500;letter-spacing:.02em;color:var(--vt-cream);
  background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.16)}
.vt-pop.is-current{background:rgba(52,211,153,.16);border-color:rgba(52,211,153,.35);color:#a7f3d0}
.vt-pop::after{content:"";position:absolute;inset:0;transform:translateX(-120%);
  background:linear-gradient(100deg,transparent 30%,rgba(255,255,255,.45) 50%,transparent 70%);
  animation:vt-shimmer 3.6s var(--vt-ease) 2.4s infinite}
@keyframes vt-shimmer{0%{transform:translateX(-120%)}45%,100%{transform:translateX(120%)}}

.vt-head{padding:72px 28px 0}
.vt-amount{margin:0;font-size:clamp(30px,2.8vw,42px);font-weight:600;line-height:1.1;letter-spacing:-.01em;color:var(--vt-cream);min-height:1.1em}
.vt-name{margin:8px 0 0;font-size:14px;color:rgba(246,245,242,.82)}
.vt-meta{margin:2px 0 0;min-height:1.5em;overflow:clip;font-size:12px;color:rgba(246,245,242,.66);text-shadow:none}
.vt-meta span{display:block;animation:vt-rise .6s var(--vt-ease) both}
@keyframes vt-rise{from{transform:translateY(100%);opacity:0}}
.vt-rule{margin:24px 28px 28px;height:1px;border:0;background:linear-gradient(90deg,rgba(255,255,255,.3),rgba(255,255,255,.12));
  transform-origin:0 50%;animation:vt-draw 1.2s var(--vt-expo) var(--vt-d) both}
.vt-feats{list-style:none;margin:0 0 36px;padding:0 28px;display:grid;gap:14px;flex:1}
.vt-feat{display:flex;align-items:flex-start;gap:14px;font-size:12.5px;line-height:1.45;color:rgba(246,245,242,.94);animation:vt-feat .85s var(--vt-expo) var(--vt-d) both}
.vt-feat-ic{flex:none;display:grid;place-items:center;width:26px;height:26px;border-radius:50%;color:var(--vt-cream);margin-top:-2px;
  background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.08);animation:vt-ic .8s cubic-bezier(.34,2.2,.64,1) calc(var(--vt-d) + .05s) both}

/* price */
.vt-price{display:inline-flex;align-items:baseline;gap:2px;font-variant-numeric:tabular-nums;text-shadow:none;flex-wrap:wrap}
.vt-price-num{display:inline-flex;align-items:baseline;gap:2px;animation:vt-rise .5s var(--vt-ease) both}
.vt-currency{font-size:.82em;opacity:.92}
.vt-per{margin-left:.08em;font-size:.42em;font-weight:500;letter-spacing:.01em;color:rgba(246,245,242,.72)}

/* call to action: the button is a still hit area, the body leans and sinks */
.vt-cta{position:relative;display:block;margin:auto 10px 10px;height:54px;padding:0;border:0;border-radius:999px;background:none;
  cursor:pointer;touch-action:manipulation;font-size:13px;font-weight:500;letter-spacing:.01em;-webkit-tap-highlight-color:transparent}
.vt-cta[aria-disabled="true"]{cursor:default}
.vt-cta.is-busy{cursor:progress}
.vt-cta:focus{outline:0}
.vt-cta:focus-visible .vt-cta-body{outline:2px solid var(--vt-cream);outline-offset:4px}
.vt-cta::before{content:"";position:absolute;inset:8px 14px -6px;border-radius:inherit;pointer-events:none;
  background:radial-gradient(60% 100% at 50% 100%,rgba(255,255,255,.32),transparent 70%);opacity:0;transition:opacity .6s var(--vt-ease)}
.vt-cta.is-on::before,.vt-cta.is-busy::before,.vt-cta.is-done::before{opacity:1}
.vt-cta-body{position:absolute;inset:0;display:block;overflow:hidden;border-radius:inherit;
  background:linear-gradient(180deg,rgba(255,255,255,.1),rgba(255,255,255,.02) 60%),rgba(0,0,0,.5);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.16),inset 0 -1px 0 rgba(0,0,0,.45),0 10px 24px -12px rgba(0,0,0,.9)}
.vt-cta-body::after{content:"";position:absolute;inset:0;z-index:6;border-radius:inherit;padding:1px;pointer-events:none;
  background:linear-gradient(180deg,rgba(255,255,255,.5),rgba(255,255,255,.1) 50%,rgba(255,255,255,.26));
  -webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;
  mask:linear-gradient(#000 0 0) content-box exclude,linear-gradient(#000 0 0);opacity:.6;transition:opacity .4s var(--vt-ease)}
.vt-cta:hover .vt-cta-body::after{opacity:1}
.vt-cta-fill{position:absolute;inset:0;border-radius:inherit;background:linear-gradient(180deg,#fff,#eeede8 70%,#e2e0da);
  box-shadow:inset 0 -2px 6px rgba(0,0,0,.08),inset 0 1px 0 #fff;transform:translateY(102%);transition:transform .7s var(--vt-ease)}
.vt-cta.is-on .vt-cta-fill,.vt-cta.is-busy .vt-cta-fill,.vt-cta.is-done .vt-cta-fill{transform:none}
.vt-cta-shine{position:absolute;top:0;bottom:0;left:0;width:45%;z-index:2;pointer-events:none;
  background:linear-gradient(100deg,transparent,rgba(255,255,255,.22) 50%,transparent);transform:translateX(-160%) skewX(-18deg)}
.vt-cta.is-on .vt-cta-shine{background:linear-gradient(100deg,transparent,rgba(255,255,255,.95) 50%,transparent)}
.vt-cta:hover .vt-cta-shine{animation:vt-shine .95s var(--vt-ease)}
@keyframes vt-shine{to{transform:translateX(330%) skewX(-18deg)}}
.vt-labels{position:absolute;left:0;right:0;top:50%;z-index:3;height:1.6em;margin-top:-.8em;line-height:1.6em;display:grid;overflow:clip;
  transition:opacity .4s var(--vt-ease),transform .55s var(--vt-ease)}
.vt-labels>span{grid-area:1/1;place-self:center;transition:transform .55s var(--vt-ease);padding:0 56px 0 18px;white-space:nowrap}
.vt-labels>span+span{transform:translateY(110%)}
.vt-cta:hover .vt-labels>span:first-child{transform:translateY(-110%)}
.vt-cta:hover .vt-labels>span+span{transform:none}
.vt-labels-light{color:var(--vt-cream)}
.vt-labels-dark{color:var(--vt-ink);opacity:0}
.vt-cta.is-on .vt-labels-light{opacity:0}
.vt-cta.is-on .vt-labels-dark{opacity:1}
.vt-chip{position:absolute;top:6px;bottom:6px;right:6px;z-index:4;aspect-ratio:1;display:grid;place-items:center;border-radius:50%;overflow:hidden;
  transition:opacity .35s var(--vt-ease),transform .5s var(--vt-spring)}
.vt-chip-bg{position:absolute;inset:0;border-radius:inherit;background:rgba(255,255,255,.09);border:1px solid rgba(255,255,255,.14)}
.vt-chip-bg::after{content:"";position:absolute;inset:-1px;border-radius:inherit;background:var(--vt-cream);transform:scale(0);transition:transform .5s var(--vt-spring)}
.vt-cta:hover .vt-chip-bg::after{transform:none}
.vt-cta.is-on .vt-chip-bg,.vt-cta.is-on .vt-chip-bg::after{background:var(--vt-ink);border-color:var(--vt-ink)}
.vt-arrows{position:relative;width:14px;height:14px}
.vt-arrows svg{position:absolute;inset:0;transition:transform .5s var(--vt-ease)}
.vt-arrows svg:first-child{color:var(--vt-cream)}
.vt-arrows svg+svg{color:var(--vt-ink);transform:translateX(-190%)}
.vt-cta.is-on .vt-arrows svg{color:var(--vt-cream)}
.vt-cta:hover .vt-arrows svg:first-child{transform:translateX(190%)}
.vt-cta:hover .vt-arrows svg+svg{transform:none}
.vt-spin{position:absolute;left:50%;top:50%;z-index:5;width:20px;height:20px;margin:-10px 0 0 -10px;border-radius:50%;
  border:2px solid rgba(13,13,13,.15);border-top-color:var(--vt-ink);opacity:0;transition:opacity .3s var(--vt-ease)}
.vt-cta.is-busy .vt-spin{opacity:1;animation:vt-spin .7s linear infinite}
.vt-done{position:absolute;inset:0;z-index:5;display:flex;align-items:center;justify-content:center;gap:8px;color:var(--vt-ink);
  opacity:0;transform:translateY(100%);transition:opacity .45s var(--vt-ease),transform .55s var(--vt-spring)}
.vt-done svg{transform:scale(0) rotate(-45deg);transition:transform .5s var(--vt-spring) .12s}
.vt-cta.is-done .vt-done{opacity:1;transform:none}
.vt-cta.is-done .vt-done svg{transform:none}
.vt-cta.is-busy .vt-labels,.vt-cta.is-done .vt-labels{opacity:0!important;transform:translateY(-100%)}
.vt-cta.is-busy .vt-chip,.vt-cta.is-done .vt-chip{opacity:0;transform:scale(.5)}
.vt-ripple{position:absolute;z-index:2;width:40px;height:40px;margin:-20px 0 0 -20px;border-radius:50%;pointer-events:none;background:rgba(150,150,150,.4)}
.vt-cta.is-current{cursor:default}

/* billing switch */
.vt-billing-row{position:relative;z-index:2;margin-top:clamp(24px,4vh,40px)}
.vt-billing{display:inline-flex;align-items:center;gap:16px;padding:8px 12px;border:0;border-radius:999px;background:none;cursor:pointer;
  font-size:19px;font-weight:300;color:rgba(246,245,242,.78)}
.vt-billing:focus{outline:0}
.vt-billing:focus-visible{outline:2px solid var(--vt-cream);outline-offset:4px}
.vt-switch{position:relative;flex:none;width:46px;height:26px;border-radius:999px;border:1px solid rgba(255,255,255,.34);background:rgba(255,255,255,.06)}
.vt-switch-on{position:absolute;inset:-1px;border-radius:inherit;background:var(--vt-cream);opacity:0;transition:opacity .35s var(--vt-ease)}
.vt-knob{position:absolute;top:3px;left:3px;width:18px;height:18px;transition:transform .55s var(--vt-spring)}
.vt-knob i{position:relative;display:block;width:100%;height:100%;border-radius:50%;background:var(--vt-cream);transition:transform .3s var(--vt-spring)}
.vt-knob i::before{content:"";position:absolute;inset:0;border-radius:50%;background:var(--vt-ink);opacity:0;transition:opacity .3s var(--vt-ease)}
.vt-knob b{position:absolute;inset:6px;border-radius:50%;background:var(--vt-cream);opacity:0;transition:opacity .3s var(--vt-ease) .1s}
.vt-billing:active .vt-knob i{transform:scaleX(1.3)}
.vt-billing.is-on .vt-switch-on{opacity:1}
.vt-billing.is-on .vt-knob{transform:translateX(20px)}
.vt-billing.is-on .vt-knob i::before,.vt-billing.is-on .vt-knob b{opacity:1}
.vt-save{padding:4px 10px;border-radius:999px;font-size:11px;font-weight:500;color:var(--vt-amber);
  background:rgba(255,190,115,.1);border:1px solid rgba(255,190,115,.28);opacity:0;transform:translateX(-10px) scale(.85);
  transition:opacity .4s var(--vt-ease),transform .6s var(--vt-spring)}
.vt-billing.is-on .vt-save{opacity:1;transform:none}

@media (max-width:1280px){
  .vt-grid{grid-template-columns:repeat(2,minmax(0,340px));gap:18px}
  .vt-slot.is-popular{margin-block:0}
  .vt-slot.is-popular .vt-head{padding-top:72px}
}
@media (max-width:1080px){
  .vt-grid{grid-template-columns:repeat(2,minmax(0,320px));gap:14px}
  .vt-head{padding-inline:24px}.vt-rule{margin-inline:24px}
  .vt-feats{padding-inline:24px;gap:13px}.vt-feat{gap:12px;font-size:12px}
}
/* phones: a swipe row that snaps to each plan */
@media (max-width:820px){
  .vt-stage{justify-content:flex-start;padding-top:56px;min-height:auto}
  .vt-grid{grid-template-columns:none;grid-auto-flow:column;grid-auto-columns:min(82vw,330px);justify-content:start;gap:14px;
    overflow-x:auto;scroll-snap-type:x mandatory;overscroll-behavior-x:contain;
    padding:30px calc((100vw - min(82vw,330px)) / 2);margin-inline:-16px;width:100vw;scrollbar-width:none}
  .vt-grid::-webkit-scrollbar{display:none}
  .vt-slot{scroll-snap-align:center}
  .vt-card{min-height:520px}
  .vt-slot.is-popular{margin-block:0}
  .vt-slot.is-popular .vt-head{padding-top:72px}
  .vt-billing{font-size:16px}
}

.vt-still *,.vt-still *::before,.vt-still *::after{animation:none!important;transition-duration:.01ms!important}
@media (prefers-contrast:more){
  .vt-card{border-color:rgba(255,255,255,.5);background:rgba(10,10,10,.88)}
  .vt-feat,.vt-meta,.vt-billing{color:var(--vt-cream)}
}
@media (forced-colors:active){
  .vt-card{border:1px solid CanvasText}
  .vt-cta,.vt-switch{border:1px solid ButtonText}
}
`;
