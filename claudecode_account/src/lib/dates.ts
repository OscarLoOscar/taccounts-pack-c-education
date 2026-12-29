const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function nowISO(): string {
  return new Date().toISOString();
}

export function todayISO(): string {
  return nowISO().slice(0, 10);
}

export function isValidISODate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

export function assertISODate(value: string): string {
  if (!isValidISODate(value)) {
    throw new Error(`Invalid date (expected YYYY-MM-DD): ${value}`);
  }
  return value;
}

export function fiscalYearStart(year: number, month = 1): string {
  if (!Number.isInteger(year) || year < 1900 || year > 9999) {
    throw new Error(`Invalid year: ${year}`);
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error(`Invalid month: ${month}`);
  }
  return `${year}-${String(month).padStart(2, '0')}-01`;
}

export function monthKey(date: string): string {
  assertISODate(date);
  return date.slice(0, 7);
}

export function monthRange(month: string): {
  start: string;
  endExclusive: string;
} {
  if (!/^\d{4}-\d{2}$/.test(month)) {
    throw new Error(`Invalid month (expected YYYY-MM): ${month}`);
  }
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7));
  if (monthNumber < 1 || monthNumber > 12) {
    throw new Error(`Invalid month: ${month}`);
  }
  const start = `${month}-01`;
  const endExclusive =
    monthNumber === 12
      ? `${year + 1}-01-01`
      : `${year}-${String(monthNumber + 1).padStart(2, '0')}-01`;
  return { start, endExclusive };
}

export function daysBetween(from: string, to: string): number {
  assertISODate(from);
  assertISODate(to);
  const fromTime = Date.parse(`${from}T00:00:00.000Z`);
  const toTime = Date.parse(`${to}T00:00:00.000Z`);
  return Math.round((toTime - fromTime) / 86_400_000);
}

export function addDays(date: string, days: number): string {
  assertISODate(date);
  if (!Number.isInteger(days)) {
    throw new Error('days must be an integer.');
  }
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
