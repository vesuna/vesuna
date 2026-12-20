import { invalid } from './errors.ts';

export const CURRENCY = 'USD';
export const MICROS_PER_USD = 1_000_000n;

// One billion dollars. Far below the bigint column ceiling, so sums of valid amounts cannot overflow it.
export const MAX_MICROS = 1_000_000_000_000_000n;

const USD_PATTERN = /^(\d{1,12})(?:\.(\d+))?$/;
const MICROS_PATTERN = /^\d{1,18}$/;

function bounded(micros: bigint): bigint {
  if (micros > MAX_MICROS) throw invalid('amount_overflow', 'Amount is above the supported maximum.');
  return micros;
}

function split(input: string): { whole: bigint; fraction: string } {
  const match = typeof input === 'string' ? USD_PATTERN.exec(input.trim()) : null;
  if (!match) throw invalid('amount_malformed', 'Amount must be a non-negative decimal number.');
  return { whole: BigInt(match[1]!), fraction: match[2] ?? '' };
}

/** Exact parse. More than six decimals is rejected, never rounded, so a typed cap is not raised silently. */
export function parseUsd(input: string): bigint {
  const { whole, fraction } = split(input);
  if (fraction.length > 6) throw invalid('amount_precision', 'Amount has more than six decimal places.');
  return bounded(whole * MICROS_PER_USD + BigInt(fraction.padEnd(6, '0') || '0'));
}

/** For provider tariffs only: any fraction of a microdollar rounds up, so a maximum never understates the cost. */
export function ceilUsdToMicros(input: string): bigint {
  const { whole, fraction } = split(input);
  const kept = BigInt(fraction.slice(0, 6).padEnd(6, '0') || '0');
  const remainder = /[1-9]/.test(fraction.slice(6)) ? 1n : 0n;
  return bounded(whole * MICROS_PER_USD + kept + remainder);
}

/** Same upward rounding for an estimate already expressed in microdollars, such as "70000.1". */
export function ceilMicros(input: string): bigint {
  const match = typeof input === 'string' ? /^(\d{1,18})(?:\.(\d+))?$/.exec(input.trim()) : null;
  if (!match) throw invalid('amount_malformed', 'Estimate must be a non-negative decimal number.');
  const remainder = /[1-9]/.test(match[2] ?? '') ? 1n : 0n;
  return bounded(BigInt(match[1]!) + remainder);
}

/** Transport form: integer microdollars as a decimal string. */
export function parseMicros(input: string): bigint {
  if (typeof input !== 'string' || !MICROS_PATTERN.test(input)) {
    throw invalid('amount_malformed', 'Microdollar amount must be an unsigned integer string.');
  }
  return bounded(BigInt(input));
}

export function assertAmount(micros: unknown, { allowZero }: { allowZero: boolean }): bigint {
  if (typeof micros !== 'bigint') throw invalid('amount_malformed', 'Amount must be integer microdollars.');
  if (micros < 0n || (!allowZero && micros === 0n)) throw invalid('amount_range', 'Amount is out of range.');
  return bounded(micros);
}

export function assertCurrency(currency: string): void {
  if (currency !== CURRENCY) throw invalid('currency_unsupported', `Only ${CURRENCY} is supported.`);
}

/** Two decimals at least, up to six when a sub-cent amount needs them. */
export function formatUsd(micros: bigint): string {
  const sign = micros < 0n ? '-' : '';
  const abs = micros < 0n ? -micros : micros;
  const whole = abs / MICROS_PER_USD;
  let fraction = (abs % MICROS_PER_USD).toString().padStart(6, '0');
  while (fraction.length > 2 && fraction.endsWith('0')) fraction = fraction.slice(0, -1);
  return `${sign}$${whole}.${fraction}`;
}
