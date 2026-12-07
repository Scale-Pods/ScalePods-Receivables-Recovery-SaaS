export interface EmailValidationResult {
  isValid: boolean;
  normalized: string;
  error?: string;
}

export interface PhoneValidationResult {
  isValid: boolean;
  normalized: string;
  digits: string;
  error?: string;
}

export function validateEmailFormat(value: unknown): EmailValidationResult;
export function validatePhoneNumber(value: unknown): PhoneValidationResult;
