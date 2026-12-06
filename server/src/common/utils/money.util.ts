import { Decimal } from 'decimal.js';

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export function toDecimal(value: Decimal.Value): Decimal {
  return new Decimal(value);
}

export function formatFixedDecimal(value: Decimal.Value, scale = 2): string {
  return new Decimal(value).toFixed(scale);
}
