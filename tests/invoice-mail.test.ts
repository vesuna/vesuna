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
