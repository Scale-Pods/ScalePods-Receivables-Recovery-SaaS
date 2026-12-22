import React from 'react';
import { ShieldCheck } from 'lucide-react';
import type { LegalDocType } from './LegalPage';

interface FooterProps {
  onOpenLegal?: (doc: LegalDocType) => void;
}

export const Footer: React.FC<FooterProps> = ({ onOpenLegal }) => {
  const handleLegalClick = (e: React.MouseEvent<HTMLAnchorElement>, doc: LegalDocType) => {
    if (!onOpenLegal) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onOpenLegal(doc);
  };
  return (
    <footer className="border-t border-slate-200 dark:border-zinc-800 bg-white dark:bg-[#05060A] text-zinc-600 dark:text-zinc-400 py-14 transition-colors duration-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        
        <div className="grid grid-cols-2 md:grid-cols-5 gap-8 pb-12 border-b border-slate-200 dark:border-zinc-800/80">
          
          {/* Brand Col */}
          <div className="col-span-2 space-y-3">
            <div className="flex items-center">
              <img
                src="/scalepods-logo-dark.png"
                alt="ScalePods"
                className="h-7 w-auto object-contain dark:hidden"
              />
              <img
                src="/scalepods-logo-white.png"
                alt="ScalePods"
                className="h-7 w-auto object-contain hidden dark:block"
              />
            </div>
            
            <p className="text-xs sm:text-sm text-zinc-600 dark:text-zinc-400 max-w-sm leading-relaxed">
              Autonomous B2B Receivables Recovery Platform. Helping CFOs and credit control teams recover locked cash flow without awkward calls or customer relationship damage.
            </p>

            <div className="pt-2 flex items-center gap-2 text-xs font-mono text-zinc-500">
              <ShieldCheck className="w-4 h-4 text-emerald-500 dark:text-emerald-400" />
              <span>AES-256 Encrypted • Multi-Tenant Isolation • Zero AI Training</span>
            </div>
          </div>

          {/* Product Col */}
          <div className="space-y-3">
            <h4 className="text-xs font-mono font-bold uppercase tracking-wider text-zinc-900 dark:text-white">
              Platform
            </h4>
            <ul className="space-y-2 text-xs">
              <li><a href="#engine" className="hover:text-zinc-900 dark:hover:text-white transition-colors">21-Day Engine</a></li>
              <li><a href="#channels" className="hover:text-zinc-900 dark:hover:text-white transition-colors">WhatsApp Cloud API</a></li>
              <li><a href="#channels" className="hover:text-zinc-900 dark:hover:text-white transition-colors">Voice AI Call Agent</a></li>
              <li><a href="#comparison" className="hover:text-zinc-900 dark:hover:text-white transition-colors">Enterprise Benchmark</a></li>
              <li><a href="#pricing" className="hover:text-zinc-900 dark:hover:text-white transition-colors">Plans &amp; Quotas</a></li>
            </ul>
          </div>

          {/* Capabilities Col */}
          <div className="space-y-3">
            <h4 className="text-xs font-mono font-bold uppercase tracking-wider text-zinc-900 dark:text-white">
              Capabilities
            </h4>
            <ul className="space-y-2 text-xs">
              <li><span className="text-zinc-500">Smart Bulk Intake</span></li>
              <li><span className="text-zinc-500">AI Field Extraction</span></li>
              <li><span className="text-zinc-500">Debtor Risk Scoring</span></li>
              <li><span className="text-zinc-500">Customer Settlement Portal</span></li>
              <li><span className="text-zinc-500">Dispute &amp; Promise Controls</span></li>
            </ul>
          </div>

          {/* Legal & Security Col */}
          <div className="space-y-3">
            <h4 className="text-xs font-mono font-bold uppercase tracking-wider text-zinc-900 dark:text-white">
              Security & Legal
            </h4>
            <ul className="space-y-2 text-xs">
              <li>
                <a
                  href="/privacy-policy"
                  onClick={(e) => handleLegalClick(e, 'privacy')}
                  className="hover:text-zinc-900 dark:hover:text-white transition-colors"
                >
                  Privacy Policy
                </a>
              </li>
              <li>
                <a
                  href="/terms-of-service"
                  onClick={(e) => handleLegalClick(e, 'terms')}
                  className="hover:text-zinc-900 dark:hover:text-white transition-colors"
                >
                  Terms of Service
                </a>
              </li>
            </ul>
          </div>

        </div>

        {/* Bottom Bar */}
        <div className="pt-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs font-mono text-zinc-500">
          <div>
            © {new Date().getFullYear()} ScalePods AI Infrastructure. All rights reserved.
          </div>
          <div className="flex items-center gap-2">
            <span>Built for Modern Indian & Global Finance Teams</span>
          </div>
        </div>

      </div>
    </footer>
  );
};
