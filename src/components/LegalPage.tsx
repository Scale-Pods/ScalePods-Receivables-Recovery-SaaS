import React from 'react';
import {
  ArrowLeft,
  ShieldCheck,
  FileText,
  Lock,
  Scale,
  Sun,
  Moon,
  Mail,
} from 'lucide-react';

export type LegalDocType = 'privacy' | 'terms';

interface LegalPageProps {
  docType: LegalDocType;
  isDark: boolean;
  onToggleTheme: () => void;
  onSwitchDoc: (doc: LegalDocType) => void;
  onBackHome: () => void;
  onGoToDashboard?: () => void;
  hasSession?: boolean;
}

const LAST_UPDATED = 'December 9, 2026';

export const LegalPage: React.FC<LegalPageProps> = ({
  docType,
  isDark,
  onToggleTheme,
  onSwitchDoc,
  onBackHome,
  onGoToDashboard,
  hasSession = false,
}) => {
  const isPrivacy = docType === 'privacy';

  return (
    <div className="min-h-screen bg-[#F8F9FD] dark:bg-[#07080D] text-zinc-900 dark:text-zinc-100 flex flex-col font-sans transition-colors duration-200 antialiased">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-zinc-800/80 bg-white/85 dark:bg-[#07080D]/85 backdrop-blur-md">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onBackHome}
              className="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Home</span>
            </button>

            <button
              type="button"
              onClick={onBackHome}
              className="hidden sm:flex items-center cursor-pointer"
              aria-label="ScalePods Home"
            >
              <img
                src="/scalepods-logo-dark.png"
                alt="ScalePods"
                className="h-6 w-auto object-contain dark:hidden"
              />
              <img
                src="/scalepods-logo-white.png"
                alt="ScalePods"
                className="h-6 w-auto object-contain hidden dark:block"
              />
            </button>
          </div>

          <div className="flex items-center gap-2">
            {/* Switch Tabs */}
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-100/80 dark:bg-zinc-900/70 p-0.5">
              <button
                type="button"
                onClick={() => onSwitchDoc('privacy')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  isPrivacy
                    ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white shadow-xs'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                Privacy Policy
              </button>
              <button
                type="button"
                onClick={() => onSwitchDoc('terms')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  !isPrivacy
                    ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white shadow-xs'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                Terms of Service
              </button>
            </div>

            {hasSession && onGoToDashboard && (
              <button
                type="button"
                onClick={onGoToDashboard}
                className="hidden md:inline-flex items-center px-3 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-700 text-white text-xs font-medium transition-colors cursor-pointer"
              >
                Dashboard
              </button>
            )}

            <button
              type="button"
              onClick={onToggleTheme}
              aria-label="Toggle theme"
              className="p-2 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-14">
        <div className="rounded-2xl border border-slate-200 dark:border-zinc-800/80 bg-white dark:bg-[#0D0E14] shadow-sm p-6 sm:p-10">
          {/* Header Badge */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-6 mb-8 border-b border-slate-200 dark:border-zinc-800/80">
            <div className="space-y-2">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full border border-purple-500/20 bg-purple-500/10 text-[11px] font-mono text-purple-600 dark:text-purple-300">
                {isPrivacy ? <Lock className="w-3.5 h-3.5" /> : <Scale className="w-3.5 h-3.5" />}
                <span>SCALEPODS LEGAL & COMPLIANCE</span>
              </div>
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-zinc-900 dark:text-white">
                {isPrivacy ? 'Privacy Policy' : 'Terms of Service'}
              </h1>
              <p className="text-xs sm:text-sm text-zinc-500 dark:text-zinc-400">
                Last Updated: {LAST_UPDATED} • ScalePods Technologies
              </p>
            </div>

            <div className="flex items-center gap-2 text-xs font-mono text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-3 py-1.5 rounded-lg">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>SOC2 Type II • ISO 27001</span>
            </div>
          </div>

          {isPrivacy ? (
            <article className="space-y-7 text-sm text-zinc-700 dark:text-zinc-300 leading-relaxed">
              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  1. Overview & Scope
                </h2>
                <p>
                  ScalePods Technologies (&ldquo;ScalePods&rdquo;, &ldquo;we&rdquo;, &ldquo;our&rdquo;, or &ldquo;us&rdquo;) provides an autonomous B2B accounts-receivables recovery platform accessible via our web application and connected APIs (the &ldquo;Platform&rdquo;). This Privacy Policy explains how we collect, process, store, and safeguard personal and business information when you create an account, upload invoices, connect communication channels, or interact with debtor settlement portals.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  2. Information We Collect
                </h2>
                <ul className="list-disc pl-5 space-y-1.5">
                  <li>
                    <strong>Account & Organization Information:</strong> Name, business email address, company name, company logo, preferred currency, authentication credentials (salted cryptographic password hashes or OAuth identity tokens), and subscription tier metadata.
                  </li>
                  <li>
                    <strong>Invoice & Receivables Records:</strong> Uploaded PDF/image invoices and ledger data you import, including debtor company/party names, debtor email addresses and phone numbers, GSTINs, invoice numbers, issue/due dates, currencies, payment history tranches, remittance proofs, dispute notes, and promise-to-pay dates.
                  </li>
                  <li>
                    <strong>Channel & BYOK AI Configurations:</strong> Your configured recovery cadences, Gmail/OAuth tokens, WhatsApp/voice sender settings, and Bring-Your-Own-Key (BYOK) AI provider API keys (encrypted server-side before persistence).
                  </li>
                  <li>
                    <strong>Operational & Security Logs:</strong> Lifecycle audit logs (uploads, pauses, promises, disputes, settlements), outreach delivery timestamps, password-reset verification records (hashed tokens and request timestamps), and standard browser diagnostics required for reliability and abuse prevention.
                  </li>
                </ul>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  3. How We Use Information
                </h2>
                <ul className="list-disc pl-5 space-y-1.5">
                  <li>Extract structured fields from your uploaded invoices using your connected AI provider and compute deterministic &amp; AI-assisted debtor risk scores.</li>
                  <li>Execute automated Email, WhatsApp, and Voice AI recovery sequences strictly on the schedule, tone, and quota limits enabled on your workspace.</li>
                  <li>Reconcile partial or full payments, detect duplicate uploads for owner approval, pause outreach when disputes or verification holds are raised, and track real-time cash forecasts.</li>
                  <li>Authenticate your account, enforce plan usage quotas, deliver transactional notifications (including single-use password reset links), and prevent unauthorized access.</li>
                </ul>
                <p>
                  We <strong>do not sell</strong> your customer lists, debtor contacts, financial figures, or invoices to third parties, and we <strong>do not use</strong> your receivables records to train public AI foundation models.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  4. Bring-Your-Own-Key (BYOK) AI &amp; Third-Party Processors
                </h2>
                <p>
                  ScalePods processes data only with infrastructure and user-enabled integrations needed to operate your workspace:
                </p>
                <ul className="list-disc pl-5 space-y-1.5">
                  <li>
                    <strong>Cloud Database &amp; Hosting:</strong> Application hosting and tenant-scoped relational persistence with row/account isolation.
                  </li>
                  <li>
                    <strong>AI Extraction Providers:</strong> When you upload invoices, documents are sent exclusively through the AI provider API key you configure (OpenAI, Anthropic, or Gemini) under your provider account terms.
                  </li>
                  <li>
                    <strong>Outreach &amp; Payment Channels:</strong> Google Gmail OAuth, WhatsApp Cloud API, Voice AI telephony providers, and Razorpay checkout (for paid SaaS subscription billing) only when connected or initiated by your organization.
                  </li>
                </ul>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  5. Google API Services User Data Notice
                </h2>
                <p>
                  If you connect Google Sign-In or a Gmail mailbox, ScalePods accesses your Google user data solely to authenticate your account, dispatch invoice reminders you authorize, and match customer replies to open receivables in your workspace. ScalePods&rsquo; use and transfer of information received from Google APIs adheres to the{' '}
                  <span className="font-medium text-zinc-900 dark:text-white">
                    Google API Services User Data Policy
                  </span>
                  , including the Limited Use requirements.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  6. Data Security &amp; Retention
                </h2>
                <p>
                  We apply TLS encryption in transit, 256-bit AES encryption at rest, AES-256-GCM encryption for stored BYOK AI credentials, PBKDF2 password hashing, and single-use HMAC-SHA256 expiring tokens for password recovery. Workspace records are retained while your account remains active and are removed or anonymized upon verified deletion request, subject to statutory accounting or legal retention requirements.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  7. Your Rights &amp; Contact
                </h2>
                <p>
                  You may review, update, export, or disconnect integrated channels directly from Account Settings in your dashboard. To request data deletion or ask privacy-related questions, contact our privacy team at{' '}
                  <a
                    href="mailto:support@scalepods.co"
                    className="text-purple-600 dark:text-purple-400 hover:underline font-medium inline-flex items-center gap-1"
                  >
                    <Mail className="w-3.5 h-3.5" />
                    <span>support@scalepods.co</span>
                  </a>
                  .
                </p>
              </section>
            </article>
          ) : (
            <article className="space-y-7 text-sm text-zinc-700 dark:text-zinc-300 leading-relaxed">
              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  1. Acceptance of Terms
                </h2>
                <p>
                  By creating an account, signing in, or using the ScalePods B2B Receivables Recovery Platform (the &ldquo;Service&rdquo;), you agree on behalf of yourself and the business entity you represent to be bound by these Terms of Service (&ldquo;Terms&rdquo;). If you do not have authority to bind your organization or do not agree with these Terms, you must not access or use the Service.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  2. Description of the Service
                </h2>
                <p>
                  ScalePods provides software tools for B2B finance teams to organize overdue invoices, extract invoice metadata, calculate debtor risk tiers, orchestrate automated reminder workflows via Email, WhatsApp, and Voice AI, host debtor self-serve settlement portals, track partial/full collections, and manage dispute pauses, verification holds, and duplicate approvals. ScalePods is a SaaS workflow platform—not a debt collection agency, law firm, bank, or payment intermediary—and charges zero percentage commission on your recovered receivables.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  3. Customer Responsibilities &amp; Lawful Outreach
                </h2>
                <ul className="list-disc pl-5 space-y-1.5">
                  <li>
                    <strong>Lawful Authority:</strong> You represent that every invoice uploaded reflects a legitimate commercial obligation and that you have legal basis and requisite notices/consents under applicable data-protection, telecom, and commercial laws (including India&rsquo;s DPDP framework and DND/messaging rules) to contact the listed debtor contacts.
                  </li>
                  <li>
                    <strong>Human Verification:</strong> AI invoice extraction, risk scoring, currency conversion estimates, and settlement workflow suggestions are decision-support aids. You remain solely responsible for verifying amounts, due dates, duplicate approvals, and payment confirmations before closing receivables.
                  </li>
                  <li>
                    <strong>Account Security:</strong> You are responsible for maintaining the confidentiality of workspace login credentials, OAuth connections, and BYOK AI keys, and for all actions taken under your account.
                  </li>
                </ul>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  4. Subscription Plans, Quotas &amp; Billing
                </h2>
                <p>
                  Feature availability and monthly volume limits depend on your active tier (Free, Basic, Growth, or Enterprise), including monthly invoice intake allowances and Voice AI call quotas (for example, Growth plan call counts and the 25% pre-due cap). Paid upgrades processed through Razorpay grant access for the selected billing cycle. Except where required by law, subscription fees for active billing periods are non-refundable once provisioned.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  5. Acceptable Use Restrictions
                </h2>
                <p>
                  You must not use ScalePods to harass, threaten, impersonate government or judicial authorities, transmit deceptive payment links, circumvent plan rate limits, upload malicious payloads, or pursue consumer/personal debts outside permitted B2B commercial use. We reserve the right to suspend workspaces exhibiting abusive outreach or security violations.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  6. Intellectual Property &amp; Data Ownership
                </h2>
                <p>
                  You retain 100% ownership and all rights to your invoices, customer records, proof files, custom sequences, and recovered funds. ScalePods retains all intellectual property rights in the Platform software, workflows, UI, trademarks, and underlying architecture.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  7. Disclaimers &amp; Limitation of Liability
                </h2>
                <p>
                  The Service is provided on an &ldquo;as is&rdquo; and &ldquo;as available&rdquo; basis. ScalePods does not guarantee debtor payment outcomes or uninterrupted third-party AI/messaging/telephony availability. To the maximum extent permitted by law, ScalePods Technologies shall not be liable for indirect, incidental, lost-profit, or consequential damages, and aggregate liability under these Terms is capped at the subscription fees paid by you in the twelve (12) months preceding the claim.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  8. Governing Law &amp; Contact
                </h2>
                <p>
                  These Terms are governed by the laws of India, with exclusive jurisdiction in the courts of Bengaluru, Karnataka, unless otherwise specified in a signed Enterprise Master Services Agreement. Questions regarding these Terms may be sent to{' '}
                  <a
                    href="mailto:support@scalepods.co"
                    className="text-purple-600 dark:text-purple-400 hover:underline font-medium inline-flex items-center gap-1"
                  >
                    <Mail className="w-3.5 h-3.5" />
                    <span>support@scalepods.co</span>
                  </a>
                  .
                </p>
              </section>
            </article>
          )}

          {/* Bottom Navigation Card */}
          <div className="mt-10 pt-6 border-t border-slate-200 dark:border-zinc-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
              <FileText className="w-4 h-4 text-purple-500 shrink-0" />
              <span>
                Need the other document? Read our{' '}
                <button
                  type="button"
                  onClick={() => onSwitchDoc(isPrivacy ? 'terms' : 'privacy')}
                  className="text-purple-600 dark:text-purple-400 hover:underline font-medium cursor-pointer"
                >
                  {isPrivacy ? 'Terms of Service' : 'Privacy Policy'}
                </button>
                .
              </span>
            </div>

            <button
              type="button"
              onClick={onBackHome}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 text-xs font-medium text-zinc-800 dark:text-zinc-200 transition-colors cursor-pointer"
            >
              Return to ScalePods Home
            </button>
          </div>
        </div>
      </main>
    </div>
  );
};
