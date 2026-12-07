const EMAIL_FORMAT_REGEX =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.[a-zA-Z]{2,}$/;

const PHONE_ALLOWED_CHARS_REGEX = /^\+?[\d\s().-]+$/;

/**
 * Validates standard email syntax (supports both Gmail/consumer and custom corporate domains).
 */
export function validateEmailFormat(value) {
  const normalized = String(value ?? '').trim().toLowerCase();

  if (!normalized) {
    return {
      isValid: false,
      normalized: '',
      error: 'Email address is required.',
    };
  }

  const atIndex = normalized.indexOf('@');
  const local = atIndex >= 0 ? normalized.slice(0, atIndex) : '';
  const domain = atIndex >= 0 ? normalized.slice(atIndex + 1) : '';

  if (
    normalized.length > 254 ||
    !local ||
    local.length > 64 ||
    local.startsWith('.') ||
    local.endsWith('.') ||
    local.includes('..') ||
    domain.includes('..') ||
    !EMAIL_FORMAT_REGEX.test(normalized)
  ) {
    return {
      isValid: false,
      normalized,
      error: 'Enter a valid email address (e.g. name@company.com or name@gmail.com).',
    };
  }

  return {
    isValid: true,
    normalized,
  };
}

/**
 * Validates global E.164 and local phone numbers while rejecting short, malformed, or non-numeric values.
 */
export function validatePhoneNumber(value) {
  const normalized = String(value ?? '').trim();

  if (!normalized) {
    return {
      isValid: false,
      normalized: '',
      digits: '',
      error: 'Phone number is required.',
    };
  }

  if (!PHONE_ALLOWED_CHARS_REGEX.test(normalized) || normalized.slice(1).includes('+')) {
    return {
      isValid: false,
      normalized,
      digits: '',
      error: 'Enter a valid phone number using digits only (with optional + country code).',
    };
  }

  const digits = normalized.replace(/\D/g, '');

  if (!digits || /^0+$/.test(digits)) {
    return {
      isValid: false,
      normalized,
      digits,
      error: 'Enter a valid phone number with country code.',
    };
  }

  if (normalized.startsWith('+')) {
    if (normalized.startsWith('+0')) {
      return {
        isValid: false,
        normalized,
        digits,
        error: 'Country code cannot start with +0.',
      };
    }

    if (digits.length < 8 || digits.length > 15) {
      return {
        isValid: false,
        normalized,
        digits,
        error: 'Enter a valid international phone number (8 to 15 digits with country code).',
      };
    }

    return { isValid: true, normalized, digits };
  }

  if (digits.startsWith('0')) {
    if (digits.length < 10 || digits.length > 15) {
      return {
        isValid: false,
        normalized,
        digits,
        error: 'Enter a valid phone number (10 to 15 digits) or include + country code.',
      };
    }
    return { isValid: true, normalized, digits };
  }

  if (digits.length < 10 || digits.length > 15) {
    return {
      isValid: false,
      normalized,
      digits,
      error: 'Enter a valid 10 to 15 digit phone number or include + country code.',
    };
  }

  return { isValid: true, normalized, digits };
}
