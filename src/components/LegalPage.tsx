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

const LAST_UPDATED = 'December 22, 2026';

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
                <span>SCALEPODS LEGAL DOCUMENT</span>
              </div>
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-zinc-900 dark:text-white">
                {isPrivacy ? 'Privacy Policy' : 'Terms of Service'}
              </h1>
              <p className="text-xs sm:text-sm text-zinc-500 dark:text-zinc-400">
                Last Updated: {LAST_UPDATED}
              </p>
            </div>

            <div className="flex items-center gap-2 text-xs font-mono text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-3 py-1.5 rounded-lg">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>Limited Use Compliant • AES-256 Encrypted</span>
            </div>
          </div>

          {isPrivacy ? (
            <article className="space-y-7 text-sm text-zinc-700 dark:text-zinc-300 leading-relaxed">
              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  1. Overview &amp; Scope
                </h2>
                <p>
                  ScalePods (&ldquo;we&rdquo;, &ldquo;our&rdquo;, or &ldquo;us&rdquo;) provides an autonomous B2B accounts-receivables recovery platform accessible through our web application and connected APIs (the &ldquo;Platform&rdquo;). This Privacy Policy explains how we collect, process, store, share, and safeguard personal and business information when you create an account, upload invoices, connect communication channels, invite debtors to a settlement portal, or otherwise interact with the Platform.
                </p>
                <p>
                  We process data on behalf of your organization as a data processor for debtor and customer records you upload, and as a data controller for your account, billing, and platform usage information. You are responsible for ensuring you have a lawful basis and any required notices or consents to share debtor contact data with us for recovery outreach.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  2. Information We Collect
                </h2>
                <ul className="list-disc pl-5 space-y-1.5">
                  <li>
                    <strong>Personal &amp; Account Information:</strong> Your name, business email address, company name, company logo, preferred currency, sign-in identity (including Google Sign-In profile details when you choose it), salted cryptographic password hashes, and subscription tier metadata that you voluntarily provide when registering, subscribing, or contacting us.
                  </li>
                  <li>
                    <strong>Invoice &amp; Receivables Records:</strong> Uploaded PDF/image invoices and ledger data you import, including debtor company/party names, debtor email addresses and phone numbers, GSTINs, invoice numbers, issue/due dates, currencies, payment history tranches, remittance proofs, dispute notes, promise-to-pay dates, and portal responses.
                  </li>
                  <li>
                    <strong>Connected Channels &amp; BYOK AI Configurations:</strong> Your configured recovery cadences, Google Gmail OAuth tokens, WhatsApp Cloud API sender settings, DialNexa Voice AI telephony settings (encrypted API key, single purchased calling number, selected voice, and agent ID), and Bring-Your-Own-Key (BYOK) AI provider API keys for OpenAI, Anthropic, or Gemini, which are encrypted server-side before persistence.
                  </li>
                  <li>
                    <strong>Usage &amp; Device Information:</strong> IP address, browser type and version, device and operating-system information, referring pages, pages and features visited, timestamps, and diagnostic data. This information helps us analyze trends, administer the Platform, secure accounts, and improve the user experience.
                  </li>
                  <li>
                    <strong>Operational &amp; Security Logs:</strong> Lifecycle audit logs (uploads, approvals, pauses, promises, disputes, settlements), outreach delivery timestamps and channel telemetry, password-reset verification records (hashed single-use tokens and request timestamps), duplicate-detection records, and standard server diagnostics required for reliability and abuse prevention.
                  </li>
                </ul>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  3. How We Use Your Information
                </h2>
                <ul className="list-disc pl-5 space-y-1.5">
                  <li>Provide, maintain, and secure the Platform and its receivables recovery services.</li>
                  <li>Extract structured fields from your uploaded invoices using your connected AI provider and compute deterministic and AI-assisted debtor risk scores.</li>
                  <li>Execute automated Email, WhatsApp, and Voice AI recovery sequences strictly on the schedule, tone, and quota limits enabled on your workspace.</li>
                  <li>Reconcile partial or full payments, detect duplicate uploads for owner approval, pause outreach when disputes or verification holds are raised, and track real-time cash forecasts.</li>
                  <li>Authenticate your account, enforce plan usage quotas, deliver transactional notifications (including single-use password reset links), and prevent unauthorized access.</li>
                  <li>Communicate with you about your account, recovery workflows, product updates, and support requests, and send newsletters or promotional materials you request.</li>
                  <li>Analyze Platform usage to improve extraction accuracy, workflow reliability, and user experience.</li>
                </ul>
                <p>
                  We <strong>do not sell</strong> your customer lists, debtor contacts, financial figures, or invoices to third parties, and we <strong>do not use</strong> your receivables records or Google Workspace data to train public AI foundation models or for advertising, marketing, newsletters, or analytics.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  4. How We Share Information
                </h2>
                <p>
                  We do not sell, trade, rent, or otherwise transfer your personal information to third parties, except as described in this Privacy Policy. We share information only with trusted service providers who process it on our behalf to operate the Platform, under confidentiality and data-protection obligations. Specifically for Google user data and OAuth tokens, see Section 10 below (only our core hosting, database, and automation infrastructure processes them for your authorized Sign-In and Gmail sending; external AI, messaging, telephony, and payment providers never receive them):
                </p>
                <ul className="list-disc pl-5 space-y-1.5">
                  <li>
                    <strong>Cloud Database &amp; Hosting:</strong> Managed PostgreSQL for application hosting and tenant-scoped relational persistence, with row-level and account-level isolation.
                  </li>
                  <li>
                    <strong>AI Extraction &amp; Scoring Providers:</strong> When you upload invoices or request AI assistance, documents and prompts are sent exclusively through the BYOK provider API key you configure (OpenAI, Anthropic, or Gemini) under your provider account terms.
                  </li>
                  <li>
                    <strong>Outreach Channels:</strong> Google Gmail API (outbound email you authorize), WhatsApp Cloud API, and DialNexa Voice AI telephony, only when connected or initiated by your organization.
                  </li>
                  <li>
                    <strong>Payments:</strong> Razorpay for paid SaaS subscription checkout and for debtor settlement payment links or verified merchant checkout where enabled.
                  </li>
                  <li>
                    <strong>Automation &amp; Notifications:</strong> n8n workflow endpoints used to provision calling workflows, create payment orders, send transactional emails, and sync operational data.
                  </li>
                  <li>
                    <strong>Currency Data:</strong> Cloud exchange-rate tables, open.er-api.com, and frankfurter.dev to convert invoice currencies for reporting and forecasting.
                  </li>
                  <li>
                    <strong>Legal &amp; Compliance:</strong> Government authorities, courts, or professional advisers when required by applicable law, valid legal process, or to protect our rights, users, or the public.
                  </li>
                </ul>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  5. Cookies, Local Storage &amp; Similar Technologies
                </h2>
                <p>
                  We use cookies, browser local storage, and similar technologies to keep you signed in, remember theme and workspace preferences, cache dashboard state for performance, and understand aggregate usage. We do not use advertising cookies or sell data to ad networks. You can control cookies and local storage through your browser settings, but disabling them may affect your ability to sign in or use certain features.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  6. Your Choices &amp; Rights
                </h2>
                <ul className="list-disc pl-5 space-y-1.5">
                  <li>Manage communication preferences by unsubscribing from newsletters or adjusting account settings.</li>
                  <li>Review, update, or disconnect integrated channels (Google Workspace under <strong>Configure Channels &rarr; Email</strong>, plus WhatsApp, DialNexa, and BYOK AI) directly from <strong>Configure Channels</strong> in your dashboard.</li>
                  <li>Revoke Google access at any time through <strong>Configure Channels &rarr; Email</strong> in your ScalePods dashboard or your Google account security page.</li>
                  <li>Request access to, correction of, or deletion of your personal information by contacting us. We will respond within the timeframe required by applicable law.</li>
                  <li>Where you act as a controller for debtor data, you may instruct us to export or delete workspace records, subject to statutory accounting or legal retention requirements.</li>
                </ul>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  7. Security &amp; Retention
                </h2>
                <p>
                  We take reasonable measures to protect the security of your personal information. We apply TLS encryption in transit, 256-bit AES encryption at rest, AES-256-GCM encryption for stored BYOK AI and telephony credentials, PBKDF2 password hashing, single-use HMAC-SHA256 expiring tokens for password recovery, and strict row-level security that isolates each organization&rsquo;s records. However, no method of transmission over the internet or electronic storage is completely secure, so we cannot guarantee absolute security.
                </p>
                <p>
                  Workspace records are retained while your account remains active and are removed or anonymized within 30 days of a verified deletion request, subject to statutory accounting, tax, fraud-prevention, or legal retention requirements. When you disconnect Gmail in <strong>Configure Channels &rarr; Email</strong> or delete your account, stored Google OAuth tokens are deleted immediately, and any encrypted backup copies are purged within 30 days.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  8. Children&rsquo;s Privacy
                </h2>
                <p>
                  The Platform is a business tool and is not directed to individuals under the age of 18. We do not knowingly collect personal information from children. If you become aware that a child has provided us with personal information, please contact us, and we will take steps to remove such information.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  9. Changes to This Privacy Policy
                </h2>
                <p>
                  We may update this Privacy Policy periodically. We will notify you of material changes by posting the new Privacy Policy on this page and updating the &ldquo;Last Updated&rdquo; date. Your continued use of the Platform after such modifications constitutes your acknowledgment of the modified Privacy Policy.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  10. Google Workspace API User Data &amp; Limited Use Policy
                </h2>
                <p>
                  ScalePods&rsquo; use and transfer to any other app of information received from Google APIs will adhere to the{' '}
                  <a
                    href="https://developers.google.com/terms/api-services-user-data-policy"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-medium text-purple-600 dark:text-purple-400 hover:underline"
                  >
                    Google API Services User Data Policy
                  </a>
                  , including the Limited Use requirements. The use of raw or derived user data received from Google Workspace APIs will adhere to the Google API Services User Data Policy, including the Limited Use requirements, and will never be sold or used for advertising.
                </p>
                <ul className="list-disc pl-5 space-y-1.5">
                  <li>
                    <strong>Purpose &amp; Minimization:</strong> ScalePods requests the narrowest scopes necessary: (1) <code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-zinc-800 font-mono text-[11px]">openid</code>, <code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-zinc-800 font-mono text-[11px]">https://www.googleapis.com/auth/userinfo.email</code>, and <code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-zinc-800 font-mono text-[11px]">https://www.googleapis.com/auth/userinfo.profile</code> solely to authenticate you via Google Sign-In, verify your corporate email domain, and populate your account name and profile avatar, and (2) <code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-zinc-800 font-mono text-[11px]">https://www.googleapis.com/auth/gmail.send</code> solely to dispatch recovery emails, reminders, payment links, and settlement communications initiated by your team or sent automatically under the recovery schedules configured and enabled on your workspace. ScalePods does not request Google Calendar, Drive, Contacts, or mailbox-reading scopes.
                  </li>
                  <li>
                    <strong>No Mailbox Reading or Harvesting:</strong> ScalePods does <strong>NOT</strong> access, read, search, index, store, or delete existing emails in your inbox or mailbox folders. The application only transmits outbound emails initiated by your team or sent automatically under the recovery schedules your team has enabled.
                  </li>
                  <li>
                    <strong>Third-Party Sharing &amp; AI Exclusion:</strong> Google user data and OAuth tokens are processed only by our infrastructure subprocessors—Vercel (application &amp; API hosting), Supabase (encrypted token and profile storage), and n8n (triggering your authorized <code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-zinc-800 font-mono text-[11px]">gmail.send</code> dispatches)—strictly as needed to authenticate your account and dispatch your authorized recovery emails, or where required by law. Google user data and OAuth tokens are <strong>never</strong> shared with external or BYOK AI providers (OpenAI, Anthropic, Gemini), WhatsApp, DialNexa, or Razorpay, and are <strong>never</strong> used for advertising, marketing, newsletters, or analytics.
                  </li>
                  <li>
                    <strong>Prohibition on AI/ML Training:</strong> In strict compliance with Google Workspace API Limited Use requirements, raw, aggregated, or derived data obtained from Google Workspace APIs is <strong>never</strong> transferred, shared, sold, or used to train, retrain, or improve foundational, generalized, or third-party machine learning (ML) or artificial intelligence (AI) models.
                  </li>
                  <li>
                    <strong>Data Isolation, Retention &amp; Deletion:</strong> Google OAuth access and refresh tokens are encrypted at rest (AES-256) and in transit (TLS), isolated per organization through strict row-level security, and never shared across accounts. When you disconnect Gmail in <strong>Configure Channels &rarr; Email</strong> or delete your account, we delete your stored Google OAuth tokens immediately, and any backup copies are purged within 30 days. You can also revoke access at any time via your Google Account security settings or request deletion by emailing{' '}
                    <a href="mailto:automation@scalepods.co" className="text-purple-600 dark:text-purple-400 hover:underline font-medium">
                      automation@scalepods.co
                    </a>
                    .
                  </li>
                </ul>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  11. Contact
                </h2>
                <p>
                  To request data deletion or ask privacy-related questions, contact our privacy team at{' '}
                  <a
                    href="mailto:automation@scalepods.co"
                    className="text-purple-600 dark:text-purple-400 hover:underline font-medium inline-flex items-center gap-1"
                  >
                    <Mail className="w-3.5 h-3.5" />
                    <span>automation@scalepods.co</span>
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
                  By accessing, registering for, or using the ScalePods B2B Receivables Recovery Platform (&ldquo;ScalePods&rdquo;, &ldquo;we&rdquo;, &ldquo;our&rdquo;, or &ldquo;us&rdquo;) (the &ldquo;Service&rdquo;), you agree on behalf of yourself and the business entity you represent to be bound by these Terms of Service (&ldquo;Terms&rdquo;) and our Privacy Policy. If you do not have authority to bind your organization or do not agree with these Terms, you must not access or use the Service.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  2. Description of Services
                </h2>
                <p>
                  ScalePods provides software tools for B2B finance teams to organize overdue invoices, extract invoice metadata, calculate debtor risk tiers, orchestrate automated reminder workflows via Email, WhatsApp, and Voice AI, host debtor self-serve settlement portals, track partial/full collections, and manage dispute pauses, verification holds, and duplicate approvals. ScalePods is a SaaS workflow platform&mdash;not a debt collection agency, law firm, bank, or payment intermediary&mdash;and charges zero percentage commission on your recovered receivables. We reserve the right to modify, enhance, or discontinue any feature with reasonable notice.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  3. User Accounts and Security
                </h2>
                <p>
                  To access finance, recovery, and collection workspaces, you must register for an account using accurate, current, and complete information. You are responsible for safeguarding your credentials, OAuth connections, and BYOK AI keys, and for all activities that occur under your account. Notify us promptly if you suspect unauthorized access; we may suspend compromised sessions or workspaces to protect the Service and its users.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  4. Acceptable Use
                </h2>
                <ul className="list-disc pl-5 space-y-1.5">
                  <li>
                    <strong>Lawful Outreach:</strong> You represent that every invoice uploaded reflects a legitimate commercial obligation and that you have the legal basis and requisite notices/consents under applicable data-protection, telecom, and commercial laws (including India&rsquo;s DPDP framework and DND/messaging rules) to contact the listed debtor contacts.
                  </li>
                  <li>
                    <strong>Prohibited Conduct:</strong> You agree not to use the Platform for any unlawful purpose, to transmit malicious code, to harass, threaten, or impersonate government or judicial authorities, to send deceptive payment links, to reverse engineer any part of the Service, to circumvent plan rate limits, to upload malicious payloads, or to process consumer/personal debts outside permitted B2B commercial use.
                  </li>
                  <li>
                    <strong>Human Verification:</strong> AI invoice extraction, risk scoring, currency conversion estimates, and settlement workflow suggestions are decision-support aids. You remain solely responsible for verifying amounts, due dates, duplicate approvals, and payment confirmations before closing receivables.
                  </li>
                </ul>
                <p>
                  We reserve the right to suspend workspaces exhibiting abusive outreach, unauthorized data processing, or security violations.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  5. Subscriptions and Payments
                </h2>
                <p>
                  Certain features require paid subscriptions (for example, Basic, Growth, or Enterprise). Feature availability and monthly volume limits depend on your active tier, including monthly invoice intake allowances and Voice AI call quotas (for example, Growth plan call counts and the 25% pre-due cap). Billing occurs on a recurring basis through our authorized payment partners, including Razorpay. Subscriptions renew automatically unless canceled prior to the renewal date. Paid upgrades grant access for the selected billing cycle. Except where required by law, fees for active billing periods are non-refundable once provisioned.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  6. Customer and Debtor Data
                </h2>
                <p>
                  You retain all ownership rights to invoices, customer and debtor records, proof files, custom sequences, and other proprietary data uploaded to ScalePods. By using the Service, you grant ScalePods a limited license to process this data solely to provide automated screening, scoring, outreach, settlement, and workflow services in accordance with our Privacy Policy. You are responsible for the accuracy, lawfulness, and permitted use of the data you upload, and for responding to debtor rights requests relating to your workspace.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  7. Intellectual Property
                </h2>
                <p>
                  All software, algorithms, designs, workflows, user interfaces, trademarks, and documentation related to ScalePods remain the exclusive intellectual property of ScalePods. You may not copy, modify, distribute, sublicense, or create derivative works without prior written consent. You retain 100% ownership and all rights to your invoices, customer records, proof files, custom sequences, and recovered funds.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  8. Third-Party Services, AI Output &amp; No Professional Advice
                </h2>
                <p>
                  The Service integrates third-party providers, including Google Sign-In and Google Gmail API, WhatsApp Cloud API, DialNexa Voice AI, Razorpay, n8n, and the BYOK AI provider you select. Their availability, terms, and data practices are outside our control, and we are not responsible for interruptions or actions of those providers. When you choose Sign in with Google or connect a Google Workspace mailbox, you authorize ScalePods to verify your Google identity (<code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-zinc-800 font-mono text-[11px]">openid</code>, <code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-zinc-800 font-mono text-[11px]">userinfo.email</code>, <code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-zinc-800 font-mono text-[11px]">userinfo.profile</code>) and transmit only the outbound recovery emails configured on your workspace (<code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-zinc-800 font-mono text-[11px]">gmail.send</code>) in accordance with our Privacy Policy. ScalePods&rsquo; use of information received from Google APIs adheres to the Google API Services User Data Policy, including the Limited Use requirements. AI-generated extraction, risk scores, message drafts, and workflow suggestions may contain errors and do not constitute legal, financial, tax, or collection advice. You must review outputs before relying on them.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  9. Limitation of Liability
                </h2>
                <p>
                  The Service and AI-generated assessments are provided on an &ldquo;as is&rdquo; and &ldquo;as available&rdquo; basis as decision-support tools. ScalePods does not guarantee debtor payment outcomes or uninterrupted third-party AI, messaging, telephony, payment, or hosting availability. To the maximum extent permitted by law, ScalePods shall not be liable for indirect, incidental, special, consequential, lost-profit, or punitive damages, and aggregate liability under these Terms is capped at the subscription fees paid by you in the twelve (12) months preceding the claim.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  10. Termination
                </h2>
                <p>
                  We reserve the right to suspend or terminate your account if you violate these Terms, fail to pay applicable fees, or create a security or legal risk. You may stop using the Service and cancel your subscription at any time. Upon termination, your right to use the Service will immediately cease, and we will handle retained data in accordance with our Privacy Policy and applicable legal obligations.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base sm:text-lg font-semibold text-zinc-900 dark:text-white">
                  11. Governing Law &amp; Contact
                </h2>
                <p>
                  These Terms are governed by the laws of India, with exclusive jurisdiction in the courts of Bengaluru, Karnataka, unless otherwise specified in a signed Enterprise Master Services Agreement. Questions regarding these Terms may be sent to{' '}
                  <a
                    href="mailto:automation@scalepods.co"
                    className="text-purple-600 dark:text-purple-400 hover:underline font-medium inline-flex items-center gap-1"
                  >
                    <Mail className="w-3.5 h-3.5" />
                    <span>automation@scalepods.co</span>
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
