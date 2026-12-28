import assert from 'node:assert/strict';
import test from 'node:test';
import monitor, { issue, shouldSend } from '../src/cloudflare/monitor.ts';
import { invoiceIds, monthly } from '../src/monthly-invoices.ts';
import type { Snapshot } from '../src/provider-costs.ts';

const id = '11111111-1111-4111-a111-111111111111';
const next = '22222222-2222-4222-a222-222222222222';
const pinned = new URL(`https://replicate.com/users/example/invoices/${id}`);
const now = Date.parse('2027-01-04');
const sample = {
  id: next,
  type: 'monthly-usage',
  status: 'DRAFT',
  started_on: '2027-01-02',
  items: [{ cost: '0.002' }, { cost: '0.000001' }],
  total_adjustments: '-0.002001',
  total_cost_before_adjustments: '0.002001',
  total_cost: '0',
};
test('monthly discovery accepts new IDs only from the same account', () => {
  const url = new URL(next, pinned).href;
  assert.deepEqual(
    invoiceIds(pinned, [url, pinned.href, `${url}?dup`, url.replace('example', 'other'), url.replace('replicate.com', 'example.net'), `${url}/other`]),
    [next, id],
  );
});
test('January totals and credits must balance, even for a zero balance', () => {
  const parse = (patch: object) => monthly(JSON.stringify({ invoice: { ...sample, ...patch } }), next, now);
  assert.deepEqual(parse({}), { start: '2027-01-02', final: false, checkedAt: now });
  for (const status of ['PAID', 'FINALIZED']) assert.equal(parse({ status }).final, true);
  for (const patch of [
    { id },
    { type: 'credit' },
    { total_cost: '0.000001' },
    { total_cost_before_adjustments: '0.002' },
    { started_on: '2027-01-40' },
    { status: 'unpaid' },
  ])
    assert.throws(() => parse(patch));
});
const health = { status: 'draft', checkedAt: now };
const costs: Snapshot = {
  checkedAt: now,
  unitMicros: 3000,
  records: Object.fromEntries(Array.from({ length: 5 }, (_, i) => [i, { cost: 3000, images: 1, archived: true }])),
};
test('monitor handles late schedules, failed checks and expiring sessions', () => {
  assert.equal(issue(now, health, costs), '');
  assert.match(issue(now, null, costs), /overdue/);
  assert.match(issue(now, health, null), /overdue/);
  assert.match(issue(now, { ...health, status: 'login-required' }, costs), /sign-in/);
  assert.match(issue(now, { ...health, expiresAt: now + 60000 }, costs), /expire/);
  assert.match(issue(now, { ...health, status: 'invalid-export' }, costs), /failed/);
  assert.equal(shouldSend({ reason: 'same', at: now }, 'same', now + 86400000), true);
});
test('an outage sends one warning and one recovery, without invoice or credential data', async () => {
  const map = new Map([
    ['cloud-v1', JSON.stringify(costs)],
    ['model-health', JSON.stringify({ ok: true, checkedAt: Date.now() })],
    ['invoice-health', JSON.stringify({ ...health, status: 'download-failed' })],
  ]);
  const subjects: string[] = [];
  const env = {
    ALERT_TO: 'owner@example.invalid',
    MAIL: {
      async send(m: { subject: string }) {
        subjects.push(m.subject);
        return { messageId: 'accepted' };
      },
    },
    VESUNA_COSTS: {
      async get(k: string) {
        return map.get(k) ?? null;
      },
      async put(k: string, v: string) {
        map.set(k, v);
      },
      async delete(k: string) {
        map.delete(k);
      },
    },
  };
  const run = () => monitor.scheduled({}, env);
  await run();
  await run();
  map.set('invoice-health', JSON.stringify({ ...health, checkedAt: Date.now() }));
  map.set('cloud-v1', JSON.stringify({ ...costs, checkedAt: Date.now() }));
  await run();
  await run();
  assert.deepEqual(subjects, ['Vesuna sync needs attention', 'Vesuna sync recovered']);
  map.set('model-health', JSON.stringify({ ok: false, checkedAt: Date.now() }));
  await run();
  await run();
  map.set('model-health', JSON.stringify({ ok: true, checkedAt: Date.now() }));
  await run();
  assert.deepEqual(subjects.slice(2), ['Vesuna sync needs attention', 'Vesuna sync recovered']);
});

test('monthly model breakdown sums repeated lines before credits', async () => {
  const { byModel } = await import('../src/monthly-invoices.ts');
  const raw = JSON.stringify({ invoice: { ...sample, items: sample.items.map((row) => ({ ...row, model: 'vendor/demo' })) } });
  const result = byModel(raw, next, now);
  assert.deepEqual(result.models, [{ model: 'vendor/demo', costNanoUSD: '2001000' }]);
  assert.equal(result.final, false);
});
test('draft deltas compare only validated snapshots from the same period', async () => {
  const { withChanges, byModel } = await import('../src/monthly-invoices.ts');
  const current = byModel(JSON.stringify({ invoice: sample }), next, now);
  const previous = { ...current, checkedAt: now - 3000, models: [{ model: 'old', costNanoUSD: '2001000' }] };
  const diff = withChanges(current, JSON.stringify(previous));
  assert.ok('changes' in diff);
  assert.deepEqual(diff.changes, [
    { model: 'unassigned', deltaNanoUSD: '2001000' },
    { model: 'old', deltaNanoUSD: '-2001000' },
  ]);
  for (const bad of [
    null,
    'oops',
    JSON.stringify({ ...previous, final: true }),
    JSON.stringify({ ...previous, start: '2026-01-01' }),
    JSON.stringify({ ...previous, beforeAdjustmentsNanoUSD: '0' }),
  ])
    assert.equal(withChanges(current, bad), current);
});

test('sub-micro token costs stay exact across a legacy draft and reject even a one-nanodollar imbalance', async () => {
  const { byModel, withChanges } = await import('../src/monthly-invoices.ts');
  const invoice = {
    ...sample,
    items: [...sample.items, { cost: '1.30E-6' }, { cost: '0.00000075' }],
    total_cost_before_adjustments: '0.00200305',
    total_adjustments: '-0.002003050000',
  };
  const current = byModel(JSON.stringify({ invoice }), next, now);
  assert.equal(current.beforeAdjustmentsNanoUSD, '2003050');
  const old = {
    source: current.source,
    start: current.start,
    checkedAt: now - 1000,
    final: false,
    beforeAdjustmentsMicros: '2001',
    models: [{ model: 'unassigned', costMicros: '2001' }],
  };
  const diff = withChanges(current, JSON.stringify(old));
  assert.ok('changes' in diff);
  assert.deepEqual(diff.changes, [{ model: 'unassigned', deltaNanoUSD: '2050' }]);
  for (const total_cost of ['0.000000001', '0.0000000001', 'bad'])
    assert.throws(() => byModel(JSON.stringify({ invoice: { ...invoice, total_cost } }), next, now));
});
