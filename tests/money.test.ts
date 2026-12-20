import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LedgerError } from '../src/core/errors.ts';
import { assertCurrency, ceilMicros, ceilUsdToMicros, formatUsd, MAX_MICROS, parseMicros, parseUsd } from '../src/core/money.ts';

const rejects = (fn: () => unknown, reason: string) =>
  assert.throws(fn, (error) => error instanceof LedgerError && error.kind === 'validation' && error.reason === reason);

test('parseUsd is exact to six decimals', () => {
  assert.equal(parseUsd('0.50'), 500_000n);
  assert.equal(parseUsd('0.5'), 500_000n);
  assert.equal(parseUsd('1'), 1_000_000n);
  assert.equal(parseUsd('0.000001'), 1n);
  assert.equal(parseUsd('0'), 0n);
});

test('parseUsd rejects what it cannot represent instead of rounding', () => {
  rejects(() => parseUsd('0.0000001'), 'amount_precision');
  for (const bad of ['-0.50', '', ' ', 'abc', '1e3', '0x10', 'NaN', 'Infinity', '1,00', '.5', '+1', '1.']) {
    rejects(() => parseUsd(bad), 'amount_malformed');
  }
  rejects(() => parseUsd('1000000001'), 'amount_overflow');
  rejects(() => parseUsd('9999999999999'), 'amount_malformed');
});

test('C05 a fractional tariff estimate rounds up to the next microdollar', () => {
  assert.equal(ceilMicros('70000.1'), 70_001n);
  assert.equal(ceilMicros('70000.0'), 70_000n);
  assert.equal(ceilMicros('70000'), 70_000n);
  assert.equal(ceilUsdToMicros('0.0700001'), 70_001n);
  assert.equal(ceilUsdToMicros('0.07'), 70_000n);
  assert.equal(ceilUsdToMicros('0.0000000001'), 1n);
});

test('transport amounts are unsigned integer strings within bounds', () => {
  assert.equal(parseMicros('500000'), 500_000n);
  for (const bad of ['-1', '1.5', '', '1e6', '12345678901234567890']) rejects(() => parseMicros(bad), 'amount_malformed');
  rejects(() => parseMicros((MAX_MICROS + 1n).toString()), 'amount_overflow');
});

test('only USD is accepted', () => {
  assertCurrency('USD');
  for (const bad of ['EUR', 'usd', '']) rejects(() => assertCurrency(bad), 'currency_unsupported');
});

test('formatUsd keeps sub-cent precision and shows a deficit', () => {
  assert.equal(formatUsd(430_000n), '$0.43');
  assert.equal(formatUsd(0n), '$0.00');
  assert.equal(formatUsd(70_001n), '$0.070001');
  assert.equal(formatUsd(1_500_000n), '$1.50');
  assert.equal(formatUsd(-30_000n), '-$0.03');
});
