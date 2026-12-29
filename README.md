# ScalePods — Autonomous B2B Receivables Recovery Platform

> **[ScalePods](https://www.scalepods.co/)**  
> An autonomous B2B debt recovery and dunning intelligence system designed to help CFOs, credit controllers, and finance teams recover locked cash flow without awkward collection calls or damaging client relationships.

---

## 🌟 Key Features

1. **21-Day Autonomous Recovery Engine**:
   - Progressive follow-up outreach from Day 1 to Day 21 across Email, WhatsApp Cloud API, and Autonomous Voice AI.
   - Built-in guardrails: Strict 9:00 AM – 7:00 PM local calling window, 1 touch per channel per day limit, and *"Never Chase Paid"* instant webhook suppression.
   - 3-day hold for *"I have paid"* debtor proof submissions.

2. **Active Receivables vs. Settled & Paid Archive**:
   - Clean ledger toggle isolating pending debt from historical, fully reconciled settlements.
   - Real-time balance calculations with dynamic status filtering (`All`, `Pending`, `Disputed`, `Settled`).

3. **Smart Company Avatars**:
   - Deterministic 2-letter monogram generation (e.g., *Sterling Logistics India Pvt Ltd* $\rightarrow$ `SL`, *CyberDynamics* $\rightarrow$ `CD`) with automated fallback for company logos.

4. **Day 22 Legal Escalation & Enforcement**:
   - Automated MSMED Act 2006 Section 16 statutory compound interest calculations (3x RBI Bank Rate = 19.5% p.a.).
   - Commercial credit suspension and warehouse delivery dispatch holds with stakeholder notifications.
   - Pre-litigation formal demand notices (Section 138 NI Act / Section 8 IBC).
   - Structured 3-part RTGS settlement plans with formal docket preview.

5. **Cash Forecast & Liquidity Engine**:
   - 4-week predictive inflow projections with ML confidence scoring.
   - Monthly recovery velocity and trajectory tracking with record collection benchmarks.
   - Multi-subsidiary entity consolidation and recovery specialist performance ratings.
   - 5-stage recovery funnel and channel yield comparisons.

6. **Dual-Mode Database Persistence**:
   - Connects to Supabase PostgreSQL with automated fallback to scoped `localStorage` when cloud keys are not configured.
   - Zero configuration required for instant offline or demo operation.

---

## 🛠️ Tech Stack

- **Framework**: [React 18](https://react.dev/) + [TypeScript](https://www.typescriptlang.org/)
- **Bundler & Dev Server**: [Vite 8](https://vitejs.dev/)
- **Styling**: [Tailwind CSS 3](https://tailwindcss.com/) (Responsive Dark & Light theme)
- **Icons**: [Lucide React](https://lucide.dev/)
- **Database**: [Supabase](https://supabase.com/) (PostgreSQL 15+ with RLS) + LocalStorage Fallback
- **Effects**: Canvas Confetti
- **Server Workflow**: Vercel-style `/api` handlers + Node middleware for local Vite dev
- **Document AI**: Anthropic Messages API (PDF/image/CSV/TXT invoice extraction)
- **UI primitives**: shadcn-compatible structure at root-level `components/ui`

---

## 🧩 shadcn-style UI Components

TypeScript and Tailwind were already configured, so no new runtime dependencies were required. The shadcn structure was added explicitly:

- `components.json` points generated components to `@/components/ui`, utilities to `@/lib/utils`, and styles to `src/index.css`.
- `@/*` resolves to `src/*`, while `@/components/*` resolves to the requested root-level `components/*` directory.
- `tailwind.config.js` scans `./components/**/*` so classes inside copied/generated UI files are not purged.

The Vite + `src` convention would normally place components under `src/components/ui`. This project intentionally uses `/components/ui` so the requested path and the `@/components/ui/...` import convention stay consistent. Creating this folder matters because shadcn CLI writes generated primitives there and every generated component imports from that alias; without the folder and aliases, imports break and Tailwind classes in those files are omitted from the production CSS.

If setting this up from scratch:

```bash
# TypeScript (already installed here)
npm install -D typescript @types/react @types/react-dom

# Tailwind CSS (already installed here)
npm install -D tailwindcss postcss autoprefixer

# shadcn CLI (already configured here via components.json)
npx shadcn@latest init
npx shadcn@latest add button
```

The `PeakChart` component lives at `components/ui/peak-chart.tsx`; its source demo is at `components/ui/demo.tsx`. It uses only React, canvas and inline SVG, so no image assets, icon packages or providers are needed. `lucide-react` remains available for other UI.

---

## 🧾 Invoice Extraction & Approval Flow

The n8n invoice path is now implemented in-code:

1. `POST /api/invoice-extract` receives the uploaded binary (base64) plus customer/contact context and extracts invoice fields with the account's connected AI model (OpenAI, Anthropic, or Google Gemini). If the account has no model/key it returns `428 AI_NOT_CONFIGURED` and the UI opens Configure Channels instead of extracting. This endpoint **never writes to Supabase**.
2. The dashboard shows an editable preview with the extracted data, a short-lived signed draft token, and a read-only channel-by-channel schedule preview. Saved sequences can include pre-due touches (negative `day` values): each selected week repeats the plan's mix — Free 3 emails, Basic 2 emails + 1 WhatsApp, Growth/Enterprise email + WhatsApp + call. The rest of the schedule starts on the day after the due date and recalculates immediately when the due date is corrected. It uses the saved `Credentials.Sequence` when available, otherwise the locally saved/default cadence.
3. `POST /api/invoice-approve` verifies the token, applies preview edits, re-derives the start date from the edited due date, fetches the customer's saved `Credentials.Sequence`, generates `start_date + (day - 1)` dates and channel counters (`email_N_date`, `wa_N_date`, `call_N_date`), checks duplicates by `gstin + bill_no` scoped to the logged-in account (`customer_uid`, falling back to `customer_email`), and only then inserts into `recovery_outreach`.
4. `POST /api/sequence-save` stores the cadence chosen in Sequence Studio — including any pre-due reachouts selected under “Pre-due date reachouts” — into `Credentials.Sequence`. Studio shows the finalized sequence as a flowchart in the right-hand column.

### Per-account AI model & key

Open **Configure Channels → AI Assistant** to select a provider, model and API key for
that login. `POST /api/ai-credentials` encrypts the key with AES-256-GCM and stores it
in `Credentials.ai_key` alongside `Credentials.ai_model`; the browser never receives
the key back (only a `••••1234` hint). Invoice extraction, risk scoring, and the
assistant relay use these credentials, so a client's own provider account is used for
their documents and agent replies.

**Invoice uploads stay locked until the account connects a model and key.** If an
upload is attempted without AI credentials, the intake screen shows a “Connect AI to
unlock invoice uploads” panel and opens Configure Channels. The API enforces the same
rule with `428 AI_NOT_CONFIGURED`; there is no shared server-wide AI fallback key.

### Per-account DialNexa call key, number, and voice

Open **Configure Channels → Voice Calls** and paste the DialNexa API key. The
setup runs in two steps:

1. **Calling number** – the dashboard loads the workspace numbers through
   `POST /api/dialnexa-phone-numbers` (`action: "owned"`) and keeps a single
   outbound line per account. Buy a number from the live inventory if the
   workspace has none; buying a new number replaces the current one. Every
   number is stored with its country dial code at the beginning (for example
   `+919876543210`) and is the outbound line for every call.
2. **Calling voice** – press **Load voices** to fetch the catalogue through
   `POST /api/dialnexa-voices` (the key is used for that request only and is
   never persisted by the voice endpoint). Audition voices with the play button,
   then press **Finalize & connect**.

Only the finalize step calls `POST /api/call-credentials`. It encrypts the key
with the same AES-256-GCM helper and stores it in `Credentials.call_key`, stores
the chosen voice in `Credentials.call_voice`, and stores the chosen number as the
single value of `Credentials."Call_PhNo"` so it survives reloads. It then posts
the user details, plaintext key, calling number, and voice to
`N8N_CALL_WEBHOOK_URL` exactly once so the calling workflow can provision that
account. The payload includes `phoneNumber`, `callingNumber`, and `phoneNumbers`
(the single saved number) alongside `apiKey`, `voiceId`, `voiceName`, and
`voice`. The browser never receives the key back, only a `••••1234` hint.
Fetching or auditioning voices never writes credentials and never calls the
webhook.

The save succeeds even if the webhook is temporarily unreachable; the response
reports `webhookSent: false` and the UI shows a warning. Accounts that already
have a saved key can finalize a voice without re-entering the key (`GET
/api/dialnexa-voices` loads the catalogue with the stored key).

Standard `/v1/voices` rows omit sample URLs for API keys, so pressing **Play**
calls `POST /api/dialnexa-voices` with `{ action: "preview", voiceId }`. The
server resolves the voice's real DialNexa sample MP3 from existing agents'
embedded voice objects (or a temporary unpublished draft agent that is deleted
immediately), downloads those MP3 bytes (some providers serve them as
`text/plain` + `nosniff`), and streams them back as `audio/mpeg`. The browser
plays them from an `audio/mpeg` blob URL cached in memory — never browser
`speechSynthesis`, never S2S voices — and auditioning never saves credentials.

### DialNexa KYC and existing numbers

Voice Calls needs the DialNexa workspace to be KYC-verified. When no key is
connected, **Configure Channels → Voice Calls** shows a KYC panel linking to
`https://app.dialnexa.com/dashboard/workspace/telephony?tab=kyc`. Once a key is
present, the dashboard calls `POST /api/dialnexa-phone-numbers` with
`action: "owned"`, which checks
`GET /v1/organization-phone-numbers?page=1&limit=50` before offering a purchase.
Numbers already on the workspace are saved to `Credentials."Call_PhNo"` (one
number per account, with its country dial code) and the card becomes
**Your DialNexa number**; if none exist, the card becomes **Get a new number**
and opens the live inventory search. DialNexa KYC/verification errors are
surfaced in the panel instead of being reported as a bad key.

Required server env vars (see `.env.example`):

```env
AI_CREDENTIALS_SECRET=a-long-random-value-that-stays-stable
# Optional: old value(s) after a deliberate rotation, comma separated.
# AI_CREDENTIALS_SECRET_PREVIOUS=previous-secret
SUPABASE_URL=...
SUPABASE_SERVICE_ROLE_KEY=...
DRAFT_SIGNING_SECRET=a-long-random-value
N8N_CALL_WEBHOOK_URL=https://n8n.srv1711190.hstgr.cloud/webhook/3a576a52-34b9-424a-b768-42dac0b14b2a
```

`AI_CREDENTIALS_SECRET` is only used for `ai_key` encryption. It is deliberately
independent from `PASSWORD_RESET_SECRET` / `DRAFT_SIGNING_SECRET`, so rotating
those unrelated secrets can no longer make saved AI keys unreadable. Saved keys
are re-encrypted with the current secret automatically the next time they are
read, and keys written with an older secret are recovered by listing that secret
in `AI_CREDENTIALS_SECRET_PREVIOUS`.

Apply the call-voice migration from `supabase_schema.sql` before finalizing a
voice (the API returns a clear error until the column exists):

```sql
alter table public."Credentials" add column if not exists call_voice jsonb;
```

Run the workflow unit checks with:

```bash
npm test
```

---

## 🚀 Getting Started

### 1. Prerequisites
- [Node.js](https://nodejs.org/) (v18 or higher recommended)
- `npm` or `pnpm`

### 2. Installation
```bash
# Clone the repository
git clone <your-repo-url>
cd recovr-landing-page

# Install dependencies
npm install
```

### 3. Environment Configuration (Optional)
The application works immediately out-of-the-box using the local database fallback. To connect live Supabase Cloud synchronization:

```bash
# Copy sample environment configuration
cp .env.example .env
```

Open `.env` and fill in your Supabase credentials:
```env
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key-here
```

To set up the cloud database tables, run the provided SQL schema in your Supabase SQL Editor:
- [`supabase_schema.sql`](./supabase_schema.sql)

#### Password reset email
The login modal includes **Forgot password?**, which uses native Supabase Auth password recovery:

1. `/api/auth-login` (`check_reset_email`) confirms the address has both a `Credentials` row and a
   confirmed `auth.users` account. `resetPasswordForEmail()` itself resolves successfully even for
   unknown emails, so this check is what prevents a false "email sent" message.
2. `supabase.auth.resetPasswordForEmail()` sends the reset email. The redirect target is
   `<current origin>/reset-password`.
3. `/reset-password` exchanges the PKCE code (or recovery token), then
   `supabase.auth.updateUser({ password })` sets the new password.
4. `/api/auth-login` (`finalize_password_reset`) stamps `Credentials.password_changed_at`, which
   forces all other tabs/devices to re-authenticate with the new password.

Setup required in Supabase:

- **Authentication → URL Configuration → Redirect URLs**: allowlist every origin that can trigger a
  reset (e.g. `http://localhost:5173/reset-password` and
  `https://receivables.scalepods.tech/reset-password`). A missing allowlisted URL is the most common
  reason no mail arrives.
- **Authentication → Email**: make sure the user's email is confirmed — Supabase only sends reset
  mail to confirmed users.
- Run [`supabase_auth_fix.sql`](./supabase_auth_fix.sql) in the SQL Editor so the `Credentials`
  INSERT/UPDATE RLS policies exist. Without them profile resolution fails with
  `new row violates row-level security policy for table "Credentials"` (HTTP 403).
- If mail still does not arrive, check **Supabase Dashboard → Logs** while requesting a link — it
  shows rate limits, SMTP errors, or bounces. Also check the recipient's spam folder.

#### Google sign-in / sign-up
Enable Google in **Supabase → Authentication → Providers → Google** and add the callback URL to both
Supabase redirect URLs and the Google OAuth client's authorized redirect URIs:

```
http://localhost:5174/auth/google/callback
https://your-production-domain.com/auth/google/callback
```

The browser starts OAuth with `supabase.auth.signInWithOAuth`, then `/auth/google/callback` resolves
the verified Google identity against the custom `Credentials` table. Existing accounts sign in
directly; new corporate Google accounts are created there with an unusable random password. This is
a separate route from `/auth/callback/google`, which remains the Gmail mailbox-connection callback.

### 4. Run Development Server
```bash
npm run dev
```
Open [http://localhost:5174](http://localhost:5174) in your browser.

### 5. Build for Production
```bash
npm run build
```
Generates production build artifacts in the `dist/` directory.

---

## 📁 Project Structure

```
recovr-landing-page/
├── .env.example               # Template environment variables
├── .gitignore                  # Git ignore rules for node_modules, .env, dist
├── components.json             # shadcn component/alias configuration
├── components/                 # shadcn-compatible UI primitives (root-level /components/ui)
│   └── ui/
│       ├── peak-chart.tsx      # Canvas + inline SVG revenue chart
│       └── demo.tsx            # Source demo for PeakChart props
├── index.html                  # Single-page application entry HTML
├── package.json                # Project dependencies and build scripts
├── postcss.config.js           # PostCSS configuration for Tailwind
├── supabase_schema.sql         # Production SQL schema for Supabase
├── tailwind.config.js          # Tailwind CSS theme and styling configuration
├── tsconfig.json               # TypeScript compiler configuration
├── vite.config.ts              # Vite bundler configuration
├── src/
│   ├── App.tsx                 # Main application router (Landing Page <-> Dashboard)
│   ├── main.tsx                # Application bootstrap
│   ├── index.css               # Global typography and base styles
│   ├── components/             # Marketing landing page components
│   │   ├── Navbar.tsx          # Top navigation with ScalePods brand
│   │   ├── HeroSection.tsx     # Hero section with kinetic settlement graphic
│   │   ├── PricingSection.tsx  # Dynamic plan tier selection
│   │   ├── Footer.tsx          # Landing footer with certified compliance badges
│   │   └── ...
│   ├── dashboard/              # Full Receivables Recovery SaaS Dashboard
│   │   ├── App.tsx             # Primary dashboard state, tabs, and layout
│   │   ├── components/         # Dashboard modular blocks
│   │   │   ├── Header.tsx                 # Top app bar with theme toggle & user profile
│   │   │   ├── Sidebar.tsx                # Left navigation bar (collapsible)
│   │   │   ├── LedgerTableBlock.tsx       # Active Receivables vs Settled Archive
│   │   │   ├── PeakStatsPanel.tsx         # Four due-date, ageing, closure and settlement charts
│   │   │   ├── SequenceEngineBlock.tsx    # 21-Day Autonomous Engine & Day Stepper
│   │   │   ├── Day22ApprovalsBlock.tsx    # Legal escalation, statutory claims & holds
│   │   │   ├── ForecastAndTeamBlock.tsx   # 4-Week cash forecast & monthly velocity
│   │   │   ├── StagesAndChannelsBlock.tsx # Pipeline funnel & channel analytics
│   │   │   ├── CompanyAvatar.tsx          # Smart 2-letter monogram avatar component
│   │   │   └── ...
│   │   ├── data/               # Default mock datasets and simulation records
│   │   ├── types/              # TypeScript interfaces for invoices, customers, & plans
│   │   └── utils/              # Currency-aware formatters and helper utilities
│   │       └── peakStats.ts    # Due-date series + open/closed/payment insight derivation
│   └── lib/
│       ├── dashboardDb.ts      # Dual-mode database persistence (Cloud + Local)
│       └── supabase.ts         # Supabase client instantiation
```

---

## 🔒 Security & Fair Practices Compliance

- **RBI Recovery Fair Practices**: Curfew guardrails prevent calls outside 9:00 AM – 7:00 PM local customer time.
- **Section 16 MSMED Act 2006**: Automated compound interest calculations legally tied to 3x RBI bank rate.
- **Data Privacy**: Complete tenant data isolation through Supabase Row Level Security (RLS).
- **Per-person plans, shared domain seats**: Each account keeps its own plan and never inherits another teammate's plan. The one shared rule is the domain seat limit, which is set by the highest plan held on that domain — Free/Basic 3, Growth 5, Enterprise 10. The internal test domain `scalepods.co` is exempt and allows unlimited accounts.
- **Immutable Audit Trail**: All customer notifications, calls, and owner approvals are logged with timestamps.

---

## 📄 License

Proprietary © [ScalePods](https://www.scalepods.co/). All rights reserved.
