import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { downloadInvoice } from '../src/cloudflare/invoice-export.ts';
import { reduceInvoice } from '../src/replicate-invoice.ts';

test('the cloud invoice reader handles a browser JSON download and rejects an unrelated account', async (t) => {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'chrome' }).catch((error) => {
    if (process.env.REQUIRE_BROWSER === '1') throw error;
    t.skip('Requires Chrome');
  });
  if (!browser) return;
  try {
    const page = await browser.newPage();
    await page.route('https://invoice.invalid/', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<button>Download JSON</button>
     <script>document.querySelector('button').onclick=()=>{
       const a=document.createElement('a');
       a.download='invoice.json';
       a.href=URL.createObjectURL(new Blob(['{"invoice":{"id":"other"}}'],{type:'application/json'}));
       a.click();
       URL.revokeObjectURL(a.href);
     }</script>`,
      }),
    );
    await page.goto('https://invoice.invalid/');
    const raw = await downloadInvoice(page);
    assert.equal(JSON.parse(raw).invoice.id, 'other');
    assert.throws(() => reduceInvoice(raw, Date.now()), /Unexpected invoice/);
    for (const url of [`data:application/json,${encodeURIComponent(raw)}`, `data:application/json;base64,${Buffer.from(raw).toString('base64')}`]) {
      const fresh = await browser.newPage();
      await fresh.setContent(
        `<button onclick="const a=document.createElement('a');a.download='invoice.json';a.href='${url}';a.click()">Download JSON</button>`,
      );
      assert.equal(await downloadInvoice(fresh), raw);
      await fresh.close();
    }
  } finally {
    await browser.close();
  }
});
