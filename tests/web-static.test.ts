import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { MARKET_BRIEF } from '../src/fixtures/market-brief.ts';
import { OWNER_REVIEW } from '../src/fixtures/owner-review.ts';
import { openDb } from './helpers.ts';
import { startApp, type TestApp } from './http-helpers.ts';

const db = openDb();
let app: TestApp;
before(async () => {
  app = await startApp(db);
});
after(async () => {
  await app.close();
  await db.end();
});

test('pages are served with a policy that allows only their own files', async () => {
  for (const path of ['/', '/review', '/proof']) {
    const page = await fetch(`${app.url}${path}`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type') ?? '', /^text\/html/);
    const csp = page.headers.get('content-security-policy') ?? '';
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|https?:/);
    const html = await page.text();
    assert.doesNotMatch(html, /https?:\/\//, 'no page references another origin');
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)|\son[a-z]+=|style="/, 'no inline script, handler or style');
    assert.equal(html.match(/<h1[ >]/g)?.length, 1);
  }
});

test('only the listed assets are served, and API responses keep the strict policy', async () => {
  for (const name of ['app.css', 'shared.js', 'sandbox.js', 'review.js', 'status.js', 'proof.js']) {
    const asset = await fetch(`${app.url}/assets/${name}`);
    assert.equal(asset.status, 200, name);
    assert.doesNotMatch(await asset.text(), /https?:\/\/(?!local)/, `${name} references no other origin`);
  }
  for (const path of ['/assets/missing.js', '/assets/..%2Fpackage.json', '/assets/%2e%2e/package.json', '/package.json', '/web/index.html']) {
    assert.equal((await fetch(`${app.url}${path}`)).status, 404, path);
  }
  const api = await fetch(`${app.url}/api/proof`);
  assert.equal(api.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'");
});

test('/status answers a browser with the page and everything else with JSON', async () => {
  const page = await fetch(`${app.url}/status`, { headers: { accept: 'text/html,application/xhtml+xml' } });
  assert.match(page.headers.get('content-type') ?? '', /^text\/html/);
  const data = await fetch(`${app.url}/status`);
  assert.match(data.headers.get('content-type') ?? '', /^application\/json/);
  assert.equal(((await data.json()) as { mode: string }).mode, 'sandbox');
});

test('the planned steps come from the scenario the server runs', async () => {
  const scenario = (await (await fetch(`${app.url}/api/sandbox/scenario`)).json()) as { mode: string; steps: { label: string; quotedMaxMicros: string }[] };
  assert.equal(scenario.mode, 'sandbox');
  assert.deepEqual(
    scenario.steps.map((step) => [step.label, step.quotedMaxMicros]),
    MARKET_BRIEF.steps.map((step) => [step.label, step.maxMicros.toString()]),
  );
});

test('the figures written into the two headlines are the ones the fixtures produce', async () => {
  const cents = (micros: bigint) => `${micros / 10_000n}¢`;
  const [model, data, followUp] = MARKET_BRIEF.steps;
  const used = model!.simulatedChargeMicros + data!.simulatedChargeMicros;
  const start = OWNER_REVIEW.startLimitMicros;
  const preferred = OWNER_REVIEW.routes[0]!;
  assert.deepEqual([preferred.maxMicros, preferred.tool], [followUp!.maxMicros, followUp!.tool]);
  const shortfall = preferred.maxMicros - (start - used);

  const compare = await (await fetch(`${app.url}/`)).text();
  assert.ok(compare.includes(`<h1>The first two calls cost ${cents(used)}. <em>Will the third go through?</em></h1>`));
  assert.ok(compare.includes(`share a ${cents(start)} budget. The next call needs ${cents(preferred.maxMicros)}.`));
  assert.ok(compare.includes(`type="submit">Test the ${cents(start)} limit</button>`));

  const review = await (await fetch(`${app.url}/review`)).text();
  assert.ok(review.includes(`<h1>The first ${cents(start)} are approved. <em>The next ${cents(shortfall)} are your call.</em></h1>`));
  assert.ok(review.includes(`has used ${cents(used)} of a ${cents(start)} budget. Its next call needs ${cents(preferred.maxMicros)}.`));
  assert.ok(review.includes(`Try the ${cents(shortfall)} decision</button>`));
  // The two demos say what they are: one compares separate jobs, the other keeps one job.
  assert.match(compare, /Each run here is a separate job with its own limit\. Nothing is approved or raised on this page\./);
  assert.match(review, /inside one disposable sandbox job/);
});

test('every page carries the one brand name, its mark and its tab icon, and the images are plain SVG', async () => {
  for (const path of ['/', '/review', '/proof', '/status']) {
    const html = await (await fetch(`${app.url}${path}`, { headers: { accept: 'text/html' } })).text();
    assert.match(html, /<a class="home" href="\/"><img src="\/assets\/mark\.svg" alt="" width="28" height="28" \/>Vesuna<\/a>/, path);
    assert.match(html, /<link rel="icon" href="\/assets\/favicon\.svg" type="image\/svg\+xml" \/>/, path);
    assert.match(html, /<title>[^<]*Vesuna[^<]*<\/title>/, path);
    assert.doesNotMatch(html, /Job budget\b(?!s for AI agents)/, path);
  }
  for (const name of ['mark.svg', 'favicon.svg']) {
    const image = await fetch(`${app.url}/assets/${name}`);
    assert.equal(image.status, 200, name);
    assert.equal(image.headers.get('content-type'), 'image/svg+xml', name);
    const svg = await image.text();
    assert.doesNotMatch(svg, /<script|href=|<image|<foreignObject|\son[a-z]+=/i, `${name} holds shapes only`);
  }
});
