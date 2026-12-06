import type { CarrierId } from '../src/types.ts';

export function normalizeYemenPhone(rawPhone: string): {
  digits: string;
  localNumber: string;
  international: string;
  dialable: string;
} {
  const trimmed = rawPhone.trim();
  const hasLeadingPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/[^\d]/g, '');

  let local = digits;
  if (local.startsWith('00967')) {
    local = local.slice(5);
  } else if (local.startsWith('967') && local.length >= 11) {
    local = local.slice(3);
  } else if (local.startsWith('0') && local.length === 10) {
    local = local.slice(1);
  }

  const isYemen9Digit =
    local.length === 9 &&
    (local.startsWith('77') ||
      local.startsWith('78') ||
      local.startsWith('71') ||
      local.startsWith('73') ||
      local.startsWith('70'));

  const international = isYemen9Digit
    ? `+967${local}`
    : hasLeadingPlus && digits
      ? `+${digits}`
      : digits;

  // For local Yemen SIM dialing, local 9-digit (77xxxxxxx) or +96777xxxxxxx works;
  // local 9-digit starting with 77/78/71/73/70 is universally reliable on Yemen Mobile SIMs.
  const dialable = isYemen9Digit ? local : international;

  return {
    digits,
    localNumber: local,
    international,
    dialable,
  };
}

export function isValidDialablePhone(rawPhone: string): boolean {
  const { digits } = normalizeYemenPhone(rawPhone);
  return digits.length >= 7 && digits.length <= 15;
}

export function detectYemenCarrier(
  phone: string,
  fallback: CarrierId = 'yemen_mobile'
): {
  carrier: CarrierId;
  carrierLabel: string;
  normalizedPhone: string;
  localNumber: string;
  dialable: string;
} {
  const { localNumber, international, dialable } = normalizeYemenPhone(phone);
  let carrier: CarrierId = fallback;

  if (localNumber.startsWith('77') || localNumber.startsWith('78')) {
    carrier = 'yemen_mobile';
  } else if (localNumber.startsWith('71')) {
    carrier = 'sabafon';
  }

  return {
    carrier,
    carrierLabel: carrier === 'yemen_mobile' ? 'يمن موبايل' : 'سبأفون',
    normalizedPhone: international,
    localNumber,
    dialable,
  };
}
