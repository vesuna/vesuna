import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { type BrowserWorker, launch } from '@cloudflare/playwright';
import type { BrowserContext, Page } from 'playwright-core';
import { draftKey, finalKey } from '../invoice-state.ts';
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
}

type State = Awaited<ReturnType<BrowserContext['storageState']>>;

function seal(state: State, key: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), nonce);
  const data = Buffer.concat([cipher.update(JSON.stringify(state)), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64');
}
function openState(raw: string, key: string): State {
  const data = Buffer.from(raw, 'base64');
  const cipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64'), data.subarray(0, 12));
  cipher.setAuthTag(data.subarray(12, 28));
  return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString());
}

async function check(env: Env, setup: boolean, saved: string | null) {
  const store = env.VESUNA_INVOICE_PRIVATE;
  const target = new URL(env.BILLING_PAGE);
  if (target.origin !== 'https://replicate.com' || !/^\/users\/[\w-]+\/invoices\/[a-f0-9-]+$/.test(target.pathname)) throw Error('Invalid billing address');
  const browser = await launch(env.BROWSER, { recording: false, keep_alive: setup ? 600000 : 60000 });
  try {
    const context: BrowserContext = await browser.newContext({ storageState: saved && !setup ? openState(saved, env.LOGIN_KEY) : undefined });
    const page: Page = await context.newPage();
    await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const ready = page.getByRole('button', { name: 'Download JSON', exact: true });
    if (setup) {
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
    }
    try {
      await ready.waitFor({ timeout: setup ? 540000 : 18000 });
    } catch {
      return 'login-required';
    }
    if (new URL(page.url()).origin !== target.origin || new URL(page.url()).pathname !== target.pathname) return 'wrong-invoice';
    const line = reduceInvoice(await downloadInvoice(page), Date.now());
    if (!line.draft) {
      await env.VESUNA_COSTS.put(finalKey, JSON.stringify(line));
      await store.delete('state');
      return 'final';
    }
    const state = await context.storageState();
    const cookies = state.cookies.filter((c) => c.domain === 'replicate.com' || c.domain === '.replicate.com');
    if (!cookies.length) return 'login-required';
    await store.put('state', seal({ cookies, origins: [] }, env.LOGIN_KEY), { expirationTtl: 7 * 86400 });
    await env.VESUNA_COSTS.put(draftKey, JSON.stringify(line));
    return 'draft';
  } finally {
    await browser.close();
  }
}

export default {
  async scheduled(event: { scheduledTime: number }, env: Env) {
    const store = env.VESUNA_INVOICE_PRIVATE;
    const setup = (await store.get('start')) === 'login';
    const last = await store.get('status');
    if (!setup && last !== 'draft-initial' && new Date(event.scheduledTime).getUTCMinutes() !== 0) return;
    if ((await env.VESUNA_COSTS.get(finalKey)) || event.scheduledTime >= Date.parse('2027-02-01T00:00:00Z')) {
      await store.delete('state');
      return;
    }
    const previous = await store.get('state');
    if (!setup && (!previous || last === 'login-required' || last === 'waiting-for-login')) return;
    if (setup) await store.delete('start');
    let status = 'export-failed';
    try {
      status = await check(env, setup, previous);
    } catch {
      /* Browser errors can include private URLs. */
    }
    if (setup && status === 'draft') status = 'draft-initial';
    const result = JSON.stringify({ status, setup, checkedAt: Date.now() });
    await store.put(setup ? 'lastSetup' : 'lastAutomatic', result);
    await store.put('status', status);
    console.log(result);
  },
};
