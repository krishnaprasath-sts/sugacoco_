/**
 * Money helpers. Values are rounded to 2 decimals the same way everywhere,
 * so the server's numbers always match what the form showed.
 */
export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function lineTotal(quantity: number, unitPrice: number): number {
  return round2(quantity * unitPrice);
}

export function sum(values: number[]): number {
  return round2(values.reduce((a, b) => a + b, 0));
}

/** Advance amount from total and percent. */
export function advanceFromPercent(total: number, percent: number): number {
  return round2((total * percent) / 100);
}

/** Two amounts are equal to the cent. */
export function sameAmount(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.005;
}

/** Fixed 2-decimal string for DECIMAL columns. */
export const toDecimal = (v: number) => v.toFixed(2);

/**
 * Currencies an order can be in (same list as client/src/lib/money.ts). The first one is the default.
 * Amounts in different currencies are never added together: totals are always worked out per currency.
 */
export const CURRENCIES = ['INR', 'USD', 'EUR'] as const;

const SYMBOL: Record<string, string> = { INR: '₹', USD: '$', EUR: '€' };
/** "₹1,000.00" style text for messages. An unknown code prints as "XXX 1000.00". */
export const moneyText = (amount: number, currency: string) =>
  SYMBOL[currency] ? `${SYMBOL[currency]}${toDecimal(amount)}` : `${currency} ${toDecimal(amount)}`;
