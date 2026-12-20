import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { MARKET_BRIEF } from '../src/fixtures/market-brief.ts';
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
  for (const path of ['/', '/proof']) {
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
  for (const name of ['app.css', 'shared.js', 'sandbox.js', 'status.js', 'proof.js']) {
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
