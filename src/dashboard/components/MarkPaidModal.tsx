import React, { useEffect, useState } from 'react';
import { Calendar, CheckCircle2, Split, X } from 'lucide-react';
import {
  Invoice,
  MarkPaidConfirmation,
  PAYMENT_TYPE_OPTIONS,
  PaymentType,
  SettlementMode,
} from '../types/dashboard';
import { getCurrencySymbol } from '../../lib/currency';
import { formatMoney } from '../utils/formatters';

interface MarkPaidModalProps {
  invoice: Invoice | null;
  onClose: () => void;
  onConfirmMarkPaid: (invoice: Invoice, confirmation: MarkPaidConfirmation) => void;
}

const roundMoney = (val: number) => Math.round((val + Number.EPSILON) * 100) / 100;

const getTodayIsoLocal = () => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

export const MarkPaidModal: React.FC<MarkPaidModalProps> = ({
  invoice,
  onClose,
  onConfirmMarkPaid,
}) => {
  const [mode, setMode] = useState<SettlementMode>('full');
  const [paidNowInput, setPaidNowInput] = useState<string>('');
  const [promisedDate, setPromisedDate] = useState<string>('');
  const [paymentType, setPaymentType] = useState<PaymentType>('NEFT');
  const [note, setNote] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (invoice) {
      const today = getTodayIsoLocal();
      setMode('full');
      setPaidNowInput(String(roundMoney(invoice.amount / 2)));
      setPromisedDate(
        invoice.promisedDate && invoice.promisedDate >= today ? invoice.promisedDate : ''
      );
      setPaymentType('NEFT');
      setNote('');
      setErrorMsg('');
    }
  }, [invoice?.id]);

  if (!invoice) return null;

  const todayIso = getTodayIsoLocal();
  const totalOpen = Number(invoice.amount || 0);
  const parsedPaidNow =
    paidNowInput.trim() === '' ? 0 : Math.max(0, Number(paidNowInput));
  const isPaidNumValid = Number.isFinite(parsedPaidNow);

  const effectivePaidNow =
    mode === 'full'
      ? totalOpen
      : isPaidNumValid
        ? roundMoney(parsedPaidNow)
        : 0;
  const remainingBalance = Math.max(0, roundMoney(totalOpen - effectivePaidNow));

  const selectedOption =
    PAYMENT_TYPE_OPTIONS.find((option) => option.value === paymentType) ?? PAYMENT_TYPE_OPTIONS[0];
  const currencySymbol = getCurrencySymbol(invoice.currency, '₹');

  const handleModeSwitch = (nextMode: SettlementMode) => {
    setMode(nextMode);
    setErrorMsg('');
    if (nextMode === 'partial') {
      const half = roundMoney(totalOpen / 2);
      if (!paidNowInput || Number(paidNowInput) <= 0 || Number(paidNowInput) >= totalOpen) {
        setPaidNowInput(half > 0 && half < totalOpen ? String(half) : '');
      }
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (mode === 'partial') {
      if (!isPaidNumValid || effectivePaidNow <= 0) {
        setErrorMsg('Enter an amount greater than 0 for a partial payment.');
        return;
      }
      if (effectivePaidNow >= totalOpen) {
        setErrorMsg('Amount paid now covers the full balance — select Full Payment instead.');
        return;
      }
      if (promisedDate && promisedDate < todayIso) {
        setErrorMsg('Promised date must be today or a future date.');
        return;
      }
    }

    onConfirmMarkPaid(invoice, {
      mode,
      paidNow: effectivePaidNow,
      promisedDate: mode === 'partial' ? promisedDate || undefined : undefined,
      paymentType,
      note: note.trim(),
    });
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150">
      <form
        onSubmit={handleSubmit}
        className="relative w-full max-w-md max-h-[92vh] overflow-y-auto rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#121215] shadow-2xl p-5"
      >
        <div className="flex items-center justify-between pb-3 mb-4 border-b border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0" />
            <h3 className="font-bold text-base text-zinc-900 dark:text-white">
              Record Payment
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-3 leading-relaxed">
          <strong className="text-zinc-900 dark:text-white">#{invoice.invoiceNumber}</strong>{' '}
          ({invoice.customerCompany}) · Open balance:{' '}
          <strong className="text-zinc-900 dark:text-white">{formatMoney(totalOpen, invoice.currency)}</strong>
          {invoice.paidAmount && invoice.paidAmount > 0 ? (
            <span className="ml-1 text-emerald-600 dark:text-emerald-400">
              ({formatMoney(invoice.paidAmount, invoice.currency)} already paid)
            </span>
          ) : null}
        </p>

        {/* Settlement Mode Selector */}
        <div className="mb-4">
          <span className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5">
            Settlement type
          </span>
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
            <button
              type="button"
              onClick={() => handleModeSwitch('full')}
              className={`px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                mode === 'full'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>Full Payment</span>
            </button>
            <button
              type="button"
              onClick={() => handleModeSwitch('partial')}
              className={`px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                mode === 'partial'
                  ? 'bg-purple-600 text-white shadow-xs'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
              }`}
            >
              <Split className="w-3.5 h-3.5 shrink-0" />
              <span>Partial Payment</span>
            </button>
          </div>
        </div>

        <div className="space-y-3.5 mb-5 text-xs">
          {mode === 'partial' && (
            <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-900/70 border border-zinc-200 dark:border-zinc-800 space-y-3">
              <div>
                <label
                  htmlFor="mark-paid-now"
                  className="block font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                >
                  Amount paid now
                </label>
                <div className="relative flex items-center">
                  <span className="absolute left-3 text-xs font-mono font-semibold text-zinc-500 pointer-events-none">
                    {currencySymbol}
                  </span>
                  <input
                    id="mark-paid-now"
                    type="number"
                    step="0.01"
                    min="0.01"
                    max={totalOpen}
                    value={paidNowInput}
                    onChange={(e) => {
                      setPaidNowInput(e.target.value);
                      setErrorMsg('');
                    }}
                    placeholder="0"
                    className="w-full pl-8 pr-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-700 font-mono text-xs text-zinc-900 dark:text-white focus:outline-none focus:border-purple-500"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="mark-paid-promised-date"
                  className="block font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                >
                  Promised date for remaining balance{' '}
                  <span className="font-normal text-zinc-400">(optional)</span>
                </label>
                <div className="relative flex items-center">
                  <Calendar className="w-3.5 h-3.5 text-zinc-400 absolute left-3 pointer-events-none" />
                  <input
                    id="mark-paid-promised-date"
                    type="date"
                    min={todayIso}
                    value={promisedDate}
                    onChange={(e) => {
                      setPromisedDate(e.target.value);
                      setErrorMsg('');
                    }}
                    className="w-full pl-9 pr-3 py-2 rounded-xl bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-700 font-mono text-xs text-zinc-900 dark:text-white focus:outline-none focus:border-purple-500"
                  />
                </div>
                <p className="mt-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                  Remaining{' '}
                  <strong className="text-zinc-800 dark:text-zinc-200">
                    {formatMoney(remainingBalance, invoice.currency)}
                  </strong>{' '}
                  stays open on the ledger.
                </p>
              </div>
            </div>
          )}

          <div>
            <label
              htmlFor="mark-paid-payment-type"
              className="block font-medium text-zinc-700 dark:text-zinc-300 mb-1"
            >
              Payment type
            </label>
            <select
              id="mark-paid-payment-type"
              aria-label="Payment type"
              value={paymentType}
              onChange={(e) => setPaymentType(e.target.value as PaymentType)}
              className="w-full p-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-white focus:outline-none focus:border-zinc-400 dark:focus:border-zinc-600 cursor-pointer"
            >
              {PAYMENT_TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label} — {option.description}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="mark-paid-note"
              className="block font-medium text-zinc-700 dark:text-zinc-300 mb-1"
            >
              Payment note <span className="font-normal text-zinc-400">(optional)</span>
            </label>
            <textarea
              id="mark-paid-note"
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={
                mode === 'full'
                  ? 'e.g. UTR 512345678901, HDFC Bank, credited on 24 Nov'
                  : 'e.g. Paid 40% via NEFT; balance promised next Friday'
              }
              className="w-full p-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-xs text-zinc-900 dark:text-white placeholder:text-zinc-400 focus:outline-none focus:border-zinc-400 dark:focus:border-zinc-600"
            />
          </div>

          {errorMsg && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-[11px] text-rose-600 dark:text-rose-400 font-medium">
              {errorMsg}
            </div>
          )}

          <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/20">
            <div className="font-mono text-[10px] uppercase tracking-wider text-emerald-700 dark:text-emerald-300 font-semibold">
              {mode === 'full' ? 'Full settlement summary' : 'Partial payment summary'}
            </div>
            <div className="text-xs font-semibold text-zinc-900 dark:text-white mt-0.5">
              {mode === 'full'
                ? `Settling ${formatMoney(totalOpen, invoice.currency)} via ${selectedOption.label} → Moves to Settled`
                : `Paying ${formatMoney(effectivePaidNow, invoice.currency)} via ${selectedOption.label} · ${formatMoney(remainingBalance, invoice.currency)} left on ledger`}
            </div>
            {mode === 'partial' && promisedDate && (
              <div className="text-[11px] text-zinc-600 dark:text-zinc-300 mt-0.5">
                Promised date stored: {promisedDate}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-zinc-200 dark:border-zinc-800">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="px-4 py-1.5 rounded-lg text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500 flex items-center gap-1.5 cursor-pointer shadow-sm"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>
              {mode === 'full' ? 'Confirm Full Payment' : 'Record Partial Payment'}
            </span>
          </button>
        </div>
      </form>
    </div>
  );
};
