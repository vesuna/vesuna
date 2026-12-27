import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import worker from '../src/cloudflare/invoice-mail.ts';

function mailbox() {
  const db = new Map<string, string>();
  let rejected = 0,
    warnings = 0;
  const env = {
    OWNER: 'owner@example.org',
    ARCHIVE_KEY: randomBytes(32).toString('base64'),
    VESUNA_INVOICE_MAIL: {
      async get(k: string) {
        return db.get(k) ?? null;
      },
      async put(k: string, v: string) {
        db.set(k, v);
      },
    },
    MAIL: {
      async send() {
        warnings++;
      },
    },
  };
  const send = async (auth = 'mx.cloudflare.net; dmarc=pass', pdf = '%PDF-1.5\ntest\n%%EOF', recipient = env.OWNER) => {
    const raw = [
      `Authentication-Results: ${auth}`,
      'Authentication-Results: mx.cloudflare.net; dmarc=pass',
      'From: invoice+statements@replicate.com',
      `To: ${recipient}`,
      'Subject: New invoice from Replicate, LLC #TEST-001',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary=invoice',
      '',
      '--invoice',
      'Content-Type: text/plain',
      '',
      'One-time credit purchase',
      '--invoice',
      'Content-Type: application/pdf',
      'Content-Disposition: attachment; filename="invoice.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(pdf).toString('base64'),
      '--invoice--',
      '',
    ].join('\r\n');
    await worker.email(
      {
        to: 'mailbox@example.org',
        rawSize: raw.length,
        raw: new Response(raw).body!,
        setReject() {
          rejected++;
        },
        async forward() {
          assert.fail('unexpected forward');
        },
      },
      env,
    );
  };
  return { db, send, counts: () => [rejected, warnings] };
}
test('invoice mail stores a single encrypted PDF for repeated deliveries', async () => {
  const m = mailbox();
  await m.send();
  await m.send();
  const files = [...m.db.keys()].filter((k) => k.startsWith('credit:'));
  assert.equal(files.length, 1);
  assert.equal(Buffer.from(m.db.get(files[0]!)!, 'base64').includes('%PDF'), false);
  assert.deepEqual(m.counts(), [0, 0]);
});
test('a later authentication field or quoted pass cannot rescue unauthenticated mail', async () => {
  const m = mailbox();
  for (const auth of [
    'mx.example.org; dmarc=pass',
    'mx.cloudflare.net; dmarc=fail (ignored; dmarc=pass)',
    'mx.cloudflare.net; dkim=pass reason=";dmarc=pass"',
    'mx.cloudflare.net; dmarc=pass; dmarc=fail',
  ])
    await m.send(auth);
  assert.equal(m.db.size, 0);
  assert.deepEqual(m.counts(), [4, 0]);
});
test('invalid PDFs and mismatched recipients are never archived and warnings are throttled', async () => {
  const m = mailbox();
  await assert.rejects(m.send(undefined, 'broken'));
  await assert.rejects(m.send(undefined, undefined, 'other@example.org'));
  assert.deepEqual([...m.db.keys()], ['alert']);
  assert.deepEqual(m.counts(), [0, 1]);
});

test('only a signed, balanced, account-bound final export can supply monthly meter evidence', async () => {
  const id = '00000000-0000-0000-0000-000000000011';
  const key = '2025-09-01';
  const db = new Map<string, string>();
  const store = {
    async get(k: string) {
      return db.get(k) ?? null;
    },
    async put(k: string, v: string) {
      db.set(k, v);
    },
  };
  const env = {
    OWNER: 'owner@example.org',
    ARCHIVE_KEY: randomBytes(32).toString('base64'),
    VESUNA_INVOICE_MAIL: store,
    VESUNA_MODEL_USAGE: store,
    VESUNA_COSTS: store,
    MAIL: {
      async send() {
        return {};
      },
    },
  };
  const send = async (patch: object = {}, dkim = 'dkim=pass header.d=replicate.com') => {
    const invoice = {
      id,
      started_on: key,
      status: 'PAID',
      type: 'monthly-usage',
      total_cost_before_adjustments: '0.1',
      total_adjustments: '-0.10',
      total_cost: '0',
      items: [
        {
          type: 'video_output_duration_seconds',
          model: 'xai/grok-imagine-video',
          label: 'grok-imagine-video-480p',
          mode: 'predict',
          instance_tenancy: 'shared',
          unit: 'second',
          quantity: '2',
          unit_cost: '0.05',
          cost: '0.1',
        },
      ],
      ...patch,
    };
    const raw = [
      'Authentication-Results: mx.cloudflare.net; dmarc=pass; ' + dkim,
      'From: invoice+statements@replicate.com',
      'To: owner@example.org',
      'Subject: New invoice from Replicate, LLC #TEST-001',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary=invoice',
      '',
      '--invoice',
      'Content-Type: application/json',
      'Content-Disposition: attachment; filename="invoice.json"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(JSON.stringify({ invoice })).toString('base64'),
      '--invoice--',
      '',
    ].join('\r\n');
    await worker.email(
      {
        to: 'mailbox@example.org',
        rawSize: raw.length,
        raw: new Response(raw).body!,
        setReject() {
          throw Error('rejected');
        },
        async forward() {
          assert.fail('unexpected forwarding');
        },
      },
      env,
    );
  };
  await assert.rejects(send());
  db.set('invoice-identity:' + key, id);
  for (const auth of [
    'dkim=fail header.d=replicate.com',
    'dkim=pass header.d=replicate.com.example',
    'dkim=pass (header.d=replicate.com) header.d=example.org',
  ])
    await assert.rejects(send({}, auth));
  for (const patch of [{ status: 'DRAFT' }, { total_cost: '1' }, { items: [] }, { id: '00000000-0000-0000-0000-000000000099' }])
    await assert.rejects(send(patch));
  assert.equal(db.has('mail-final:' + key), false);
  await send();
  await send();
  assert.equal(JSON.parse(db.get('mail-final:' + key)!).source, 'invoice-mail');
  assert.equal([...db.keys()].filter((k) => k.startsWith('meters:')).length, 1);
  assert.equal([...db.keys()].filter((k) => k.startsWith('usage:')).length, 1);
});
