import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import PostalMime, { type Email } from 'postal-mime';

interface Incoming {
  to: string;
  rawSize: number;
  raw: ReadableStream<Uint8Array>;
  setReject(reason: string): void;
  forward(address: string): Promise<void>;
}
interface Env {
  VESUNA_INVOICE_MAIL: { get(key: string): Promise<string | null>; put(key: string, value: string, opts: { expirationTtl: number }): Promise<void> };
  ARCHIVE_KEY: string;
  OWNER: string;
  MAIL: { send(m: { from: string; to: string; subject: string; text: string }): Promise<unknown> };
}

// Cloudflare prepends its own field. Ignore all later results, including those copied by Gmail.
export function aligned(email: Email, mx: string) {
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
