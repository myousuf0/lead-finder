import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

export const NOT_FOUND = 'Not found';

/** (XXX) XXX-XXXX */
export function formatUS(national10) {
  const d = String(national10).replace(/\D/g, '').slice(-10);
  if (d.length !== 10) return '';
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

function mapType(t) {
  switch (t) {
    case 'MOBILE': return 'mobile';
    case 'FIXED_LINE': return 'landline';
    case 'FIXED_LINE_OR_MOBILE': return 'landline_or_mobile';
    case 'VOIP': return 'voip';
    case 'TOLL_FREE': return 'toll_free';
    case 'PREMIUM_RATE': return 'premium_rate';
    default: return 'unknown';
  }
}

/**
 * Returns { valid, e164, formatted, digits, type } for a US number, or { valid:false } for junk.
 * Premium-rate numbers and clearly fake numbers are rejected.
 */
export function normalizePhone(raw, defaultCountry = 'US') {
  if (raw === null || raw === undefined) return { valid: false };
  let s = String(raw).trim();
  if (!s) return { valid: false };
  // Drop extensions like "x123" / "ext. 5" before parsing; they are not part of the dial string.
  s = s.replace(/\s*(?:ext\.?|extension|x|#)\s*\d+\s*$/i, '');
  const p = parsePhoneNumberFromString(s, defaultCountry);
  if (!p || !p.isValid() || p.country !== 'US') return { valid: false };
  const digits = p.nationalNumber;
  if (/^(\d)\1{9}$/.test(digits)) return { valid: false };
  const type = mapType(p.getType());
  if (type === 'premium_rate') return { valid: false };
  return { valid: true, e164: p.number, digits, formatted: formatUS(digits), type };
}
