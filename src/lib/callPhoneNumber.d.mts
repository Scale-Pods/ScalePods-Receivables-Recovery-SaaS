export interface CountryDialCode {
  code: string;
  nationalLength: number;
}

export const COUNTRY_DIAL_CODES: Record<string, CountryDialCode>;
export function countryDialCode(countryISO: unknown): string;
export function inferCountryISOFromPhoneNumber(number: unknown): string;
export function formatCallPhoneNumber(number: unknown, countryISO?: string): string;
export function firstCallPhoneNumber(value: unknown): string;
