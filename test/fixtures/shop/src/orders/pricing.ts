import type { Order } from "./order.js";

/**
 * Not a line of code, and neither is the next one.
 * @ai keep="No note for VAT: a blank line follows"
 */

export const VAT = 0.19;

export function calculateTotal(order: Order): number {
  let total = 0;
  for (const line of order.lines) {
    if (line.amount > 0 && line.price > 0) total += line.amount * line.price;
  }
  return withVat(total);
}

// Two ways to call it, one function.
/** @deprecated Use Intl.NumberFormat. */
export function format(amount: number): string;
export function format(amount: number, currency: string): string;
export function format(amount: number, currency = "EUR"): string {
  // FIXME(sales) rounding of half cents
  return `${amount.toFixed(2)} ${currency}`;
}

const withVat = (net: number /* without tax */): number => net * (1 + VAT);
