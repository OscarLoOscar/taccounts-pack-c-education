/**
 * Money helpers. All accounting amounts are integer HKD cents.
 * Never store or calculate money as a floating-point number.
 */

export function parseHKDToCents(input: string | number): number {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) {
      throw new Error('Invalid amount: not a finite number.');
    }
    return Math.round(input * 100);
  }

  let value = input.trim();
  if (value === '') {
    throw new Error('Amount is empty.');
  }

  let negative = false;
  if (/^\(.*\)$/.test(value)) {
    negative = true;
    value = value.slice(1, -1);
  }

  value = value.replace(/HKD|HK\$|\$|,|\s/gi, '');
  if (value.startsWith('-')) {
    negative = !negative;
    value = value.slice(1);
  }

  if (!/^\d+(\.\d{1,2})?$/.test(value)) {
    throw new Error(`Invalid HKD amount: ${input}`);
  }

  const [wholePart = '0', fractionPart = ''] = value.split('.');
  const whole = Number(wholePart);
  const fraction = Number((fractionPart + '00').slice(0, 2));
  const cents = whole * 100 + fraction;

  if (!Number.isSafeInteger(cents)) {
    throw new Error(`Amount is too large: ${input}`);
  }

  return negative ? -cents : cents;
}

export function formatCents(cents: number): string {
  if (!Number.isSafeInteger(cents)) {
    throw new Error('Amount must be an integer number of cents.');
  }
  const sign = cents < 0 ? '-' : '';
  const absolute = Math.abs(cents);
  const whole = Math.floor(absolute / 100);
  const fraction = String(absolute % 100).padStart(2, '0');
  return `${sign}${whole.toLocaleString('en-HK')}.${fraction}`;
}

export function sumCents(values: number[]): number {
  let total = 0;
  for (const value of values) {
    if (!Number.isSafeInteger(value)) {
      throw new Error('Every amount must be an integer number of cents.');
    }
    total += value;
    if (!Number.isSafeInteger(total)) {
      throw new Error('Total exceeds the safe integer range.');
    }
  }
  return total;
}
