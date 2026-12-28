import assert from 'node:assert/strict';
import test from 'node:test';
import { type Capture, reconcileCaptures, reconcileMeters } from '../src/meter-reconciliation.ts';
import type { ModelStore } from '../src/model-usage.ts';
import { grok, luna, meters } from '../src/monthly-invoices.ts';

const start = '2026-12-02',
  invoiceId = '00000000-0000-0000-0000-000000000001';
const t = Date.parse('2026-12-27T19:00Z');
function snapshot(time: number, incoming: number, outgoing: number, seconds: number) {
  const items = [
    { model: luna, type: 'token_input_count', unit: 'token', unit_cost: '0.000001', quantity: String(incoming), cost: (incoming * 0.000001).toFixed(9) },
    { model: luna, type: 'token_output_count', unit: 'token', unit_cost: '0.000006', quantity: String(outgoing), cost: (outgoing * 0.000006).toFixed(9) },
    ...(seconds
      ? [
          {
            model: grok,
            type: 'video_output_duration_seconds',
            unit: 'second',
            label: 'Output video duration (seconds): grok-imagine-video-480p',
            unit_cost: '0.05',
            quantity: String(seconds),
            cost: (seconds * 0.05).toFixed(9),
          },
        ]
      : []),
  ].map((r) => ({ ...r, mode: 'predict', instance_tenancy: 'shared' }));
  const total = items.reduce((sum, r) => sum + Number(r.cost), 0).toFixed(9);
  const invoice = {
    id: invoiceId,
    type: 'monthly-usage',
    started_on: start,
    status: 'DRAFT',
    items,
    total_cost: total,
    total_cost_before_adjustments: total,
    total_adjustments: '0',
  };
  return meters(JSON.stringify({ invoice }), invoiceId, time);
}
const before = snapshot(t, 20, 20, 0),
  after = snapshot(t + 90000, 33, 25, 2);
const capture: Capture = {
  createdAt: t + 1000,
  receivedAt: t + 34000,
  facts: { model: grok, resolution: '480p', measures: { video_output_duration_seconds: 1.042 } },
  estimatedNanoUSD: 52100000,
};
const language: Capture = { ...capture, estimatedNanoUSD: null, facts: { model: luna } };
const row = {
  model: grok,
  id: 'runabc123',
  created_at: new Date(t + 1000).toISOString(),
  completed_at: new Date(t + 33000).toISOString(),
  status: 'succeeded',
};
test('meter changes separate billed video seconds and language token counts from raw estimates', () => {
  const video = reconcileMeters(before, after, row.id, capture, [row])!;
  assert.equal(video.costNano, '100000000');
  assert.equal(video.estimatedNano, 52100000);
  const text = reconcileMeters(before, after, row.id, language, [{ ...row, model: luna }])!;
  assert.equal(text.costNano, '43000');
  assert.deepEqual(
    text.items.map((i) => i.quantity),
    [13, 5],
  );
});
test('mixed runs, mismatched units, invalid rates, missing counters and unrelated invoices cannot be attributed', () => {
  for (const rows of [[], [row, { ...row, id: 'other' }], [{ ...row, status: 'failed' }], [{ ...row, id: 'other' }]])
    assert.equal(reconcileMeters(before, after, row.id, capture, rows), undefined);
  for (const b of [
    { ...after, invoiceId: 'wrong' },
    { ...after, unsupported: [grok] },
    snapshot(t + 90000, 33, 25, 1),
    { ...after, lines: after.lines.map((i) => ({ ...i, costNano: '1' })) },
  ])
    assert.equal(reconcileMeters(before, b, row.id, capture, [row]), undefined);
  const text = [{ ...row, model: luna }];
  assert.equal(reconcileMeters(before, snapshot(t + 90000, 20, 25, 2), row.id, language, text), undefined);
  assert.equal(reconcileMeters(before, after, row.id, { ...language, facts: { model: luna, input: 12 } }, text), undefined);
});
test('reconciliation reuses the original evidence, demotes revisions and keeps final model attribution distinct', async () => {
  const db = new Map<string, string>();
  const put = (s: typeof before) => db.set('meters:' + start + ':' + s.checkedAt, JSON.stringify(s));
  put(before);
  put(after);
  db.set('capture:2026-12:' + row.id, JSON.stringify(capture));
  const kv: ModelStore = {
    async get(k) {
      return db.get(k) ?? null;
    },
    async put(k, v) {
      db.set(k, v);
    },
    async list({ prefix }) {
      return { keys: [...db.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name, metadata: capture })), list_complete: true };
    },
  };
  let calls = 0;
  const run = async (now = t + 200000) => {
    await reconcileCaptures(kv, 'private-test-token', now, async (url, opts) => {
      calls++;
      assert.equal(new URL(String(url)).origin, 'https://api.replicate.com');
      assert.equal(opts?.redirect, 'manual');
      return Response.json({
        results: [
          {
            ...row,
            metrics: { resolution_target: '480p', video_output_duration_seconds: 1.042 },
            input: { prompt: 'sensitive-example' },
            output: 'sensitive-example',
          },
        ],
      });
    });
    return JSON.parse(db.get('reconciliation')!).results[0];
  };
  assert.equal((await run()).status, 'draft');
  const other = { model: grok, metric: '720p', quantity: 70, unitNano: '70000000', costNano: '4900000000' };
  put({ ...before, lines: [...before.lines, other] });
  put({ ...after, lines: [...after.lines, other] });
  const later = { ...after, checkedAt: t + 110000 };
  put({ ...later, lines: [...later.lines, { ...other, quantity: 76, costNano: '5320000000' }] });
  const unchanged = await run();
  assert.equal(unchanged.status, 'draft');
  assert.equal(unchanged.evidence.costNano, '100000000');
  assert.equal(unchanged.repeatedAt, later.checkedAt);
  put({ ...later, lines: [...later.lines, { ...other, quantity: 69, costNano: '4830000000' }] });
  assert.equal((await run()).status, 'review');
  put(after);
  put(before);
  db.delete('meters:' + start + ':' + later.checkedAt);
  put(snapshot(t + 120000, 33, 25, 3));
  assert.equal((await run()).status, 'review');
  put({ ...after, checkedAt: t + 150000, final: true });
  assert.equal((await run()).status, 'final');
  assert.equal(calls, 1);
  db.delete('meters:' + start + ':' + (t + 150000));
  db.delete('meters:' + start + ':' + (t + 120000));
  const stale = await run(t + 3 * 3600000);
  assert.equal(stale.status, 'awaiting-invoice');
  assert.equal(stale.apiAt, t + 3 * 3600000);
  assert.equal(calls, 2);
  const final = { ...after, source: 'invoice-mail', checkedAt: t + 4 * 3600000, final: true };
  db.set('mail-final:' + start, JSON.stringify(final));
  const byMail = await run(t + 5 * 3600000);
  assert.equal(byMail.status, 'final');
  assert.equal(byMail.source, 'invoice-mail');
  assert.equal(byMail.repeatedAt, final.checkedAt);
  assert.equal(byMail.evidence.apiMeasuresMatched, true);
  assert.doesNotMatch(JSON.stringify([...db]), /sensitive-example/);
  db.set('mail-final:' + start, JSON.stringify({ ...final, invoiceId: 'other' }));
  assert.equal((await run(t + 5 * 3600000)).status, 'review');
  assert.doesNotMatch(db.get('reconciliation')!, /private-test-token/);
});
test('API measurements can veto allocation but cannot turn a draft into a final charge', () => {
  const live = { ...row, facts: capture.facts };
  assert.equal(reconcileMeters(before, after, row.id, capture, [live])?.apiMeasuresMatched, true);
  for (const facts of [
    { model: grok, resolution: '720p' },
    { model: grok, measures: { video_output_duration_seconds: 1.2 } },
  ])
    assert.equal(reconcileMeters(before, after, row.id, capture, [{ ...row, facts }]), undefined);
  const text = { ...row, model: luna };
  assert.equal(reconcileMeters(before, after, row.id, language, [text])?.apiMeasuresMatched, false);
  for (const input of [12, 13]) {
    const proof = reconcileMeters(before, after, row.id, language, [{ ...text, facts: { model: luna, input, output: 5 } }]);
    if (input === 12) assert.equal(proof, undefined);
    else {
      assert.equal(proof?.apiMeasuresMatched, true);
      assert.equal(proof?.final, false);
    }
  }
});
