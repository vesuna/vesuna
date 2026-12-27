import assert from 'node:assert/strict';
import test from 'node:test';
import { selectInvoice } from '../src/invoice-state.ts';
import { reduceInvoice } from '../src/replicate-invoice.ts';

test('a later draft cannot reset the final invoice, including after a rate correction', () => {
  const draft = { draft: true, unit: 3000, downloadedAt: 500 };
  const final = { draft: false, unit: 3500, downloadedAt: 300 };
  assert.equal(selectInvoice(draft, null), draft);
  assert.equal(selectInvoice(draft, final), final);
  assert.equal(selectInvoice(null, final), final);
  assert.equal(selectInvoice(null, null), undefined);
  assert.equal(selectInvoice(draft, draft), undefined);
  assert.equal(selectInvoice(draft, { ...final, unit: -1 }), undefined);
});
test('unrelated monthly exports never publish a rate', () => {
  assert.throws(
    () => reduceInvoice(JSON.stringify({ invoice: { id: 'different', started_on: '2026-12-02', type: 'monthly-usage', status: 'PAID' } }), Date.now()),
    /Unexpected/,
  );
});
