import React from 'react';
import { renderToString } from 'react-dom/server';
import { Navbar } from './components/Navbar';
import { HeroSection } from './components/HeroSection';
import { ArchitectureSection } from './components/ArchitectureSection';
import { ComparisonTable } from './components/ComparisonTable';
import { PricingSection } from './components/PricingSection';
import { FaqSection } from './components/FaqSection';
import { Footer } from './components/Footer';
import { LegalPage } from './components/LegalPage';

const noop = () => {};

export interface PrerenderResult {
  html: string;
  title: string;
  description: string;
}

export function renderRoute(route: '/' | '/privacy-policy' | '/terms-of-service'): PrerenderResult {
  if (route === '/privacy-policy') {
    return {
      title: 'Privacy Policy | ScalePods',
      description:
        'ScalePods AI Infrastructure Privacy Policy — Google Workspace API Limited Use, gmail.send disclosure, security, and data retention.',
      html: renderToString(
        <LegalPage
          docType="privacy"
          isDark={true}
          onToggleTheme={noop}
          onSwitchDoc={noop}
          onBackHome={noop}
          hasSession={false}
        />
      ),
    };
  }

  if (route === '/terms-of-service') {
    return {
      title: 'Terms of Service | ScalePods',
      description:
        'ScalePods AI Infrastructure Terms of Service for the autonomous B2B receivables recovery platform.',
      html: renderToString(
        <LegalPage
          docType="terms"
          isDark={true}
          onToggleTheme={noop}
          onSwitchDoc={noop}
          onBackHome={noop}
          hasSession={false}
        />
      ),
    };
  }

  return {
    title: 'ScalePods | Autonomous B2B Receivables Recovery OS',
    description:
      'Autopilot for overdue B2B invoices. Connect your Gmail account (send-only gmail.send) to send payment reminders from your own address and recover cash flow faster.',
    html: renderToString(
      <div className="min-h-screen bg-[#F8F9FD] dark:bg-[#07080D] text-zinc-900 dark:text-zinc-100 flex flex-col font-sans transition-colors duration-200 antialiased">
        <Navbar
          currentUser={null}
          onOpenAuth={noop}
          onSignOut={noop}
          onOpenUpgrade={noop}
          isDark={true}
          onToggleTheme={noop}
        />
        <main className="flex-1">
          <HeroSection onGetStarted={noop} />
          <ArchitectureSection />
          <ComparisonTable />
          <PricingSection currentUser={null} onOpenAuth={noop} onSelectPlan={noop} />
          <FaqSection />
        </main>
        <Footer />
      </div>
    ),
  };
}
