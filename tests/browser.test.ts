/// <reference lib="dom" />
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core';
import { replayMarketBrief } from '../src/fixtures/market-brief.ts';
import { NOW, openDb } from './helpers.ts';
import { startApp, type TestApp } from './http-helpers.ts';

// These tests drive the installed Chrome. Without it they are reported as skipped, never as passed.
// REQUIRE_BROWSER=1 turns a missing browser into a failure, which is what the evidence run and CI use.
const db = openDb();
let app: TestApp;
let browser: Browser | null = null;
let unavailable = '';
const shots = process.env.SCREENSHOT_DIR;

before(async () => {
  // The server clock is frozen in tests, so its per-minute windows never reset. Throttling is stubbed where a test needs it.
  app = await startApp(db, { limits: { sessionsPerMinute: 100_000, exampleRequestsPerMinute: 100_000 } });
  try {
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'chrome', headless: true });
  } catch (error) {
    unavailable = `No usable Chrome: ${String((error as Error).message).split('\n')[0]}`;
    if (process.env.REQUIRE_BROWSER === '1') throw new Error(unavailable);
  }
  if (shots) mkdirSync(shots, { recursive: true });
});
after(async () => {
  await browser?.close();
  await app.close();
  await db.end();
});

const WIDTHS = [
  { width: 1440, height: 960 },
  { width: 1024, height: 768 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
  { width: 320, height: 640 },
];

interface Session {
  context: BrowserContext;
  page: Page;
  errors: string[];
  requests: string[];
}

async function open(options: { width?: number; height?: number; reducedMotion?: 'reduce' | 'no-preference'; path?: string } = {}): Promise<Session> {
  const context = await browser!.newContext({
    viewport: { width: options.width ?? 1024, height: options.height ?? 768 },
    reducedMotion: options.reducedMotion ?? 'no-preference',
    acceptDownloads: true,
  });
  const page = await context.newPage();
  const errors: string[] = [];
  const requests: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => requests.push(request.url()));
  await page.goto(`${app.url}${options.path ?? '/example'}`);
  if (!options.path) await page.getByText('Planned', { exact: true }).first().waitFor();
  return { context, page, errors, requests };
}

test('the landing page opens the budget example without starting a job on arrival', async (t) => {
  if (!browser) return t.skip(unavailable);
  const { page, context, requests, errors } = await open({ width: 320, path: '/' });
  try {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    assert.ok(requests.every((url) => !url.includes('/api/example/')));
    await page.locator('.home-intro a[href="/example"]').click();
    await page.locator('#run:enabled').waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

async function runWith(page: Page, dollars: string, runNumber: number): Promise<void> {
  await page.getByLabel('Budget (USD)').fill(dollars);
  await page.locator('#run').click();
  await page.getByRole('heading', { name: `Run ${runNumber} result` }).waitFor();
}

const shown = (page: Page) =>
  page.evaluate(() => ({
    title: document.querySelector('#result h3')?.textContent ?? '',
    explain: document.querySelector('#result .explain')?.textContent ?? '',
    figures: [...document.querySelectorAll('#result .figures dd')].map((node) => node.textContent),
    job: (document.querySelector('#result .run-meta span')?.textContent ?? '').replace('Job ', ''),
    meta: document.querySelector('#result .run-meta')?.textContent ?? '',
    states: [...document.querySelectorAll('#result .request-state')].map((node) => node.textContent),
  }));

const usd = (micros: bigint | string) => `$${(Number(micros) / 1_000_000).toFixed(2)}`;

for (const size of WIDTHS) {
  test(`C24 at ${size.width}x${size.height}: $0.50, $0.53, $0.44 and $0.60 give four separate results that match the server and the replay`, async (t) => {
    if (!browser) return t.skip(unavailable);
    const { context, page, errors, requests } = await open(size);

    assert.equal(await page.locator('h1').count(), 1);
    assert.equal((await page.locator('h1').innerText()).replace(/\s+/g, ' '), 'What can your agent do with $0.50?');
    assert.equal(
      await page.locator('.intro .lede').innerText(),
      'Give an AI task a spending limit. Your agent asks Vesuna before each paid step. A step that costs more than the task has left is blocked.',
    );
    assert.deepEqual(await page.locator('#result .request-state').allInnerTexts(), ['Planned', 'Planned', 'Planned']);
    assert.deepEqual(await page.locator('#result meter').evaluateAll((meters: HTMLMeterElement[]) => meters.map(({ value, max }) => [value, max])), [
      [200000, 250000],
      [250000, 250000],
      [100000, 250000],
    ]);
    assert.equal(await page.getByLabel('Budget (USD)').inputValue(), '0.50');

    const expected = [
      { dollars: '0.50', micros: 500_000n, title: 'Request blocked', available: '$0.07', states: ['Completed', 'Completed', 'Blocked'] },
      { dollars: '0.53', micros: 530_000n, title: 'All three requests completed', available: '$0.00', states: ['Completed', 'Completed', 'Completed'] },
      { dollars: '0.44', micros: 440_000n, title: 'Request blocked', available: '$0.01', states: ['Completed', 'Completed', 'Blocked'] },
      { dollars: '0.60', micros: 600_000n, title: 'All three requests completed', available: '$0.07', states: ['Completed', 'Completed', 'Completed'] },
    ];
    const jobs: string[] = [];

    for (const [index, want] of expected.entries()) {
      const number = index + 1;
      if (number === 2) {
        // The second run uses the amount the server suggested, through the button the blocked run offers.
        await page.getByRole('button', { name: 'Run again with $0.53' }).click();
        await page.getByRole('heading', { name: 'Run 2 result' }).waitFor();
        assert.equal(await page.getByLabel('Budget (USD)').inputValue(), '0.53');
      } else await runWith(page, want.dollars, number);

      const view = await shown(page);
      assert.equal(view.title, want.title);
      assert.equal(view.figures[3], want.available);
      assert.deepEqual(view.states, want.states);
      assert.match(view.meta, /· Simulated prices\. No external charges\./);
      assert.match(view.job, /^[0-9a-f-]{36}$/);
      jobs.push(view.job);

      // Server: the page shows what the statement route returns for this job.
      await page.locator('#paper table').waitFor();
      // The statement opens with the ink mark and the name, and the image really loaded.
      assert.deepEqual(
        await page.locator('#paper .paper-brand').evaluate((line) => {
          const mark = line.querySelector('img');
          return [line.textContent, mark?.getAttribute('src'), (mark?.naturalWidth ?? 0) > 0, line === line.parentElement?.firstElementChild];
        }),
        ['Vesuna', '/assets/mark-ink.svg', true, true],
      );
      // biome-ignore lint/suspicious/noExplicitAny: the statement is read field by field below.
      const statement: any = await page.evaluate(async (job) => (await fetch(`/api/example/jobs/${job}/statement`)).json(), view.job);
      assert.equal(statement.mode, 'simulated');
      assert.equal(statement.limitMicros, want.micros.toString());
      assert.deepEqual(
        view.figures,
        [statement.totals.confirmedMicros, statement.totals.heldMicros, statement.totals.releasedMicros, statement.totals.availableMicros].map(usd),
      );

      // Replay: the same limit through the function the CLI calls gives the same totals.
      const replay = await replayMarketBrief(db, want.micros, NOW);
      assert.equal(usd(replay.statement.confirmedMicros), view.figures[0]);
      assert.equal(usd(replay.statement.availableMicros), view.figures[3]);

      if (number === 1) {
        assert.equal(view.explain, 'This step needs up to $0.10. You have $0.07 left.');
        assert.match(await page.locator('#result .gap').innerText(), /^Short by \$0\.03\./);
        assert.match((await page.locator('#result .rail').getAttribute('aria-label')) ?? '', /86 percent/);
      }

      if (number <= 2) {
        for (const format of ['JSON', 'CSV']) {
          const [download] = await Promise.all([
            page.waitForEvent('download'),
            page.getByRole('button', { name: `Download run ${number} statement as ${format}` }).click(),
          ]);
          assert.equal(download.suggestedFilename(), `simulated-statement-${view.job}.${format.toLowerCase()}`);
          const stream = await download.createReadStream();
          let text = '';
          for await (const chunk of stream) text += chunk;
          assert.ok(text.includes(view.job));
          if (format === 'JSON') assert.equal(JSON.parse(text).mode, 'simulated');
          else for (const line of text.trim().split('\r\n').slice(1)) assert.match(line, /^[a-z_]+,simulated,/);
        }
      }

      if (number === 2) {
        const compare = await page.locator('#compare-body').innerText();
        assert.match(compare, /Run 1\s+Run 2/);
        assert.match(compare, /Decision\s+Blocked\s+Completed/);
        assert.match(compare, /Available\s+\$0\.07\s+\$0\.00/);
      }
    }

    assert.equal(new Set(jobs).size, 4);
    assert.doesNotMatch(await page.locator('main').innerText(), /\[object|\b(null|undefined|NaN)\b/, 'no empty value leaks into the page as text');
    assert.equal(await page.locator('#price-note').innerText(), 'Simulated prices · No key or payment required');
    assert.match(await page.locator('#paper .paper-mode').innerText(), /^Simulated prices\./);

    const layout = await page.evaluate(() => {
      const visible = (node: Element) => {
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.height > 0;
      };
      return {
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        small: [...document.querySelectorAll('button, summary, .site-nav a, .footer-links a, .home')]
          .filter(visible)
          .filter((node) => node.getBoundingClientRect().height < 44)
          .map((node) => node.textContent),
      };
    });
    assert.equal(layout.overflow, 0, 'the page must not scroll sideways');
    assert.deepEqual(layout.small, [], 'every control is at least 44px tall');

    if (shots) await page.screenshot({ path: `${shots}/budget-${size.width}x${size.height}.png`, fullPage: true });
    assert.deepEqual(errors, []);
    assert.ok(
      requests.every((url) => url.startsWith(app.url) || url.startsWith('blob:') || url.startsWith('data:')),
      'the page only talks to its own origin',
    );
    await context.close();
  });
}

test('the headline button names the $0.50 example only while the amount is the example amount', async (t) => {
  if (!browser) return t.skip(unavailable);
  const { context, page } = await open();
  assert.ok(await page.getByRole('button', { name: 'Try a $0.50 budget' }).isVisible());
  await page.getByLabel('Budget (USD)').fill('0.05');
  assert.equal(await page.locator('#quote-caption').innerText(), 'This step exceeds your budget by $0.15.');
  await page.getByLabel('Budget (USD)').fill('0.20');
  assert.equal(await page.locator('#quote-caption').innerText(), 'This step fits within your $0.20 budget.');
  await page.getByLabel('Budget (USD)').fill('');
  assert.ok(await page.locator('.quote-preview').isHidden());
  await page.getByLabel('Budget (USD)').fill('0.61');
  assert.equal(await page.locator('#run').innerText(), 'Run this budget');
  await page.locator('#run').click();
  await page.getByRole('heading', { name: 'Run 1 result' }).waitFor();
  assert.equal(await page.locator('#run').innerText(), 'Run this budget');
  assert.equal((await shown(page)).figures[3], '$0.08');
  await page.getByLabel('Budget (USD)').fill('0.5');
  assert.equal(await page.locator('#run').innerText(), 'Try a $0.50 budget');
  await context.close();
});

test('keyboard only: skip link, typed amount, Enter to run, focus lands on the result, Escape closes the menu', async (t) => {
  if (!browser) return t.skip(unavailable);
  const { context, page } = await open({ width: 320, height: 640 });

  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Skip to content');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Menu');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('.menu-button').getAttribute('aria-expanded'), 'true');
  assert.ok(await page.getByRole('link', { name: 'Proof' }).first().isVisible());
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.menu-button').getAttribute('aria-expanded'), 'false');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Menu');

  await page.keyboard.press('Tab');
  for (const label of ['Vesuna on X', 'Vesuna on GitHub']) {
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), label);
    await page.keyboard.press('Tab');
  }
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'limit');
  const ring = await page.evaluate(() => getComputedStyle(document.getElementById('amount')!).outlineStyle);
  assert.equal(ring, 'solid', 'the focused field shows a visible ring');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('0.53');
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Run 1 result' }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'All three requests completed');
  assert.match(await page.locator('#status').innerText(), /^Run 1: All three requests completed\./);
  await context.close();
});

test('an amount the page cannot read is refused in place, with no request sent', async (t) => {
  if (!browser) return t.skip(unavailable);
  const { context, page, requests } = await open();
  const posts = () => requests.filter((url) => url.endsWith('/api/example/jobs')).length;

  for (const [typed, message] of [
    ['abc', /Enter dollars as a number/],
    ['0.1234567', /Enter dollars as a number/],
    ['-1', /Enter dollars as a number/],
    ['10.01', /budgets up to \$10\.00/],
  ] as const) {
    await page.getByLabel('Budget (USD)').fill(typed);
    await page.locator('#run').click();
    assert.match(await page.locator('#limit-error').innerText(), message);
    assert.equal(await page.getByLabel('Budget (USD)').getAttribute('aria-invalid'), 'true');
  }
  assert.equal(posts(), 0);
  await page.getByLabel('Budget (USD)').fill('0.5');
  assert.ok(await page.locator('#limit-error').isHidden());
  await context.close();
});

test('slow, failed and throttled responses say what happened, and a retry repeats the same request', async (t) => {
  if (!browser) return t.skip(unavailable);
  const { context, page } = await open();
  const keys: string[] = [];
  let mode: 'slow' | 'error' | 'offline' | 'throttled' | 'quota' | 'pass' = 'slow';
  await page.route('**/api/example/jobs', async (route) => {
    keys.push(route.request().headers()['idempotency-key'] ?? '');
    if (mode === 'slow') {
      await new Promise((resolve) => setTimeout(resolve, 2200));
      return route.continue();
    }
    if (mode === 'error') return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"internal_error","message":"x"}}' });
    if (mode === 'offline') return route.abort('connectionfailed');
    if (mode === 'throttled') {
      return route.fulfill({
        status: 429,
        headers: { 'retry-after': '12' },
        contentType: 'application/json',
        body: '{"error":{"code":"rate_limited","message":"x"}}',
      });
    }
    if (mode === 'quota')
      return route.fulfill({ status: 429, contentType: 'application/json', body: '{"error":{"code":"example_quota_reached","message":"x"}}' });
    return route.continue();
  });

  await page.locator('#run').click();
  await page.getByText('Still checking. The server has not answered yet.').waitFor();
  assert.ok(await page.getByRole('button', { name: 'Checking' }).isDisabled());
  await page.getByRole('heading', { name: 'Run 1 result' }).waitFor();

  mode = 'error';
  await page.getByLabel('Budget (USD)').fill('0.53');
  await page.locator('#run').click();
  await page.getByText('The server reported an error and the check did not finish.').waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Run 1 result' }).count(), 1, 'the earlier result stays on the page');

  mode = 'offline';
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByText('The server could not be reached.').waitFor();

  mode = 'throttled';
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByText('Too many requests. Try again in 12 seconds.').waitFor();

  mode = 'pass';
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByRole('heading', { name: 'Run 2 result' }).waitFor();
  assert.ok(await page.locator('#notice').isHidden());
  // One key for the slow run, then one key shared by the failed attempts and the retry that went through.
  assert.equal(new Set(keys).size, 2);
  assert.equal(keys.length, 5);
  assert.equal(new Set(keys.slice(1)).size, 1);

  mode = 'quota';
  await page.locator('#run').click();
  await page.getByText('This session has used all of its example runs.').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Try again' }).count(), 0);
  await context.close();
});

test('an expired session is replaced, the run still completes, and the old statement says why it is gone', async (t) => {
  if (!browser) return t.skip(unavailable);
  const { context, page } = await open();
  await runWith(page, '0.50', 1);
  const first = (await shown(page)).job;

  app.time.now = new Date(NOW.getTime() + 3 * 60 * 60_000);
  try {
    await runWith(page, '0.53', 2);
    await page.getByText('Your earlier session had ended, so a new one was started.').waitFor();
    const second = (await shown(page)).job;
    assert.notEqual(second, first);
    assert.equal((await shown(page)).title, 'All three requests completed');

    await page.getByRole('button', { name: 'Show run 1 statement' }).click();
    await page.getByText('The session that owns this run has ended').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Load statement again' }).count(), 0);

    await page.getByRole('button', { name: 'Show run 2 statement' }).click();
    await page.locator('#paper table').waitFor();
  } finally {
    app.time.now = NOW;
  }
  await context.close();
});

test('a failed download is reported next to the buttons and the statement stays on screen', async (t) => {
  if (!browser) return t.skip(unavailable);
  const { context, page } = await open();
  await runWith(page, '0.50', 1);
  await page.locator('#paper table').waitFor();
  await page.route('**/statement?format=csv', (route) =>
    route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"internal_error","message":"x"}}' }),
  );
  await page.getByRole('button', { name: 'Download run 1 statement as CSV' }).click();
  await page.getByText('Download failed. The server could not produce this statement. Try again.').first().waitFor();
  assert.ok(await page.locator('#paper table').isVisible());
  await context.close();
});

test('keeping a partial result removes the retry offer and moves to the statement', async (t) => {
  if (!browser) return t.skip(unavailable);
  const { context, page } = await open();
  await runWith(page, '0.50', 1);
  await page.getByRole('button', { name: 'Keep partial result' }).click();
  await page.getByText('Partial result kept. The statement below lists what was charged.').waitFor();
  assert.equal(await page.getByRole('button', { name: /Run again with/ }).count(), 0);
  await page.waitForFunction(() => document.activeElement?.id === 'sheet-title');
  await context.close();
});

test('a planned quote can be inspected as a share of the typed limit without running the job', async (t) => {
  if (!browser) return t.skip(unavailable);
  const { context, page, requests } = await open({ width: 320, height: 720 });
  try {
    const units = page.getByRole('button', { name: 'Budget %' });
    await units.click();
    assert.equal(await units.getAttribute('aria-pressed'), 'true');
    const amounts = () => page.locator('.step-quote').evaluateAll((nodes) => nodes.map((node) => node.textContent));
    assert.deepEqual(await amounts(), ['Max 40%', 'Max 50%', 'Max 20%']);
    await page.locator('.plan-step').first().press('Enter');
    const detail = page.locator('.step-detail').first();
    assert.ok(await detail.isVisible());
    assert.match(await detail.innerText(), /\$0\.20/);
    await page.locator('#limit').fill('0.53');
    assert.deepEqual(await amounts(), ['Max 37.7%', 'Max 47.2%', 'Max 18.9%']);
    await page.locator('#limit').fill('0.10');
    assert.deepEqual(await amounts(), ['>100%', '>100%', 'Max 100%']);
    assert.match(await detail.innerText(), /exceeds/);
    for (const invalid of ['0', '', '12', 'bad']) {
      await page.locator('#limit').fill(invalid);
      assert.deepEqual(await amounts(), ['Up to $0.20', 'Up to $0.25', 'Up to $0.10']);
      assert.match(await page.locator('.chart-hint').innerText(), /Showing USD/);
    }
    await page.locator('#limit').fill('0.50');
    await page.getByRole('button', { name: 'USD', exact: true }).click();
    assert.ok(await page.locator('.chart-hint').isHidden());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    assert.equal(
      requests.some((url) => url.includes('/example/runs')),
      false,
    );
  } finally {
    await context.close();
  }
});

test('background motion continues after interaction and the engraving releases its canvas on reduced motion', async (t) => {
  if (!browser) return t.skip(unavailable);
  const { context, page, errors } = await open();
  try {
    if (await page.locator('.landscape video').evaluate((video: HTMLVideoElement) => video.canPlayType('video/mp4') !== '')) {
      await page.waitForFunction(() => document.querySelector<HTMLVideoElement>('.landscape video')!.currentTime > 0);
      await page.locator('#limit').click();
      await page.waitForFunction(() => document.querySelector<HTMLVideoElement>('.landscape video')!.currentTime > 4.2, undefined, { timeout: 9000 });
      assert.ok(await page.locator('.landscape video').evaluate((v: HTMLVideoElement) => v.loop && !v.paused));
      assert.equal(await page.locator('.motion-control').count(), 0);
    }
    await page.locator('.engraving').scrollIntoViewIfNeeded();
    await page.locator('.engraving canvas').waitFor();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('.engraving canvas').waitFor({ state: 'detached' });
    assert.ok(await page.locator('.engraving img').isVisible());
    assert.ok(await page.locator('.motion-control').isHidden());
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('reduced motion shows the final state with no animation, and print shows only the labeled statement', async (t) => {
  if (!browser) return t.skip(unavailable);
  const { context, page } = await open({ reducedMotion: 'reduce' });
  assert.equal(await page.locator('.landscape video').getAttribute('src'), null);
  assert.ok(await page.locator('.motion-control').isHidden());
  const still = await page.evaluate(() => ({
    h1: getComputedStyle(document.querySelector('h1')!).animationName,
    frame: getComputedStyle(document.querySelector('.frame')!).animationName,
    footer: getComputedStyle(document.querySelector('.engraving')!).clipPath,
  }));
  assert.deepEqual(still, { h1: 'none', frame: 'none', footer: 'none' });

  await runWith(page, '0.50', 1);
  await page.locator('#paper table').waitFor();
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.request.blocked')!).animationName), 'none');

  await page.emulateMedia({ media: 'print' });
  assert.ok(await page.locator('#composer').isHidden());
  assert.ok(await page.locator('.frame').isHidden());
  assert.ok(await page.locator('#paper table').isVisible());
  assert.match(await page.locator('#paper .paper-mode').innerText(), /^Simulated prices\. No external charges\./);
  assert.ok(await page.locator('#paper .downloads').isHidden());
  await context.close();

  const moving = await open();
  assert.equal(await moving.page.evaluate(() => getComputedStyle(document.querySelector('h1')!).animationName), 'rise');
  await moving.context.close();
});

test('a scenario that cannot load says so and offers a retry that works', async (t) => {
  if (!browser) return t.skip(unavailable);
  const context = await browser.newContext();
  const page = await context.newPage();
  let fail = true;
  await page.route('**/api/example/scenario', (route) => (fail ? route.abort('connectionfailed') : route.continue()));
  await page.goto(`${app.url}/example`);
  await page.getByText('The planned requests could not be loaded.').waitFor();
  assert.ok(await page.locator('#run').isDisabled());
  fail = false;
  await page.getByRole('button', { name: 'Load again' }).click();
  await page.getByText('Planned', { exact: true }).first().waitFor();
  assert.ok(await page.locator('#run').isEnabled());
  await context.close();
});

test('the status and proof pages render what their routes report, at phone width, with no sideways scroll', async (t) => {
  if (!browser) return t.skip(unavailable);
  for (const path of ['/status', '/proof']) {
    const { context, page, errors } = await open({ width: 320, height: 640, path });
    await page.locator('.facts, .verdict').first().waitFor();
    assert.equal(await page.locator('h1').count(), 1);
    if (path === '/status') {
      const capabilities = page.getByText('Capabilities', { exact: true });
      assert.equal(await capabilities.locator('..').evaluate((node: HTMLDetailsElement) => node.open), false);
      await capabilities.click();
    }
    const text = await page.locator('main').innerText();
    if (path === '/status') {
      assert.match(text, /Live integrations tested\s+None/);
      assert.match(text, /No live provider integration has been tested\./);
      assert.match(text, /Budget run page\s+local/);
      assert.match(text, /example-model\s+In-process test double/);
      assert.match(text, /test-build/);
    } else assert.doesNotMatch(text, /Every case passed/, 'a test server with no recorded evidence must not show a pass');
    assert.doesNotMatch(text, /\[object|\b(null|undefined|NaN)\b/, 'no unrendered value leaks into the page as text');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    if (shots) await page.screenshot({ path: `${shots}${path}-320x640.png`, fullPage: true });
    assert.deepEqual(errors, []);
    await context.close();
  }
});

test('the report walkthrough explains the shared budget and pauses the film when dismissed', async (t) => {
  if (!browser) return t.skip(unavailable);
  const { context, page, errors } = await open({ width: 390, height: 844, reducedMotion: 'reduce' });
  try {
    assert.equal(await page.locator('#faq details').count(), 11);
    const picks = page.locator('.step-picks button');
    for (const [index, price] of ['$0.18 spent', '$0.25 spent', 'Blocked'].entries()) {
      await picks.nth(index).click();
      assert.equal(await picks.nth(index).getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('#sent').innerText(), price);
    }
    await page.locator('#watch').click();
    const film = page.locator('#film video');
    await film.waitFor();
    if (await film.evaluate((v: HTMLVideoElement) => !!v.canPlayType('video/mp4'))) {
      await page.waitForFunction(
        () => {
          const v = document.querySelector<HTMLVideoElement>('#film video')!;
          return v.currentTime > 0 && (v.textTracks[0]?.cues?.length ?? 0) > 0;
        },
        undefined,
        { timeout: 8000 },
      );
    }
    await page.keyboard.press('Escape');
    await page.locator('#film').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.querySelector<HTMLVideoElement>('#film video')!.paused);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

for (const width of [320, 721, 1440])
  test(`developer guide at ${width}px compares real example responses`, async (t) => {
    if (!browser) return t.skip(unavailable);
    const { context, page, errors, requests } = await open({ width, path: '/developers' });
    try {
      for (const [value, sends, available] of [
        ['500000', 0, '70000'],
        ['530000', 1, '0'],
      ] as const) {
        await page.locator(`input[value="${value}"]`).check();
        await page.locator('#api-run').click();
        await page.locator('#dispatch-list').waitFor();
        const response = page.locator('details').filter({ has: page.locator('#result-data') });
        if (!(await response.evaluate((node: HTMLDetailsElement) => node.open))) await response.locator('summary').click();
        await page.locator('#result-data').waitFor({ timeout: 5000 });
        const job = JSON.parse(await page.locator('#result-data').innerText());
        assert.equal(await page.locator('#review-example').isVisible(), sends === 0);
        assert.equal(await page.locator('#run-statement').getAttribute('href'), job.statementUrl);
        assert.equal(await page.locator('#result-next a[href="/proof"]').isVisible(), true);
        assert.equal(job.operations.at(-1).dispatches, sends);
        assert.equal(job.totals.availableMicros, available);
        assert.ok((await page.locator('#client-code').textContent())?.includes(`runReport('${value}')`));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      }
      assert.ok(requests.every((url) => url.startsWith(app.url)));
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

test('Docs runs a real sample on a phone and links its exact statement', async (t) => {
  if (!browser) return t.skip(unavailable);
  const { context, page, errors } = await open({ width: 320, path: '/docs' });
  try {
    await page.locator('#manual-search').fill('CSV');
    await page.locator('.manual-start').getByRole('link', { name: 'Run your first report' }).click();
    assert.equal(await page.locator('#manual-search').inputValue(), '');
    await page.locator('#api-run').click();
    const link = page.locator('#run-statement');
    await link.waitFor();
    const job = JSON.parse((await page.locator('#result-data').textContent())!);
    assert.equal(job.decision.status, 'blocked');
    assert.equal(await link.getAttribute('href'), job.statementUrl);
    const statement = await page.request.get(app.url + job.statementUrl);
    assert.equal(statement.status(), 200);
    assert.equal((await statement.json()).jobId, job.jobId);
    await page.locator('input[value="530000"]').check();
    assert.ok(await link.isHidden());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('the landing page separates the local budget example from published provider outcomes', async (t) => {
  if (!browser) return t.skip(unavailable);
  const { page, context, errors } = await open({ width: 390, path: '/', reducedMotion: 'reduce' });
  try {
    const publicId = 'f565d22303f54c35abd86636f90d5582';
    let published = true;
    await page.route('**/api/statements', (route) => route.fulfill({ json: { statements: published ? [{ publicId }] : [] } }));
    await page.route('**/api/statements/' + publicId, (route) =>
      route.fulfill({
        json: {
          mode: 'live',
          publication: { publicId },
          operations: [
            { provider: 'deepgram', state: 'settled', dispatches: 1, providerRequestId: 'clip' },
            { provider: 'replicate', state: 'settled', dispatches: 1, providerRequestId: 'image' },
            { provider: 'replicate', state: 'denied', reason: 'over_limit', dispatches: 0, confirmedMicros: null },
          ],
        },
      }),
    );
    await page.reload();
    await page.locator('.provider-path:visible').waitFor({ timeout: 4000 });
    assert.equal(await page.locator('#open-run').getAttribute('href'), '/proof?run=' + publicId + '#workspace-records');
    assert.equal(await page.locator('#run-proof, #run-choices, .run-timeline').count(), 0);
    await page.locator('.menu-button').click();
    assert.deepEqual(await page.locator('.site-nav a:visible').allTextContents(), ['Product', 'Developers', 'Docs', 'Proof', 'Get started']);
    await page.locator('.site-nav a').first().click();
    assert.equal(await page.locator('.site-nav').isVisible(), false);
    for (const [index, label] of ['Allowed', 'Allowed', 'Blocked'].entries()) {
      await page.locator('.task-meter label').nth(index).click();
      assert.equal(await page.locator('.task-meter output strong').textContent(), label);
    }
    published = false;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.locator('.provider-path').waitFor({ state: 'hidden', timeout: 4000 });
    assert.equal(await page.locator('#open-run').getAttribute('href'), '/proof#workspace-records');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('SDK links select the matching Proof record and never substitute another withdrawn run', async (t) => {
  if (!browser) return t.skip(unavailable);
  const { page, context, errors } = await open({ width: 390, path: '/developers#sdk-vercel', reducedMotion: 'reduce' });
  try {
    await page.locator('#sdk-vercel[open] code').waitFor({ timeout: 3500 });
    const links = await page
      .locator('#frameworks details a[href^="/proof?run="]')
      .evaluateAll((nodes) => nodes.map((node) => (node as HTMLAnchorElement).href));
    assert.equal(links.length, 3);
    const ids = links.map((url) => new URL(url).searchParams.get('run'));
    const labels = ['LangChain', 'OpenAI Agents SDK', 'Vercel AI SDK'];
    let published = ids.slice();
    await page.route('**/api/statements', (route) => route.fulfill({ json: { statements: published.map((publicId) => ({ publicId })) } }));
    await page.route('**/api/statements/*', (route) => route.fulfill({ status: 200, json: {} }));
    await page.locator('#sdk-vercel a[href^="/proof?run="]').click();
    for (const i of [2, 0, 1]) {
      const choice = page.getByRole('button', { name: labels[i]!, exact: true });
      if (i !== 2) await choice.click();
      await page.locator('#run-choices button[aria-pressed="true"]').filter({ hasText: labels[i] }).waitFor({ timeout: 3000 });
      assert.equal(page.url(), links[i]);
    }
    published = ids.slice(2);
    await page.reload();
    await page.getByText('This statement is unavailable. Choose another published job.').waitFor({ timeout: 3000 });
    assert.equal(await page.locator('#run-choices button[aria-pressed=true]').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('the Docs selector keeps the package, import and tool registration together', async (t) => {
  if (!browser) return t.skip(unavailable);
  const { page, context, errors } = await open({ width: 320, path: '/docs#frameworks', reducedMotion: 'reduce' });
  try {
    for (const name of ['vesuna-openai-agents', 'vesuna-vercel-ai', 'vesuna-langchain']) {
      await page.selectOption('#package-choice', name);
      const slug = name.slice('vesuna-'.length);
      assert.equal(new URL(page.url()).searchParams.get('sdk'), slug);
      assert.ok((await page.locator('#project-run').textContent())?.endsWith('example:' + slug));
      assert.equal(await page.locator('#project-raise').textContent(), 'npm run example:' + slug + ' -- --raise');
      assert.equal(await page.locator('#project-source').getAttribute('href'), 'https://github.com/vesuna/vesuna/tree/main/examples/' + slug);
      const code = await page.locator('#package-example').innerText();
      assert.ok(code.includes("from '" + name + "'"));
      assert.ok(code.includes(name === 'vesuna-vercel-ai' ? 'const tools = { lookup };' : 'const tools = [lookup];'));
      assert.ok((await page.locator('#package-install').innerText()).includes(name));
      assert.ok((await page.locator('#package-test').innerText()).includes(name));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    }
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});
