import React, { useEffect, useState } from 'react';
import {
  CURRENCY_OPTIONS,
  OTHER_CURRENCY_VALUE,
  getCurrencyCode,
  getCurrencyLabel,
  isPresetCurrency,
  isValidIsoCurrencyCode,
  resolveIsoSymbol,
} from '../lib/currency';

interface CurrencySelectProps {
  value: string;
  onChange: (code: string) => void;
  onValidityChange?: (isValid: boolean, draftCode: string) => void;
  ariaLabel?: string;
  selectClassName?: string;
  inputClassName?: string;
  optionClassName?: string;
  helperClassName?: string;
  showSymbolInOption?: boolean;
  compact?: boolean;
}

export const CurrencySelect: React.FC<CurrencySelectProps> = ({
  value,
  onChange,
  onValidityChange,
  ariaLabel = 'Currency',
  selectClassName = '',
  inputClassName = '',
  optionClassName = '',
  helperClassName = '',
  showSymbolInOption = true,
  compact = false,
}) => {
  const normalizedValue = getCurrencyCode(value, 'INR');
  const initialIsPreset = isPresetCurrency(normalizedValue);

  const [isOtherMode, setIsOtherMode] = useState<boolean>(() => !initialIsPreset);
  const [customDraft, setCustomDraft] = useState<string>(() =>
    initialIsPreset ? '' : normalizedValue
  );

  useEffect(() => {
    const code = getCurrencyCode(value, 'INR');
    if (isPresetCurrency(code)) {
      if (!isOtherMode) setCustomDraft('');
    } else {
      setIsOtherMode(true);
      setCustomDraft(code);
    }
  }, [value, isOtherMode]);

  const handleSelectChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const selected = e.target.value;
    if (selected === OTHER_CURRENCY_VALUE) {
      setIsOtherMode(true);
      const valid = isValidIsoCurrencyCode(customDraft);
      onValidityChange?.(valid, customDraft);
      if (valid) onChange(customDraft.trim().toUpperCase());
      return;
    }
    setIsOtherMode(false);
    setCustomDraft('');
    onChange(selected);
    onValidityChange?.(true, selected);
  };

  const handleCustomInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = e.target.value.replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 3);
    setCustomDraft(next);
    const valid = isValidIsoCurrencyCode(next);
    onValidityChange?.(valid, next);
    if (valid) {
      onChange(next);
    }
  };

  const isCustomValid = isValidIsoCurrencyCode(customDraft);
  const selectValue = isOtherMode ? OTHER_CURRENCY_VALUE : normalizedValue;

  return (
    <div className={compact ? 'w-full min-w-0 space-y-1' : 'w-full min-w-0 space-y-1.5'}>
      <select
        aria-label={ariaLabel}
        value={selectValue}
        onChange={handleSelectChange}
        className={`min-w-0 ${selectClassName}`.trim()}
      >
        {CURRENCY_OPTIONS.map((opt) => (
          <option key={opt.code} value={opt.code} className={optionClassName}>
            {showSymbolInOption ? `${opt.symbol} · ${opt.label}` : opt.label}
          </option>
        ))}
        <option value={OTHER_CURRENCY_VALUE} className={optionClassName}>
          Other (Enter ISO code)...
        </option>
      </select>

      {isOtherMode && (
        <div className="space-y-1">
          <input
            type="text"
            value={customDraft}
            onChange={handleCustomInput}
            placeholder="3-letter ISO code (e.g. NZD, BRL, ZAR)"
            maxLength={3}
            aria-label="Custom currency ISO code"
            className={
              inputClassName ||
              'w-full min-w-0 px-3 py-1.5 rounded-lg border text-xs uppercase font-mono focus:outline-none'
            }
          />
          {!compact && (
            <p className={`text-[11px] leading-tight ${helperClassName || 'text-zinc-400'}`}>
              {isCustomValid ? (
                <span className="text-emerald-500 dark:text-emerald-400 font-medium">
                  ✓ {resolveIsoSymbol(customDraft)} · {getCurrencyLabel(customDraft)}
                </span>
              ) : (
                <span>Enter a valid 3-letter ISO 4217 code (e.g. NZD, BRL, ZAR, KRW).</span>
              )}
            </p>
          )}
        </div>
      )}
    </div>
  );
};
