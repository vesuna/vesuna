import type { IncomingMessage } from 'node:http';
import { type Reply, type Route, route } from './http.ts';

/** Where pages and assets come from: the web folder on a server, the asset store on Cloudflare. Names are relative to web/. */
export interface Files {
  read(name: string): Promise<Uint8Array>;
}

// Pages load only their own files: no inline script, no third-party origin, no framing.
const PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; media-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const ASSETS: Record<string, string> = {
  'lighthouse-alternate.webp': 'image/webp',
  'lighthouse.webp': 'image/webp',
  'lighthouse.mp3': 'audio/mpeg',
  'deepgram-voice.mp3': 'audio/mpeg',
  'replicate-cover.webp': 'image/webp',
  'headland.webp': 'image/webp',
  'summit.webp': 'image/webp',
  'beacon.webp': 'image/webp',
  'newsreader.woff2': 'font/woff2',
  'newsreader-italic.woff2': 'font/woff2',
  'inter.woff2': 'font/woff2',
  'guide.css': 'text/css; charset=utf-8',
  'explore.js': 'text/javascript; charset=utf-8',
  'docs.js': 'text/javascript; charset=utf-8',
  'guide.js': 'text/javascript; charset=utf-8',
  'developers.js': 'text/javascript; charset=utf-8',
  'console.css': 'text/css; charset=utf-8',
  'console.js': 'text/javascript; charset=utf-8',
  'report.vtt': 'text/vtt; charset=utf-8',
  'app.css': 'text/css; charset=utf-8',
  'motion.js': 'text/javascript; charset=utf-8',
  'shared.js': 'text/javascript; charset=utf-8',
  'budget.js': 'text/javascript; charset=utf-8',
  'simulator.js': 'text/javascript; charset=utf-8',
  'simulator.css': 'text/css; charset=utf-8',
  'review.js': 'text/javascript; charset=utf-8',
  'status.js': 'text/javascript; charset=utf-8',
  'moth-paid.json': 'application/json; charset=utf-8',
  'run-history.js': 'text/javascript; charset=utf-8',
  'proof.js': 'text/javascript; charset=utf-8',
  'links.js': 'text/javascript; charset=utf-8',
  'wallet.js': 'text/javascript; charset=utf-8',
  'signin.js': 'text/javascript; charset=utf-8',
  'select.js': 'text/javascript; charset=utf-8',
  'wallet-metamask.svg': 'image/svg+xml',
  'wallet-rabby.svg': 'image/svg+xml',
  'wallet-coinbase.svg': 'image/svg+xml',
  'wallet-trust.svg': 'image/svg+xml',
  'wallet-okx.svg': 'image/svg+xml',
  'wallet-phantom.svg': 'image/svg+xml',
  'wallet-rainbow.svg': 'image/svg+xml',
  'x.svg': 'image/svg+xml',
  'github.svg': 'image/svg+xml',
  'mark.svg': 'image/svg+xml',
  'favicon.svg': 'image/svg+xml',
  'mark-ink.svg': 'image/svg+xml',
  'preview.png': 'image/png',
};

/** Files are read per request. The set is fixed by the table above, so a path can never reach outside web/. */
async function file(files: Files, name: string, contentType: string): Promise<Reply> {
  const bytes = await files.read(name);
  return { status: 200, bytes, contentType, headers: { 'cache-control': 'no-cache' } };
}

// Safari probes the first two bytes before it decides whether it can play the clip.
async function video(files: Files, name: 'veil' | 'report', range?: string): Promise<Reply> {
  const clip = await files.read(`assets/${name}.mp4`);
  const size = clip.length;
  const headers = { 'accept-ranges': 'bytes', 'cache-control': 'no-cache' };
  const match = /^bytes=(\d+)-(\d*)$/.exec(range ?? '');
  if (!match) return { status: 200, contentType: 'video/mp4', bytes: clip, headers: { ...headers, 'content-length': String(size) } };
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start > end) return { status: 416, text: '', headers: { ...headers, 'content-range': `bytes */${size}` } };
  return {
    status: 206,
    contentType: 'video/mp4',
    bytes: clip.subarray(start, end + 1),
    headers: { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) },
  };
}

/** Link-preview tags need full addresses. The origin comes from configuration only, never from the request. */
async function page(files: Files, name: string, origin: string): Promise<Reply> {
  let text = new TextDecoder().decode(await files.read(name)).replaceAll('{{origin}}', origin);
  if (text.includes('{{contractLink}}')) {
    let link = '';
    try {
      const record = JSON.parse(new TextDecoder().decode(await files.read('official.json')));
      const ca = record.token?.ca;
      if (
        record.token?.ticker === 'VESUNA' &&
        typeof ca === 'string' &&
        /^0x[0-9a-f]{40}$/.test(ca) &&
        record.contracts?.length === 1 &&
        record.contracts[0] === ca
      ) {
        link = `<a href="https://robinhoodchain.blockscout.com/address/${ca}" title="Robinhood Chain contract ${ca}" rel="noreferrer">$VESUNA ${ca.slice(0, 6)}…${ca.slice(-4)}</a>`;
      }
    } catch {
      link = '';
    }
    text = text.replace('{{contractLink}}', link);
  }
  return { status: 200, text, contentType: 'text/html; charset=utf-8', headers: { 'cache-control': 'no-cache', 'content-security-policy': PAGE_CSP } };
}

/** Accepts only a bare http(s) origin, so nothing else can end up inside the page markup. */
export function publicOrigin(value: string | undefined): string {
  if (!value) return '';
  const url = new URL(value);
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.origin !== value.replace(/\/$/, '')) {
    throw new Error('PUBLIC_ORIGIN must be a scheme and host only, for example https://example.com');
  }
  return url.origin;
}

export const wantsHtml = (req: IncomingMessage): boolean => (req.headers.accept ?? '').includes('text/html');

export function staticRoutes(files: Files, configuredOrigin?: string): { routes: Route[]; status: () => Promise<Reply> } {
  const origin = publicOrigin(configuredOrigin);
  const routes = [
    route('GET', '/', () => page(files, 'index.html', origin)),
    route('GET', '/example', () => page(files, 'example.html', origin)),
    route('GET', '/simulator', () => page(files, 'simulator.html', origin)),
    route('GET', '/review', () => page(files, 'review.html', origin)),
    route('GET', '/proof', () => page(files, 'proof.html', origin)),
    route('GET', '/assets/veil\\.mp4', ({ req }) => video(files, 'veil', req.headers.range)),
    route('GET', '/assets/report\\.mp4', ({ req }) => video(files, 'report', req.headers.range)),
    route('GET', '/docs', () => page(files, 'docs.html', origin)),
    route('GET', '/developers', () => page(files, 'developers.html', origin)),
    route('GET', '/dashboard', () => page(files, 'app.html', origin)),
    // The dashboard lived at /app before. Links to the old address still arrive.
    route('GET', '/app', async () => ({ status: 308, json: { moved: '/dashboard' }, headers: { location: '/dashboard' } })),
    route('GET', '/links', () => page(files, 'links.html', origin)),
    route('GET', '/releases\\.xml', () => file(files, 'releases.xml', 'application/rss+xml; charset=utf-8')),
    route('GET', '/\\.well-known/vesuna\\.json', () => file(files, 'official.json', 'application/json; charset=utf-8')),
    ...Object.entries(ASSETS).map(([name, type]) => route('GET', `/assets/${name.replace('.', '\\.')}`, () => file(files, `assets/${name}`, type))),
  ];
  return { routes, status: () => page(files, 'status.html', origin) };
}
