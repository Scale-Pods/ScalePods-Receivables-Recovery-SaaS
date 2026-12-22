import React, { useMemo } from 'react';
import { 
  Lock, 
  ArrowRight, 
  TrendingUp, 
  Calendar, 
  CheckCircle2, 
  Sparkles
} from 'lucide-react';
import { Invoice, PaymentRecord, PlanTier } from '../types/dashboard';
import { formatMoney } from '../utils/formatters';
import { buildCashForecastFromLedger } from '../utils/cashForecast.mjs';

interface ForecastAndTeamBlockProps {
  invoices: Invoice[];
  payments?: PaymentRecord[];
  planTier: PlanTier;
  currency?: string;
  onUpgradePrompt: () => void;
}

export const ForecastAndTeamBlock: React.FC<ForecastAndTeamBlockProps> = ({
  invoices,
  payments = [],
  planTier,
  currency = 'INR',
  onUpgradePrompt,
}) => {
  const isLockedGrowth = planTier === 'free' || planTier === 'basic';

  const summary = useMemo(
    () =>
      buildCashForecastFromLedger(invoices, payments, {
        formatCompact: (amt) => formatMoney(amt, currency, { compact: true }),
      }),
    [invoices, payments, currency]
  );

  const forecast = summary.weeks;
  const totalForecastAmount = summary.totalProjectedAmount;
  const totalSettlementsExpected = summary.totalExpectedSettlements;
  const weightedForecast = summary.weightedForecastAmount;
  const avgConfidence = summary.weightedConfidencePct;
  const maxMonthlyRecovered = Math.max(...summary.monthlyHistory.map((m) => m.recovered), 1);

  return (
    <div className="space-y-6">
      {/* Header Section */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-zinc-200 dark:border-zinc-800/80">
        <div>
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800/80 border border-zinc-200 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200">
              <TrendingUp className="w-4 h-4" />
            </div>
            <h2 className="text-base font-bold text-zinc-900 dark:text-white tracking-tight">
              Cash Inflow Forecast & Liquidity Engine
            </h2>
          </div>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
            Projected 28-day cash inflow, confidence-weighted receivables, and monthly collection trajectory from your live ledger.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="px-2.5 py-1 rounded-lg text-xs font-mono font-medium border border-zinc-200 dark:border-zinc-800 bg-zinc-100 dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300">
            Growth & Enterprise
          </span>
          {isLockedGrowth && (
            <button
              onClick={onUpgradePrompt}
              className="px-3 py-1 rounded-lg text-xs font-semibold text-white bg-zinc-900 dark:bg-white dark:text-zinc-900 hover:opacity-90 transition-all cursor-pointer shadow-sm flex items-center gap-1.5"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Unlock ML Forecast</span>
            </button>
          )}
        </div>
      </div>

      <div className={`relative ${isLockedGrowth ? 'min-h-[260px]' : ''}`}>
        {/* Upgrade Wall Overlay if Free/Basic */}
        {isLockedGrowth && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-zinc-900/60 dark:bg-black/75 backdrop-blur-sm rounded-2xl p-6 text-center">
            <div className="w-11 h-11 rounded-2xl bg-zinc-800/90 border border-zinc-700 text-white flex items-center justify-center mb-3 shadow-lg">
              <Lock className="w-5 h-5 text-zinc-300" />
            </div>
            <h3 className="text-sm font-bold text-white mb-1.5">
              Cash Forecast & Team Analytics included in Growth Tier
            </h3>
            <p className="text-xs text-zinc-300 max-w-md mb-4 leading-relaxed">
              Unlock predictive ML payment schedules, monthly velocity tracking, and multi-subsidiary receivables portfolio aggregation.
            </p>
            <button
              onClick={onUpgradePrompt}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-white text-zinc-900 hover:bg-zinc-100 transition-colors flex items-center gap-2 shadow-md cursor-pointer"
            >
              <span>Preview Growth Tier</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Forecast KPI Ribbon */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
          <div className="dashboard-card p-4">
            <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 uppercase tracking-wider">
              4-Week Projected Inflow
            </div>
            <div className="text-xl font-bold font-mono text-zinc-900 dark:text-white mt-1 tabular-nums">
              {formatMoney(totalForecastAmount, currency)}
            </div>
            <div className="text-[11px] text-zinc-500 mt-1 flex items-center gap-1">
              <span className="text-emerald-600 dark:text-emerald-400 font-semibold">{totalSettlementsExpected} settlements</span>
              <span>• Next 28 days</span>
            </div>
          </div>

          <div className="dashboard-card p-4">
            <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 uppercase tracking-wider">
              Confidence-Weighted Cash
            </div>
            <div className="text-xl font-bold font-mono text-emerald-600 dark:text-emerald-400 mt-1 tabular-nums">
              {formatMoney(Math.round(weightedForecast), currency)}
            </div>
            <div className="text-[11px] text-zinc-500 mt-1">
              {avgConfidence}% weighted probability
            </div>
          </div>

          <div className="dashboard-card p-4">
            <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 uppercase tracking-wider">
              Peak Month Recovered
            </div>
            <div className="text-xl font-bold font-mono text-zinc-900 dark:text-white mt-1 tabular-nums">
              {formatMoney(summary.peakMonth.recovered, currency)}
            </div>
            <div className="text-[11px] text-zinc-500 mt-1">
              {summary.peakMonth.recovered > 0
                ? `${summary.peakMonth.fullMonth} (${summary.peakMonth.rate}% collection rate)`
                : 'No settled invoices in last 5 months'}
            </div>
          </div>

          <div className="dashboard-card p-4">
            <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400 uppercase tracking-wider">
              Collection Rate
            </div>
            <div className="text-xl font-bold font-mono text-blue-600 dark:text-blue-400 mt-1 tabular-nums">
              {summary.portfolioCollectionPct}%
            </div>
            <div className="text-[11px] text-zinc-500 mt-1">
              {summary.settledCount} of {summary.totalInvoicesCount} invoices • {formatMoney(summary.totalRecovered, currency, { compact: true })} collected
            </div>
          </div>
        </div>

        {/* 4-Week Cash Forecast Cards */}
        <div className="mb-6">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <Calendar className="w-4 h-4 text-zinc-500" />
              <span className="text-xs font-mono font-semibold uppercase tracking-wider text-zinc-700 dark:text-zinc-300">
                Four-Week Liquidity Projections
              </span>
            </div>
            <span className="text-xs font-mono font-semibold text-emerald-600 dark:text-emerald-400">
              Total Inflow: {formatMoney(totalForecastAmount, currency)}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {forecast.map((fc, index) => {
              const weekNumber = index + 1;
              return (
                <div
                  key={fc.weekLabel}
                  className="dashboard-card flex flex-col justify-between p-4"
                >
                  <div>
                    {/* Week Title & Confidence */}
                    <div className="flex items-center justify-between pb-2 border-b border-zinc-100 dark:border-zinc-800">
                      <div>
                        <span className="text-xs font-bold font-mono text-zinc-900 dark:text-white">
                          Week {weekNumber}
                        </span>
                        <div className="text-[10px] text-zinc-400 font-mono">
                          {fc.rangeLabel || fc.dateRange || '7 days'}
                        </div>
                      </div>

                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
                        {fc.confidencePct}% Conf
                      </span>
                    </div>

                    {/* Projected Amount */}
                    <div className="my-3">
                      <div className="text-xl font-bold font-mono tracking-tight text-zinc-900 dark:text-white tabular-nums">
                        {formatMoney(fc.projectedAmount, currency)}
                      </div>
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400 font-mono mt-0.5">
                        {fc.invoicesCount} expected {fc.invoicesCount === 1 ? 'settlement' : 'settlements'}
                      </div>
                    </div>
                  </div>

                  {/* Top Expected Payers */}
                  <div className="pt-2.5 border-t border-zinc-100 dark:border-zinc-800 space-y-1.5">
                    <div className="text-[10px] font-mono text-zinc-400 uppercase tracking-wider">
                      Expected Payers
                    </div>
                    <div className="space-y-1">
                      {fc.highPayerNames.length > 0 ? (
                        fc.highPayerNames.slice(0, 2).map((payer, idx) => (
                          <div
                            key={idx}
                            className="px-2 py-1 rounded-md bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200/60 dark:border-zinc-800 text-[11px] font-mono text-zinc-700 dark:text-zinc-300 truncate"
                            title={payer}
                          >
                            {payer}
                          </div>
                        ))
                      ) : (
                        <div className="px-2 py-1 rounded-md bg-zinc-50/70 dark:bg-zinc-900/40 border border-zinc-200/50 dark:border-zinc-800/70 text-[11px] font-mono text-zinc-400 dark:text-zinc-500">
                          No open dues in window
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Monthly Recovery Velocity Section */}
        <div className="dashboard-card p-5 mb-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 mb-4 border-b border-zinc-100 dark:border-zinc-800">
            <div>
              <h3 className="text-xs font-mono font-semibold uppercase tracking-wider text-zinc-700 dark:text-zinc-300">
                Monthly Recovery Velocity & Trajectory
              </h3>
              <p className="text-[11px] text-zinc-500 mt-0.5">
                Actual settled cash recovered per month from verified payments and closed invoices.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-mono bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20 font-semibold">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {summary.peakMonth.recovered > 0
                  ? `${summary.peakMonth.fullMonth} Record: ${formatMoney(summary.peakMonth.recovered, currency)} (${summary.peakMonth.rate}%)`
                  : `5-Month Total: ${formatMoney(0, currency)}`}
              </span>
            </div>
          </div>

          {/* Bar Chart Visualization */}
          <div className="grid grid-cols-5 gap-1.5 sm:gap-4 md:gap-6 pt-4 pb-2">
            {summary.monthlyHistory.map((m) => {
              const heightPct =
                m.recovered > 0
                  ? Math.max(6, Math.min(100, Math.round((m.recovered / maxMonthlyRecovered) * 100)))
                  : 0;
              const isPeak = summary.peakMonth.recovered > 0 && m.key === summary.peakMonth.key;

              return (
                <div key={m.key} className="flex flex-col items-center min-w-0">
                  {/* Amount Label */}
                  <div className="text-[10px] sm:text-xs font-bold font-mono text-zinc-900 dark:text-white tabular-nums mb-2 truncate max-w-full">
                    {formatMoney(m.recovered, currency, { compact: true })}
                  </div>

                  {/* Bar Track */}
                  <div className="w-full max-w-[56px] h-28 bg-zinc-100 dark:bg-zinc-800/60 rounded-xl relative flex items-end justify-center p-1 border border-zinc-200/50 dark:border-zinc-800">
                    <div
                      className={`w-full rounded-lg transition-all duration-300 ${
                        isPeak
                          ? 'bg-emerald-600 dark:bg-emerald-500 shadow-sm'
                          : 'bg-zinc-900 dark:bg-white'
                      }`}
                      style={{ height: `${heightPct}%` }}
                    />
                  </div>

                  {/* Month & Rate */}
                  <div className="mt-2.5 text-center">
                    <div className="text-xs font-bold text-zinc-800 dark:text-zinc-200 font-mono">
                      {m.month}
                    </div>
                    <div className={`text-[10px] font-mono mt-0.5 font-semibold ${
                      isPeak ? 'text-emerald-600 dark:text-emerald-400' : 'text-zinc-500'
                    }`}>
                      {m.rate}% rate
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
