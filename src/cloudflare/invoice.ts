import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { type BrowserWorker, launch } from '@cloudflare/playwright';
import type { BrowserContext, Page } from 'playwright-core';
import { draftKey, finalKey } from '../invoice-state.ts';
import { byModel, invoiceIds, meters, monthly, withChanges } from '../monthly-invoices.ts';
import { reduceInvoice } from '../replicate-invoice.ts';
import { downloadInvoice } from './invoice-export.ts';

type Store = {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl: number }): Promise<void>;
  delete(key: string): Promise<void>;
};
interface Env {
  BROWSER: BrowserWorker;
  VESUNA_COSTS: Store;
  VESUNA_INVOICE_PRIVATE: Store;
  LOGIN_KEY: string;
  BILLING_PAGE: string;
  VESUNA_MODEL_USAGE: Store;
}

type State = Awaited<ReturnType<BrowserContext['storageState']>>;

function seal(state: State | string, key: string, purpose = '') {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), nonce);
  if (purpose) cipher.setAAD(Buffer.from(purpose));
  const data = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(state))), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64');
}
function open<T>(raw: string, key: string, purpose = ''): T {
  const data = Buffer.from(raw, 'base64');
  const cipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64'), data.subarray(0, 12));
  if (purpose) cipher.setAAD(Buffer.from(purpose));
  cipher.setAuthTag(data.subarray(12, 28));
  return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString());
}

async function check(env: Env, setup: boolean, saved: string | null) {
  const store = env.VESUNA_INVOICE_PRIVATE;
  const target = new URL(env.BILLING_PAGE);
  if (target.origin !== 'https://replicate.com' || !/^\/users\/[\w-]+\/invoices\/[a-f0-9-]+$/.test(target.pathname)) throw Error('Invalid billing address');
  const browser = await launch(env.BROWSER, { recording: false, keep_alive: setup ? 600000 : 60000 });
  try {
    const context: BrowserContext = await browser.newContext({ storageState: saved && !setup ? open<State>(saved, env.LOGIN_KEY) : undefined });
    const page: Page = await context.newPage();
    if (setup) {
      await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
      const ready = page.getByRole('button', { name: 'Download JSON', exact: true });

      await store.put('status', 'waiting-for-login');
      if (new URL(page.url()).pathname === '/signin') {
        await page
          .getByText('Sign in with GitHub', { exact: true })
          .click({ timeout: 6000 })
          .catch(() => undefined);
      }
      page.on('framenavigated', (frame) => {
        if (frame === page.mainFrame() && /^https:\/\/replicate\.com\/(home)?(\?.*)?$/.test(frame.url())) {
          void page.goto(target.href, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
        }
      });
      try {
        await ready.waitFor({ timeout: 540000 });
      } catch {
        return 'login-required';
      }
      if (new URL(page.url()).origin !== target.origin || new URL(page.url()).pathname !== target.pathname) return 'wrong-invoice';
    }
    const anchor = target.pathname.split('/').pop()!;
    const save = async () => {
      const cookies = (await context.cookies(target.href)).filter((c) => c.domain === 'replicate.com' || c.domain === '.replicate.com');
      if (!cookies.length) throw Error('Missing session');
      const encrypted = seal({ cookies, origins: [] }, env.LOGIN_KEY);
      open<State>(encrypted, env.LOGIN_KEY);
      await store.put('state', encrypted, { expirationTtl: 7 * 86400 });
      const session = cookies.find((c) => /^(sessionid|session|_replicate_session)$/i.test(c.name));
      return session && session.expires > 0 ? session.expires * 1000 : undefined;
    };
    if (setup) await save();
    await page.goto('https://replicate.com/account/billing', { waitUntil: 'load', timeout: 30000 });
    if (new URL(page.url()).pathname === '/signin') return 'login-required';
    if (new URL(page.url()).origin !== target.origin) return 'wrong-invoice';
    await page
      .locator('a[href*="/invoices/"]')
      .first()
      .waitFor({ timeout: 10000 })
      .catch(() => undefined);
    const links = await page.evaluate(() => Array.from(document.links, (a) => a.href));
    const ids = invoiceIds(target, links);
    if (!ids.length) return 'discovery-failed';

    const known: Record<string, ReturnType<typeof monthly>> = JSON.parse((await store.get('periods')) ?? '{}');
    const candidates = [...new Set([anchor, ...ids, ...Object.keys(known)])]
      .filter((id) => !known[id]?.final)
      .sort((a, b) => (known[a]?.checkedAt ?? 0) - (known[b]?.checkedAt ?? 0));
    let downloaded = 0;
    for (const id of candidates) {
      if (known[id]?.final) continue;
      if (downloaded >= 6) break;
      const url = new URL(id, target);
      if (invoiceIds(target, [url.href])[0] !== id) return 'wrong-invoice';
      await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
      if (new URL(page.url()).pathname === '/signin') return 'login-required';
      if (page.url() !== url.href) return 'wrong-invoice';
      let raw: string;
      try {
        raw = await downloadInvoice(page);
      } catch {
        return 'download-failed';
      }
      let meta: ReturnType<typeof monthly>;
      try {
        meta = monthly(raw, id, Date.now());
      } catch (err) {
        const reason =
          err instanceof Error && ['Invalid amount', 'Excess precision', 'Inconsistent invoice totals', 'Unexpected invoice state'].includes(err.message)
            ? err.message
            : 'Invalid structure';
        await store.put('validation-error', JSON.stringify({ reason, checkedAt: Date.now() }), { expirationTtl: 86400 });
        return 'invalid-export';
      }
      if (known[id] && known[id]?.start !== meta.start) return 'wrong-period';
      if (meta.start >= '2026-12-02') {
        const key = `monthly:${meta.start}:${id}${meta.final ? ':final' : ':draft'}`;
        const meterStore = env.VESUNA_MODEL_USAGE;
        await meterStore.put('invoice-identity:' + meta.start, id, { expirationTtl: 365 * 86400 });
        const archive = seal(raw, env.LOGIN_KEY, key);
        if (open<string>(archive, env.LOGIN_KEY, key) !== raw) throw Error('Archive verification failed');
        await store.put(key, archive, { expirationTtl: (meta.final ? 365 : 35) * 86400 });
        const previous = await env.VESUNA_MODEL_USAGE.get('invoice:' + meta.start + ':draft').catch(() => null);
        const report = withChanges(byModel(raw, id, meta.checkedAt), previous);
        await env.VESUNA_MODEL_USAGE.put(`invoice:${meta.start}${meta.final ? ':final' : ':draft'}`, JSON.stringify(report), {
          expirationTtl: (meta.final ? 365 : 35) * 86400,
        });
        await meterStore.put('meters:' + meta.start + ':' + meta.checkedAt, JSON.stringify(meters(raw, id, meta.checkedAt)), { expirationTtl: 365 * 86400 });
        if (id === anchor) {
          const line = reduceInvoice(raw, meta.checkedAt);
          await env.VESUNA_COSTS.put(line.draft ? draftKey : finalKey, JSON.stringify(line));
        }
      }
      known[id] = meta;
      downloaded++;
    }
    const expiresAt = await save();
    await store.put('periods', JSON.stringify(known));
    await store.put(
      'summary',
      JSON.stringify({
        links: ids.length,
        downloaded,
        latest: Object.values(known)
          .map((row) => row.start)
          .sort()
          .pop(),
        expiresAt,
      }),
    );
    const latest = Math.max(...Object.values(known).map((row) => Date.parse(row.start)));
    if (Date.now() - latest > 40 * 86400000) return 'no-new-period';
    return known[anchor]?.final ? 'current' : 'draft';
  } finally {
    await browser.close().catch(() => undefined);
  }
}

export default {
  async scheduled(event: { scheduledTime: number }, env: Env) {
    const store = env.VESUNA_INVOICE_PRIVATE;
    const setup = (await store.get('start')) === 'login';
    const last = await store.get('status');
    const retry = (await store.get('retry')) === 'once';
    if (!setup && !retry && last !== 'draft-initial' && new Date(event.scheduledTime).getUTCMinutes() !== 0) return;
    const previous = await store.get('state');
    if (!setup && last === 'waiting-for-login' && (await store.get('setup-active'))) return;
    if (setup) await store.put('setup-active', '1', { expirationTtl: 660 });
    if (setup) await store.delete('start');
    if (retry) await store.delete('retry');
    let status = 'export-failed';
    try {
      status = !setup && !previous ? 'login-required' : await check(env, setup, previous);
    } catch {
      /* Browser errors can include private URLs. */
    }

    if (setup) await store.delete('setup-active');
    if (!retry && ['download-failed', 'export-failed', 'discovery-failed'].includes(status)) await store.put('retry', 'once', { expirationTtl: 1200 });
    if (setup && ['draft', 'current'].includes(status)) await store.put('retry', 'once', { expirationTtl: 1200 });
    const result = JSON.stringify({ status, setup, checkedAt: Date.now() });
    await store.put(setup ? 'lastSetup' : 'lastAutomatic', result);
    await store.put('status', status);
    const summary = JSON.parse((await store.get('summary')) ?? '{}');
    await env.VESUNA_COSTS.put('invoice-health', JSON.stringify({ status, checkedAt: Date.now(), expiresAt: summary.expiresAt }));
    console.log(result);
  },
};
