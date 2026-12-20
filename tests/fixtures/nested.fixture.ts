// Not part of the suite. A C23 test runs this file through the evidence runner to see what gets recorded.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

describe('a suite', () => {
  test('C02 nested failing test', () => assert.equal(1, 2));
  test('C01 nested passing test', () => {});
  test('C03 nested skipped test', (t) => t.skip('not available'));
});

test('C04 test with a failing subtest', async (t) => {
  await t.test('inner', () => assert.equal(1, 2));
});

test('top-level passing test', () => {});
