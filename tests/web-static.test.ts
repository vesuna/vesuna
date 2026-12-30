import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { publicOrigin } from '../src/api/static.ts';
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
  for (const path of ['/', '/docs', '/developers', '/review', '/proof']) {
    const page = await fetch(`${app.url}${path}`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type') ?? '', /^text\/html/);
    const csp = page.headers.get('content-security-policy') ?? '';
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /font-src 'self'/);
    assert.match(csp, /media-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|https?:/);
    const html = await page.text();
    const markup =
      path === '/developers' || path === '/docs'
        ? html.replaceAll('git clone https://github.com/vesuna/vesuna.git', '').replace("const base = 'http://127.0.0.1:8787/v1/jobs';", '')
        : html;
    const hostedExample = path === '/docs' || path === '/developers';
    const profiles = ['https://github.com/vesuna/vesuna', 'https://x.com/useVesuna'];
    let checkedMarkup = hostedExample ? markup.replaceAll('https://vesuna.app/v1/jobs', '') : markup;
    if (path === '/' || path === '/links') {
      checkedMarkup = checkedMarkup.replace(/<a href="https:\/\/robinhoodchain\.blockscout\.com\/address\/0x[0-9a-f]{40}"/, '<a');
    }
    if (hostedExample) {
      const exampleLinks =
        path === '/docs'
          ? [
              'git clone --depth 1 https://github.com/vesuna/vesuna.git',
              'https://github.com/vesuna/vesuna/tree/main/examples/langchain',
              'https://github.com/vesuna/vesuna/issues/new?template=sdk-example.md',
            ]
          : ['langchain', 'openai-agents', 'vercel-ai'].map((slug) => 'https://github.com/vesuna/vesuna/tree/main/examples/' + slug);
      for (const link of exampleLinks) {
        assert.ok(checkedMarkup.includes(link));
        checkedMarkup = checkedMarkup.replace(link, '');
      }
      const packages = path === '/docs' ? ['vesuna-langchain'] : ['vesuna-langchain', 'vesuna-openai-agents', 'vesuna-vercel-ai'];
      for (const name of packages) {
        const command = 'npm install ' + name;
        assert.ok(checkedMarkup.includes(command));
        checkedMarkup = checkedMarkup.replace(command, '');
      }
    }
    if (path === '/developers') {
      for (const link of [
        'https://developers.cloudflare.com/workers-ai/get-started/rest-api/',
        'https://github.com/vesuna/vesuna/blob/main/docs/provider-starters.md',
        'https://github.com/vesuna/vesuna/blob/main/docs/frameworks.md',
      ]) {
        const anchor = '<a href="' + link + '">';
        assert.ok(checkedMarkup.includes(anchor));
        checkedMarkup = checkedMarkup.replace(anchor, '');
      }
    }
    for (const url of profiles) {
      const href = 'href="' + url + '"';
      assert.equal(markup.split(href).length - 1, 2, 'profile in the header and footer');
      checkedMarkup = checkedMarkup.replaceAll(href, '');
    }
    const receipt = 'https://github.com/vesuna/vesuna/tree/ec69e8ddd8a7c70f20df6251539cd77b0142c887/docs/live-run';
    if (path === '/proof') assert.ok(markup.includes(receipt));
    assert.doesNotMatch(checkedMarkup.replace(receipt, ''), /https?:\/\//);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)|\son[a-z]+=|style="/, 'no inline script, handler or style');
    assert.equal(html.match(/<h1[ >]/g)?.length, 1);
  }
});

test('illustrations and fonts load from the app with their correct file types', async () => {
  for (const name of ['summit.webp', 'beacon.webp', 'inter.woff2', 'newsreader.woff2', 'newsreader-italic.woff2']) {
    const asset = await fetch(`${app.url}/assets/${name}`);
    const font = name.endsWith('.woff2');
    assert.equal(asset.status, 200, name);
    assert.equal(asset.headers.get('content-type'), font ? 'font/woff2' : 'image/webp', name);
    const bytes = Buffer.from(await asset.arrayBuffer());
    const offset = font ? 0 : 8;
    assert.equal(bytes.toString('ascii', offset, offset + 4), font ? 'wOF2' : 'WEBP', name);
  }
});

for (const file of ['veil.mp4', 'report.mp4'])
  test(`${file} supports browser media probes and seeking`, async () => {
    const url = `${app.url}/assets/${file}`;
    const whole = await fetch(url);
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get('content-type'), 'video/mp4');
    const data = Buffer.from(await whole.arrayBuffer());
    assert.equal(data.toString('ascii', 4, 8), 'ftyp');
    const probe = await fetch(url, { headers: { range: 'bytes=0-1' } });
    assert.equal(probe.status, 206);
    assert.equal(probe.headers.get('content-range'), `bytes 0-1/${data.length}`);
    assert.deepEqual(Buffer.from(await probe.arrayBuffer()), data.subarray(0, 2));
    const tail = await fetch(url, { headers: { range: `bytes=${data.length - 12}-` } });
    assert.deepEqual(Buffer.from(await tail.arrayBuffer()), data.subarray(-12));
    const invalid = await fetch(url, { headers: { range: `bytes=${data.length}-` } });
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get('content-range'), `bytes */${data.length}`);
  });

test('only the listed assets are served, and API responses keep the strict policy', async () => {
  for (const name of ['app.css', 'guide.css', 'guide.js', 'developers.js', 'shared.js', 'motion.js', 'budget.js', 'review.js', 'status.js', 'proof.js']) {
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
  assert.equal(((await data.json()) as { mode: string }).mode, 'simulated');
});

test('the planned steps come from the scenario the server runs', async () => {
  const scenario = (await (await fetch(`${app.url}/api/example/scenario`)).json()) as { mode: string; steps: { label: string; quotedMaxMicros: string }[] };
  assert.equal(scenario.mode, 'simulated');
  assert.deepEqual(
    scenario.steps.map((step) => [step.label, step.quotedMaxMicros]),
    MARKET_BRIEF.steps.map((step) => [step.label, step.maxMicros.toString()]),
  );
});

test('the two example pages describe the budget and shortfall their fixtures produce', async () => {
  const usd = (micros: bigint) => `$${(Number(micros) / 1_000_000).toFixed(2)}`;
  const [model, data, followUp] = MARKET_BRIEF.steps;
  const used = model!.simulatedChargeMicros + data!.simulatedChargeMicros;
  const start = OWNER_REVIEW.startLimitMicros;
  const preferred = OWNER_REVIEW.routes[0]!;
  assert.deepEqual([preferred.maxMicros, preferred.tool], [followUp!.maxMicros, followUp!.tool]);
  const shortfall = preferred.maxMicros - (start - used);

  const landing = await (await fetch(`${app.url}/`)).text();
  assert.ok(landing.includes('<h1>Autonomous agents. <em>Controlled spending.</em></h1>'));
  assert.ok(landing.includes('href="/example"'));
  assert.ok(!landing.includes('/assets/budget.js'));
  const compare = await (await fetch(`${app.url}/example`)).text();
  assert.ok(compare.includes('<h1>What can your agent do <em>with $0.50?</em></h1>'));
  assert.ok(
    compare.includes(
      '<p class="lede">Give an AI task a spending limit. Your agent asks Vesuna before each paid step. A step that costs more than the task has left is blocked.</p>',
    ),
  );
  assert.ok(compare.includes(`Two calls use ${usd(used)} of a ${usd(start)} budget. The next call needs ${usd(preferred.maxMicros)}.`));
  assert.ok(compare.includes(`type="submit">Try a ${usd(start)} budget</button>`));

  const review = await (await fetch(`${app.url}/review`)).text();
  assert.ok(review.includes(`<h1>Your agent is ${usd(shortfall)} short. <em>Do you approve?</em></h1>`));
  assert.ok(review.includes(`has used ${usd(used)} of a ${usd(start)} budget. Its next call needs ${usd(preferred.maxMicros)}.`));
  assert.ok(review.includes(`Try the ${usd(shortfall)} decision</button>`));
  // The two example pages say what they are: one compares separate jobs, the other keeps one job.
  assert.match(compare, /Each run here is a separate job with its own limit\. Nothing is approved or raised on this page\./);
  assert.match(review, /inside one disposable example job/);
});

test('every page carries the one brand name, its mark and its tab icon, and the images are plain SVG', async () => {
  for (const path of ['/', '/docs', '/developers', '/review', '/proof', '/status', '/links']) {
    const html = await (await fetch(`${app.url}${path}`, { headers: { accept: 'text/html' } })).text();
    assert.match(html, /<a class="home" href="\/"><img src="\/assets\/mark\.svg" alt="" width="28" height="28" \/>Vesuna<\/a>/, path);
    assert.match(html, /<link rel="icon" href="\/assets\/favicon\.svg" type="image\/svg\+xml" \/>/, path);
    assert.match(html, /<title>[^<]*Vesuna[^<]*<\/title>/, path);
    assert.doesNotMatch(html, /Job budget\b(?!s for AI agents)/, path);
  }
  for (const name of ['mark.svg', 'favicon.svg', 'x.svg']) {
    const image = await fetch(`${app.url}/assets/${name}`);
    assert.equal(image.status, 200, name);
    assert.equal(image.headers.get('content-type'), 'image/svg+xml', name);
    const svg = await image.text();
    assert.doesNotMatch(svg, /<script|href=|<image|<foreignObject|\son[a-z]+=/i, `${name} holds shapes only`);
  }
});

test('every page carries link-preview tags, and the preview image is a 1200 by 630 PNG', async () => {
  const pages = {
    '/': 'Vesuna · The spending control layer for AI agents',
    '/example': 'Vesuna · Budget example',
    '/docs': 'Vesuna documentation',
    '/developers': 'Vesuna developer guide',
    '/review': 'Vesuna example: one job, one owner decision',
    '/proof': 'Proof: Vesuna',
    '/status': 'Status: Vesuna',
    '/links': 'Official links: Vesuna',
  };
  for (const [path, title] of Object.entries(pages)) {
    const html = await (await fetch(`${app.url}${path}`, { headers: { accept: 'text/html' } })).text();
    assert.ok(html.includes(`<title>${title}</title>`), path);
    assert.ok(html.includes(`<meta property="og:title" content="${title}" />`), `${path} preview title matches the page title`);
    // No public address is configured in tests, so the tags fall back to paths and no placeholder is left behind.
    assert.ok(html.includes(`<meta property="og:url" content="${path}" />`), path);
    assert.ok(html.includes('<meta property="og:image" content="/assets/preview.png" />'), path);
    assert.ok(html.includes('<meta name="twitter:card" content="summary_large_image" />'), path);
    assert.doesNotMatch(html, /\{\{|\}\}/, path);
    const description = /<meta property="og:description" content="([^"]+)"/.exec(html)?.[1] ?? '';
    assert.ok(description.length > 40 && description.length <= 200, `${path} description length ${description.length}`);
  }
  const image = await fetch(`${app.url}/assets/preview.png`);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  const bytes = Buffer.from(await image.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'PNG signature survives the response');
  assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [1200, 630]);
  assert.ok(bytes.length < 300_000, 'small enough for preview crawlers');
});

test('a configured public address makes the preview tags absolute, and anything but a bare origin is refused', async () => {
  const hosted = await startApp(db, { publicOrigin: 'https://vesuna.test' });
  try {
    const html = await (await fetch(`${hosted.url}/review`)).text();
    assert.ok(html.includes('<meta property="og:url" content="https://vesuna.test/review" />'));
    assert.ok(html.includes('<meta property="og:image" content="https://vesuna.test/assets/preview.png" />'));
  } finally {
    await hosted.close();
  }
  for (const bad of ['https://vesuna.test/path', 'javascript:alert(1)', 'https://vesuna.test"><script>', 'vesuna.test']) {
    assert.throws(() => publicOrigin(bad), bad);
  }
  assert.equal(publicOrigin('https://vesuna.test/'), 'https://vesuna.test');
  assert.equal(publicOrigin(undefined), '');
});

test('the ink mark for the statement is served as a plain one-color SVG', async () => {
  const image = await fetch(`${app.url}/assets/mark-ink.svg`);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/svg+xml');
  const svg = await image.text();
  assert.doesNotMatch(svg, /<script|href=|<image|<foreignObject|\son[a-z]+=|gradient/i);
  assert.deepEqual([...new Set(svg.match(/fill="[^"]+"/g))], ['fill="#100F0E"']);
});

test('the homepage links to a public RSS feed with release evidence', async () => {
  const home = await (await fetch(app.url)).text();
  assert.ok(home.includes('href="/releases.xml"'));
  const feed = await fetch(`${app.url}/releases.xml`);
  assert.equal(feed.status, 200);
  assert.ok(feed.headers.get('content-type')?.startsWith('application/rss+xml'));
  assert.ok((await feed.text()).includes('https://github.com/vesuna/vesuna/releases/tag/sdk-v0.1.1'));
});

test('the official record is served as JSON and the links page names it', async () => {
  const record = await fetch(`${app.url}/.well-known/vesuna.json`);
  assert.equal(record.status, 200);
  assert.match(record.headers.get('content-type') ?? '', /^application\/json/);
  const body = await record.json();
  assert.equal(body.website, 'https://vesuna.app');
  assert.ok('token' in body);
  for (const path of ['/', '/links']) {
    const source = await (await fetch(`${app.url}${path}`)).text();
    assert.ok(!source.includes('{{contractLink}}'));
    if (body.token?.ticker === 'VESUNA') assert.ok(source.includes(`https://robinhoodchain.blockscout.com/address/${body.token.ca}`));
  }
  const html = await (await fetch(`${app.url}/links`, { headers: { accept: 'text/html' } })).text();
  assert.ok(html.includes('href="/.well-known/vesuna.json"'));
  assert.ok(html.includes('You can use Vesuna without holding a project token.'));
  // Every page links to it from the footer.
  for (const path of ['/', '/docs', '/developers', '/review', '/proof', '/status', '/dashboard']) {
    const page = await (await fetch(`${app.url}${path}`, { headers: { accept: 'text/html' } })).text();
    assert.ok(page.includes('<a href="/links">Official links</a>'), path);
  }
});

test('the wallet picker and its logos are served from this site, and the logos are plain drawings', async () => {
  const page = await (await fetch(`${app.url}/dashboard`)).text();
  assert.ok(page.indexOf('/assets/wallet.js') < page.indexOf('/assets/console.js'), 'the picker loads before the console');
  const script = await fetch(`${app.url}/assets/wallet.js`);
  assert.equal(script.status, 200);
  const source = await script.text();
  // The picker asks a wallet for an account and a message signature, and for nothing that moves funds.
  assert.deepEqual([...source.matchAll(/request\(\{ method: '([a-zA-Z_]+)'/g)].map((found) => found[1]).sort(), ['eth_requestAccounts', 'personal_sign']);
  assert.doesNotMatch(source, /eth_sendTransaction|eth_signTypedData|wallet_switchEthereumChain|eth_sign'/);
  for (const id of ['metamask', 'rabby', 'coinbase', 'trust', 'okx', 'phantom', 'rainbow']) {
    assert.ok(source.includes(`id: '${id}'`), id);
    const logo = await fetch(`${app.url}/assets/wallet-${id}.svg`);
    assert.equal(logo.status, 200, id);
    assert.equal(logo.headers.get('content-type'), 'image/svg+xml');
    const drawing = await logo.text();
    assert.match(drawing, /<title>[^<]+<\/title>/);
    assert.doesNotMatch(drawing, /<script|<image|foreignObject|href=|\son[a-z]+=|<style|url\(\s*['"]?https?:/i, id);
  }
});

test('every page has the Sign in button in its header, hidden until the server says sign-in is offered', async () => {
  for (const path of ['/', '/dashboard', '/docs', '/developers', '/review', '/proof', '/status', '/links']) {
    const page = await (await fetch(`${app.url}${path}`, { headers: { accept: 'text/html' } })).text();
    const nav = page.slice(page.indexOf('id="site-nav"'), page.indexOf('</nav>', page.indexOf('id="site-nav"')));
    assert.match(nav, /<button type="button" class="nav-signin" id="nav-signin" hidden>Sign in<\/button>/, path);
    assert.match(nav, /<a class="nav-account" id="nav-account" href="\/dashboard" hidden>Your account<\/a>/, path);
    assert.ok(page.indexOf('/assets/wallet.js') > 0 && page.indexOf('/assets/wallet.js') < page.indexOf('/assets/signin.js'), path);
  }
  assert.equal((await fetch(`${app.url}/assets/signin.js`)).status, 200);
  // The picker opens on every page, so its styles live in the stylesheet every page loads.
  assert.match(await (await fetch(`${app.url}/assets/app.css`)).text(), /\.wallet-dialog \{/);
  // This server has no open sign-up, so the header is told to keep the button hidden.
  assert.deepEqual(await (await fetch(`${app.url}/v1/wallet/session`)).json(), { available: false, signedIn: false });
});

test('pages with a dropdown load the script that draws it in the site style', async () => {
  for (const path of ['/review', '/dashboard']) {
    const page = await (await fetch(`${app.url}${path}`, { headers: { accept: 'text/html' } })).text();
    assert.match(page, /<select /, path);
    assert.match(page, /<script src="\/assets\/select\.js" defer><\/script>/, path);
  }
  assert.equal((await fetch(`${app.url}/assets/select.js`)).status, 200);
  assert.match(await (await fetch(`${app.url}/assets/app.css`)).text(), /\.vselect-button \{/);
});

test('the workspace page carries the dashboard a signed-in workspace sees', async () => {
  const page = await (await fetch(`${app.url}/dashboard`, { headers: { accept: 'text/html' } })).text();
  assert.match(page, /<aside class="dash-side">/);
  // The menu sits outside the signed-in block, so a wallet with no workspace open gets the dashboard too.
  assert.ok(page.indexOf('<aside class="dash-side">') < page.indexOf('id="signed-out"'));
  assert.match(page, /data-go="workspaces"/);
  // Ten menu entries, each with a drawn icon that a screen reader skips.
  assert.equal(page.match(/<svg class="dash-icon"[^>]*aria-hidden="true"/g)?.length, 10);
  for (const pane of ['overview', 'jobs', 'new', 'access', 'code']) {
    assert.match(page, new RegExp(`data-go="${pane}"`), pane);
    assert.match(page, new RegExp(`data-pane="${pane}"`), pane);
  }
  const css = await (await fetch(`${app.url}/assets/console.css`)).text();
  // The shoreline stays behind the dashboard instead of being hidden with the header.
  assert.match(css, /body\.dash::before \{\s*position: fixed;[^}]*var\(--shore-art\)/);
  // The site header and footer step aside only while a workspace is open.
  assert.match(css, /body\.dash \.site-header,\s*body\.dash \.site-footer/);
  assert.match(css, /\.dash-side \{\s*display: none;/);
});

test('the old /app address redirects to the dashboard', async () => {
  const old = await fetch(`${app.url}/app`, { redirect: 'manual' });
  assert.equal(old.status, 308);
  assert.equal(old.headers.get('location'), '/dashboard');
});
