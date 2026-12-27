import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import PostalMime, { type Email } from 'postal-mime';
import { finalKey } from '../invoice-state.ts';
import { byModel, meters } from '../monthly-invoices.ts';
import { reduceInvoice } from '../replicate-invoice.ts';

interface Incoming {
  to: string;
  rawSize: number;
  raw: ReadableStream<Uint8Array>;
  setReject(reason: string): void;
  forward(address: string): Promise<void>;
}
interface Env {
  VESUNA_INVOICE_MAIL: { get(key: string): Promise<string | null>; put(key: string, value: string, opts: { expirationTtl: number }): Promise<void> };
  VESUNA_MODEL_USAGE?: Env['VESUNA_INVOICE_MAIL'];
  VESUNA_COSTS?: Env['VESUNA_INVOICE_MAIL'];
  ARCHIVE_KEY: string;
  OWNER: string;
  MAIL: { send(m: { from: string; to: string; subject: string; text: string }): Promise<unknown> };
}

// Cloudflare prepends its own field. Ignore all later results, including those copied by Gmail.
export function aligned(email: Email, mx: string, requireSignature = false) {
  const field = email.headers.find((h) => h.key === 'authentication-results')?.value;
  if (!field || field.length > 16384) return false;
  let plain = '',
    depth = 0,
    quoted = false;
  for (let n = 0; n < field.length; n++) {
    const c = field[n];
    if (c === '\\' && (quoted || depth)) {
      n++;
      continue;
    }
    if (c === '"' && !depth) {
      quoted = !quoted;
      plain += ' ';
      continue;
    }
    if (quoted) continue;
    if (c === '(') {
      depth++;
      plain += ' ';
      continue;
    }
    if (c === ')') {
      if (--depth < 0) return false;
      continue;
    }
    if (!depth) plain += c;
  }
  if (depth || quoted) return false;
  const [host, ...methods] = plain
    .toLowerCase()
    .split(';')
    .map((s) => s.trim());
  if (requireSignature && !methods.some((m) => /^dkim\s*=\s*pass\s+/.test(m) && /(?:^|\s)header\.d=replicate\.com(?:\s|$)/.test(m))) return false;
  const dmarc = methods.filter((m) => /^dmarc\s*=/.test(m));
  return host === mx && dmarc.length === 1 && /^dmarc\s*=\s*pass(?:\s|$)/.test(dmarc[0] ?? '') && email.headers.filter((h) => h.key === 'from').length === 1;
}

export function invoiceFile(mail: Email, owner: string) {
  if (
    mail.from?.address?.toLowerCase() !== 'invoice+statements@replicate.com' ||
    !mail.to?.some((a) => a.address?.toLowerCase() === owner.toLowerCase()) ||
    !/^New invoice from Replicate, LLC\s+#[\w-]+$/i.test(mail.subject?.trim() ?? '')
  )
    return;
  const files = mail.attachments.filter((a) => a.mimeType === 'application/pdf');
  const file = files[0];
  if (!file || files.length !== 1 || typeof file.content === 'string') throw Error('Expected a PDF invoice');
  const pdf = Buffer.from(new Uint8Array(file.content));
  if (pdf.length > 4 * 1024 * 1024 || pdf.subarray(0, 5).toString() !== '%PDF-' || !pdf.subarray(-1024).includes('%%EOF')) throw Error('Invalid PDF');
  const kind = /one-time credit purchase/i.test(mail.text ?? '') ? 'credit' : 'invoice';
  return { pdf, key: `${kind}:${createHash('sha256').update(pdf).digest('hex')}` };
}

export function encryptFile(pdf: Buffer, key: string, secret: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(secret, 'base64'), nonce);
  cipher.setAAD(Buffer.from(key));
  const body = Buffer.concat([cipher.update(pdf), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64');
}

async function acceptUsage(mail: Email, env: Env) {
  const files = mail.attachments.filter((a) => a.mimeType === 'application/json' || a.filename?.toLowerCase().endsWith('.json'));
  if (!files.length) return false;
  const file = files[0];
  if (
    !env.VESUNA_MODEL_USAGE ||
    !env.VESUNA_COSTS ||
    !aligned(mail, 'mx.cloudflare.net', true) ||
    mail.to?.length !== 1 ||
    mail.to[0]?.address?.toLowerCase() !== env.OWNER.toLowerCase() ||
    !/^New invoice from Replicate, LLC\s+#[\w-]+$/i.test(mail.subject?.trim() ?? '') ||
    !file ||
    files.length !== 1 ||
    typeof file.content === 'string' ||
    /one-time credit purchase/i.test(mail.text ?? '')
  )
    throw Error('Untrusted usage mail');
  const bytes = Buffer.from(new Uint8Array(file.content));
  if (bytes.length > 4000000) throw Error('Oversize export');
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const invoice = JSON.parse(raw)?.invoice;
  const now = Date.now();
  const snapshot = meters(raw, invoice?.id, now);
  if (!snapshot.final || snapshot.unsupported.length || !snapshot.lines.length) throw Error('Missing final usage');
  const start = snapshot.start;
  const slot = 'mail-final:' + start;
  const store = env.VESUNA_MODEL_USAGE;
  const identity = await store.get('invoice-identity:' + start);
  if ((identity && identity !== snapshot.invoiceId) || (!identity && start !== '2026-12-02')) throw Error('Unknown billing period');
  const report = byModel(raw, snapshot.invoiceId, now);
  const prior = await store.get('invoice:' + start + ':final');
  if (prior) {
    const known = JSON.parse(prior);
    if (known.beforeAdjustmentsNanoUSD !== report.beforeAdjustmentsNanoUSD || JSON.stringify(known.models) !== JSON.stringify(report.models))
      throw Error('Conflicting final');
  }
  const rate = start === '2026-12-02' ? reduceInvoice(raw, now) : null;
  const opts = { expirationTtl: 365 * 86400 };
  const archive = 'usage:' + createHash('sha256').update(bytes).digest('hex');
  if (await env.VESUNA_INVOICE_MAIL.get(archive)) return true;
  const existing = JSON.parse((await store.get(slot)) ?? 'null');
  if (existing && JSON.stringify(existing.lines) !== JSON.stringify(snapshot.lines)) throw Error('Conflicting usage');
  if (rate) {
    const known = JSON.parse((await env.VESUNA_COSTS.get(finalKey)) ?? 'null');
    if (known && known.unit !== rate.unit) throw Error('Conflicting price');
    if (!known) await env.VESUNA_COSTS.put(finalKey, JSON.stringify(rate), opts);
  }
  if (!prior) await store.put('invoice:' + start + ':final', JSON.stringify(report), opts);
  if (!existing) {
    const evidence = JSON.stringify({ ...snapshot, source: 'invoice-mail' });
    await store.put('meters:' + start + ':' + now, evidence, opts);
    await store.put(slot, evidence, opts);
  }
  await env.VESUNA_INVOICE_MAIL.put(archive, encryptFile(bytes, archive, env.ARCHIVE_KEY), opts);
  await env.VESUNA_INVOICE_MAIL.put('last-mail', JSON.stringify({ at: now, source: 'usage-json' }), opts);
  return true;
}

export default {
  async email(message: Incoming, env: Env) {
    const reject = () => message.setReject('Only authenticated invoice mail is accepted');
    if (message.rawSize > 7 * 1024 * 1024) return reject();
    const mail = await PostalMime.parse(message.raw, { maxNestingDepth: 12, maxHeadersSize: 65536, maxPartCount: 40 });
    if (!aligned(mail, 'mx.cloudflare.net')) return reject();
    const sender = mail.from?.address?.toLowerCase() ?? '';
    if (/^(?:forwarding-noreply|mail-noreply|gmail-noreply)@google\.com$/.test(sender)) {
      await message.forward(env.OWNER);
      return;
    }
    if (sender !== 'invoice+statements@replicate.com') return reject();
    const kv = env.VESUNA_INVOICE_MAIL;
    try {
      if (await acceptUsage(mail, env)) return;
      const file = invoiceFile(mail, env.OWNER);
      if (!file) throw Error('Unexpected invoice format');
      if (await kv.get(file.key)) return;
      await kv.put(file.key, encryptFile(file.pdf, file.key, env.ARCHIVE_KEY), { expirationTtl: 365 * 86400 });
      await kv.put('last-mail', JSON.stringify({ at: Date.now(), source: 'email' }), { expirationTtl: 365 * 86400 });
    } catch {
      if (!(await kv.get('alert'))) {
        await env.MAIL.send({
          from: 'sync@alerts.vesuna.app',
          to: env.OWNER,
          subject: 'Vesuna invoice email needs review',
          text: 'The invoice archive could not process a Replicate email. Check the original message in Gmail. Public usage reports are unchanged.',
        });
        await kv.put('alert', 'sent', { expirationTtl: 86400 });
      }
      throw Error('Invoice mail processing failed');
    }
  },
};
