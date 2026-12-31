/// <reference lib="dom" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { openDb } from './helpers.ts';
import { startApp } from './http-helpers.ts';

test('Simulator runs both plans without signing in and fits a narrow screen', async (t) => {
  const db = openDb();
  const app = await startApp(db);
  t.after(async () => {
    await app.close();
    await db.end();
  });
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'chrome', headless: true }).catch((error) => {
    if (process.env.REQUIRE_BROWSER === '1') throw error;
    t.skip('Chrome unavailable');
  });
  if (!browser) return;
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(4500);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  let runs = 0;
  page.on('request', (req) => {
    if (req.url().endsWith('/api/example/jobs')) runs++;
  });
  await page.goto(app.url);
  await page.locator('.home-intro a[href="/simulator"]').click();
  await page.waitForURL('**/simulator*');
  await page.locator('#run').click();
  await page.locator('#report').waitFor();
  assert.equal(await page.innerText('#left'), '$0.07');
  assert.match(await page.innerText('#message'), /Short by \$0.03/);
  if (process.env.SIM_SCREEN) await page.screenshot({ path: '/tmp/vesuna-sim.png', fullPage: true });
  await page.locator('#play').click();
  await page.locator('#report').waitFor();
  assert.equal(runs, 1);
  await page.locator('#compare').click();
  await page.getByText('3 of 3 sent').waitFor();
  assert.equal(await page.innerText('#spent'), '$0.53');
  const download = page.waitForEvent('download');
  await page.locator('#report').click();
  assert.equal(await (await download).failure(), null);
  await page.getByText('Worker race', { exact: true }).click();
  await page.locator('#budget').fill('0.001');
  assert.equal(await page.locator('#run').isDisabled(), true);
  await page.locator('#budget').fill('0.10');
  await page.locator('#run').click();
  await page.getByText('1 of 2 sent').waitFor();
  await page.locator('details:has(.denied) summary').click();
  assert.match(await page.innerText('details[open] p'), /No request was sent/);
  for (const width of [390, 320, 768, 1024]) {
    await page.setViewportSize({ width, height: 840 });
    if (process.env.SIM_SCREEN && width === 390) await page.screenshot({ path: '/tmp/vesuna-sim-mobile.png', fullPage: true });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), String(width));
  }
  await page.reload();
  await page.getByRole('button', { name: 'Worker race', pressed: true }).waitFor();
  assert.equal(await page.inputValue('#budget'), '0.10');
  assert.equal(runs, 3);
  assert.deepEqual(errors, []);
});
