/// <reference lib="dom" />
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { type Browser, chromium, type Page } from 'playwright-core';
import { openDb } from './helpers.ts';
import { startApp, type TestApp } from './http-helpers.ts';

// Drives the installed Chrome through the owner-review page. Skipped, never passed, when Chrome is missing.
const db = openDb();
let app: TestApp;
let browser: Browser | null = null;
let unavailable = '';

before(async () => {
  app = await startApp(db, { limits: { sessionsPerMinute: 100_000, exampleRequestsPerMinute: 100_000 } });
  try {
    browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'chrome', headless: true });
  } catch (error) {
    unavailable = `No usable Chrome: ${String((error as Error).message).split('\n')[0]}`;
    if (process.env.REQUIRE_BROWSER === '1') throw new Error(unavailable);
  }
});
after(async () => {
  await browser?.close();
  await app.close();
  await db.end();
});

async function open(width = 1024, height = 768) {
  const context = await browser!.newContext({ viewport: { width, height }, acceptDownloads: true });
  const page = await context.newPage();
  const errors: string[] = [];
  const requests: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => requests.push(request.url()));
  await page.goto(`${app.url}/review`);
  await page.getByText('No job yet', { exact: true }).waitFor();
  return { context, page, errors, requests };
}

const heading = (page: Page, name: string) => page.locator('#result').getByRole('heading', { name, exact: true });

async function start(page: Page, output = 'Short answer, one paragraph'): Promise<string> {
  // The dropdown is the site's own list, so it is opened and picked from like a person would.
  const choice = page.getByRole('combobox', { name: 'Acceptable output' });
  await choice.click();
  await page.getByRole('option', { name: output, exact: true }).click();
  assert.equal(await choice.innerText(), output);
  assert.equal(await page.locator('#output option:checked').innerText(), output);
  await page.getByRole('button', { name: 'Try the $0.03 decision' }).click();
  await heading(page, 'Third call blocked').waitFor();
  return (await shown(page)).job;
}

const shown = async (page: Page) => {
  // Sizes are read once the page has stopped moving. Mid-animation a 44px control has measured 43.9999px on the Linux runner.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.playState === 'running' && Number.isFinite(animation.effect?.getComputedTiming().endTime))
        .map((animation) => animation.finished.catch(() => {})),
    ),
  );
  return page.evaluate(() => ({
    title: document.querySelector('#result h3')?.textContent ?? '',
    figures: [...document.querySelectorAll('#result .figures dd')].map((node) => node.textContent),
    job: (document.querySelector('#result .run-meta span')?.textContent ?? '').replace('Job ', ''),
    meta: document.querySelector('#result .run-meta')?.textContent ?? '',
    states: [...document.querySelectorAll('#result .request-state')].map((node) => node.textContent),
    sent: [...document.querySelectorAll('#result .request .where')].map((node) => (node.textContent ?? '').split(' · ').at(-1)),
    buttons: [...document.querySelectorAll('#result button')].map((node) => node.textContent),
    focus: document.activeElement?.tagName,
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    small: [...document.querySelectorAll('main button, main select, main summary')]
      .filter((node) => (node as HTMLElement).offsetParent !== null && node.getBoundingClientRect().height < 44)
      // A miss has to explain itself: this check has failed in CI and never on a developer machine.
      .map((node) => {
        const style = getComputedStyle(node);
        const moved = [];
        for (let up: Element | null = node; up; up = up.parentElement) {
          const at = getComputedStyle(up);
          if (at.transform !== 'none' || at.zoom !== '1') moved.push(`${up.tagName.toLowerCase()}.${up.className}: transform ${at.transform}, zoom ${at.zoom}`);
        }
        const running = document
          .getAnimations()
          .filter((animation) => animation.playState === 'running')
          .map((animation) => (animation as CSSAnimation).animationName ?? 'transition');
        return [
          `${node.textContent}: ${node.getBoundingClientRect().height}px tall`,
          `min-height ${style.minHeight}, display ${style.display}, font ${style.fontSize} ${style.fontFamily.split(',')[0]}`,
          `inside ${node.closest('li')?.className ?? 'no list item'}, open ${(node.parentElement as HTMLDetailsElement | null)?.open}`,
          `moved or scaled ancestors: ${moved.join('; ') || 'none'}`,
          `running animations: ${running.join(', ') || 'none'}`,
          `pixel ratio ${devicePixelRatio}, viewport ${innerWidth}x${innerHeight}, scrolled ${scrollY}`,
        ].join(' | ');
      }),
    text: document.querySelector('main')?.textContent ?? '',
  }));
};

// biome-ignore lint/suspicious/noExplicitAny: server responses are read field by field.
const server = (page: Page, path: string): Promise<any> => page.evaluate(async (p) => (await fetch(p)).json(), path);

const usd = (micros: string) => `$${(Number(micros) / 1_000_000).toFixed(2)}`;

async function saved(page: Page, label: string): Promise<string> {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: label }).click()]);
  return readFileSync((await download.path())!, 'utf8');
}

for (const size of [
  { width: 1440, height: 960 },
  { width: 1024, height: 768 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
  { width: 320, height: 640 },
]) {
  test(`C34 owner review at ${size.width}x${size.height}: block, ask, approve and continue on one job, with the statement and both exports for that job`, async (t) => {
    if (!browser) return t.skip(unavailable);
    const { context, page, errors, requests } = await open(size.width, size.height);
    assert.equal(await page.locator('h1').innerText(), 'Your agent is $0.03 short. Do you approve?');
    assert.match(await page.locator('#dataset-note').innerText(), /fixture/i);

    const job = await start(page);
    assert.match(job, /^[0-9a-f-]{36}$/);
    let view = await shown(page);
    assert.deepEqual(view.figures, ['$0.50', '$0.43', '$0.00', '$0.07']);
    assert.deepEqual(view.states, ['Completed', 'Completed', 'Blocked']);
    assert.deepEqual(view.sent, ['Sent once', 'Sent once', 'Never sent']);
    assert.match(view.text, /The call needs up to \$0\.10 and \$0\.07 is left\.Short by \$0\.03\. Nothing was sent\./);
    assert.match(view.meta, /· Simulated prices\. No external charges\./);
    assert.equal(view.focus, 'H3');

    await page.getByRole('button', { name: 'Request $0.03 more' }).click();
    await heading(page, 'Waiting for the owner').waitFor();
    view = await shown(page);
    assert.deepEqual(view.buttons, ['Raise limit to $0.53', 'Keep $0.50 limit']);
    assert.ok(await page.getByRole('heading', { name: 'Simulated owner review' }).isVisible());
    assert.deepEqual([view.figures[0], view.states.length, view.job], ['$0.50', 3, job]);
    assert.deepEqual([view.overflow <= 0, view.small], [true, []]);

    await page.getByRole('button', { name: 'Raise limit to $0.53' }).click();
    await heading(page, 'Limit raised to $0.53').waitFor();
    view = await shown(page);
    // Approval alone: the limit moved, the blocked request is still blocked and nothing new was sent.
    assert.deepEqual(view.figures, ['$0.53', '$0.43', '$0.00', '$0.10']);
    assert.deepEqual(view.sent, ['Sent once', 'Sent once', 'Never sent']);
    assert.equal((await server(page, `/api/example/reviews/${job}`)).totalDispatches, 2);
    assert.deepEqual([view.overflow <= 0, view.small], [true, []]);

    await page.getByRole('button', { name: 'Send on the standard route' }).click();
    await heading(page, 'Job finished').waitFor();
    view = await shown(page);
    assert.equal(view.job, job);
    assert.deepEqual(view.figures, ['$0.53', '$0.53', '$0.00', '$0.00']);
    assert.deepEqual(view.states, ['Completed', 'Completed', 'Blocked', 'Completed']);
    assert.deepEqual(view.sent, ['Sent once', 'Sent once', 'Never sent', 'Sent once']);
    assert.match(view.text, /Calls sent: 3\. Requests refused before sending: 1\./);
    assert.match(view.text, /Fixture output\. No model ran\./);
    assert.doesNotMatch(view.text, /\b(null|undefined|NaN)\b|\[object/);

    // The page shows what the server holds for this job.
    await page.locator('#paper table').first().waitFor();
    // The statement opens with the ink mark and the name, and the image really loaded.
    assert.deepEqual(
      await page.locator('#paper .paper-brand').evaluate((line) => {
        const mark = line.querySelector('img');
        return [line.textContent, mark?.getAttribute('src'), (mark?.naturalWidth ?? 0) > 0, line === line.parentElement?.firstElementChild];
      }),
      ['Vesuna', '/assets/mark-ink.svg', true, true],
    );
    const statement = await server(page, `/api/example/jobs/${job}/statement`);
    assert.deepEqual([statement.jobId, statement.mode], [job, 'simulated']);
    assert.deepEqual(
      view.figures,
      [statement.limitMicros, statement.totals.confirmedMicros, statement.totals.heldMicros, statement.totals.availableMicros].map(usd),
    );
    assert.deepEqual(statement.limitHistory, [{ fromMicros: '500000', toMicros: '530000', policyVersion: 2 }]);
    assert.deepEqual(
      statement.operations.map((op: { dispatches: number }) => op.dispatches),
      [1, 1, 0, 1],
    );
    const paper = await page.locator('#paper').innerText();
    assert.match(paper, new RegExp(job));
    assert.match(paper, /Limit request 1\s+Approved\s+\$0\.50\s+\$0\.53/);
    assert.match(paper, /One request was blocked before it was sent\. It is not a charge\./);

    const json = JSON.parse(await saved(page, 'Download this statement as JSON'));
    assert.deepEqual([json.jobId, json.mode, json.limitMicros, json.operations.length], [job, 'simulated', '530000', 4]);
    const csv = (await saved(page, 'Download this statement as CSV')).trim().split('\r\n');
    assert.equal(csv.filter((row) => row.startsWith('operation,')).length, 4);
    assert.equal(csv.filter((row) => row.startsWith('limit_request,')).length, 1);
    for (const row of csv.slice(1)) assert.deepEqual(row.split(',').slice(1, 3), ['simulated', job]);

    // A reload returns to the same job, not to a new one.
    await page.reload();
    await heading(page, 'Job finished').waitFor();
    assert.equal((await shown(page)).job, job);

    view = await shown(page);
    assert.deepEqual([view.overflow <= 0, view.small], [true, []]);
    assert.deepEqual(errors, []);
    assert.deepEqual(
      requests.filter((url) => !url.startsWith(app.url) && !url.startsWith('blob:')),
      [],
    );
    await context.close();
  });
}

test('C34 owner review in the browser: a refusal keeps the $0.50 limit and sends nothing, and the operator can then stop the job', async (t) => {
  if (!browser) return t.skip(unavailable);
  const { context, page, errors } = await open();
  const job = await start(page);
  await page.getByRole('button', { name: 'Request $0.03 more' }).click();
  await page.getByRole('button', { name: 'Keep $0.50 limit' }).click();
  await heading(page, 'Owner kept the $0.50 limit').waitFor();
  let view = await shown(page);
  assert.deepEqual(view.figures, ['$0.50', '$0.43', '$0.00', '$0.07']);
  assert.deepEqual(view.sent, ['Sent once', 'Sent once', 'Never sent']);
  assert.ok(view.buttons.includes('Request $0.03 more'));
  await page.locator('#paper h4').waitFor();
  assert.match(await page.locator('#paper').innerText(), /Limit request 1\s+Refused\s+\$0\.50\s+\$0\.53/);
  const held = await server(page, `/api/example/reviews/${job}`);
  assert.deepEqual([held.limitMicros, held.policyVersion, held.totalDispatches, held.limitHistory], ['500000', 1, 2, []]);

  await page.getByRole('button', { name: 'Stop the job' }).click();
  await heading(page, 'Job stopped by the operator').waitFor();
  view = await shown(page);
  assert.deepEqual([view.job, view.buttons], [job, ['Start a new job']]);
  assert.equal((await server(page, `/api/example/jobs/${job}/statement`)).status, 'canceled');
  assert.deepEqual(errors, []);
  await context.close();
});

test('C34 route choice in the browser: no eligible route for a table, and a lower-cost route finishes the job without touching the limit', async (t) => {
  if (!browser) return t.skip(unavailable);
  const { context, page, errors } = await open(390, 844);
  await start(page, 'Table with the rows it used');
  let view = await shown(page);
  assert.match(view.text, /No eligible route\./);
  assert.match(view.text, /Compact route.*Cannot produce this output/);
  assert.match(view.text, /Partner route.*Not offered: outside the data policy/);
  assert.deepEqual(view.buttons, ['Request $0.03 more', 'Stop the job']);

  // After the owner raises the limit, the excluded route is still not offered.
  await page.getByRole('button', { name: 'Request $0.03 more' }).click();
  await page.getByRole('button', { name: 'Raise limit to $0.53' }).click();
  await heading(page, 'Limit raised to $0.53').waitFor();
  view = await shown(page);
  assert.match(view.text, /Partner route.*Not offered: outside the data policy/);
  assert.deepEqual(view.buttons, ['Send on the standard route', 'Send, but simulate a price change to $0.12', 'Stop the job']);

  // The simulated price change is refused under the new limit and asks for two more cents.
  await page.getByRole('button', { name: 'Send, but simulate a price change to $0.12' }).click();
  await heading(page, 'Blocked again: the price changed').waitFor();
  view = await shown(page);
  assert.deepEqual(view.sent, ['Sent once', 'Sent once', 'Never sent', 'Never sent']);
  assert.ok(view.buttons.includes('Request $0.02 more'));
  await context.close();

  const second = await open(390, 844);
  const job = await start(second.page);
  view = await shown(second.page);
  assert.match(view.text, /Compact route · Recommended.*Fits the balance/);
  assert.match(view.text, /No quality comparison between routes has been run\./);
  await second.page.getByRole('button', { name: 'Send on the compact route' }).click();
  await heading(second.page, 'Job finished').waitFor();
  view = await shown(second.page);
  assert.deepEqual([view.job, view.figures], [job, ['$0.50', '$0.48', '$0.00', '$0.02']]);
  assert.deepEqual(view.sent, ['Sent once', 'Sent once', 'Never sent', 'Sent once']);
  assert.deepEqual([...errors, ...second.errors], []);
  await second.context.close();
});

test('C34 owner review in the browser: a lost reply is retried as the same request, and a job that moved on is shown as it is', async (t) => {
  if (!browser) return t.skip(unavailable);
  const { context, page } = await open();
  const job = await start(page);
  await page.getByRole('button', { name: 'Request $0.03 more' }).click();
  await heading(page, 'Waiting for the owner').waitFor();

  // The approval reaches the server but its reply is lost.
  let dropped = 0;
  await page.route('**/decisions', async (route) => {
    if (dropped++ === 0) {
      await route.fetch();
      await route.abort();
    } else await route.continue();
  });
  await page.getByRole('button', { name: 'Raise limit to $0.53' }).click();
  await page.getByRole('alert').getByText('The server could not be reached.').waitFor();
  await page.getByRole('button', { name: 'Try again' }).click();
  await heading(page, 'Limit raised to $0.53').waitFor();
  await page.unroute('**/decisions');
  const once = await server(page, `/api/example/reviews/${job}`);
  assert.deepEqual([once.limitMicros, once.limitHistory.length, once.totalDispatches], ['530000', 1, 2]);

  // Another tab finishes the job. This page still offers to send, and is told the job moved on.
  const other = await context.newPage();
  await other.goto(`${app.url}/review`);
  // Tab storage is not shared, so the second tab is pointed at the job the way a restored tab would be.
  await other.evaluate((id) => sessionStorage.setItem('jb-review-job', id), job);
  await other.reload();
  await other.locator('#result').getByRole('heading', { name: 'Limit raised to $0.53' }).waitFor();
  await other.getByRole('button', { name: 'Send on the standard route' }).click();
  await other.locator('#result').getByRole('heading', { name: 'Job finished' }).waitFor();
  await page.getByRole('button', { name: 'Send on the standard route' }).click();
  await page.getByRole('alert').getByText('The job had already moved on, so that choice was not applied.').waitFor();
  await heading(page, 'Job finished').waitFor();
  const final = await server(page, `/api/example/reviews/${job}`);
  assert.deepEqual([final.operations.length, final.totalDispatches, final.totals.confirmedMicros], [4, 3, '530000']);
  await context.close();
});
