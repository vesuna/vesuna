import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { type Reply, type Route, route } from './http.ts';

const WEB = new URL('../../web/', import.meta.url);

// Pages load only their own files: no inline script, no third-party origin, no framing.
const PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; media-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const ASSETS: Record<string, string> = {
  'summit.webp': 'image/webp',
  'beacon.webp': 'image/webp',
  'newsreader.woff2': 'font/woff2',
  'newsreader-italic.woff2': 'font/woff2',
  'inter.woff2': 'font/woff2',
  'app.css': 'text/css; charset=utf-8',
  'motion.js': 'text/javascript; charset=utf-8',
  'shared.js': 'text/javascript; charset=utf-8',
  'sandbox.js': 'text/javascript; charset=utf-8',
  'review.js': 'text/javascript; charset=utf-8',
  'status.js': 'text/javascript; charset=utf-8',
  'proof.js': 'text/javascript; charset=utf-8',
  'mark.svg': 'image/svg+xml',
  'favicon.svg': 'image/svg+xml',
  'mark-ink.svg': 'image/svg+xml',
  'preview.png': 'image/png',
};

/** Files are read per request. The set is fixed by the table above, so a path can never reach outside web/. */
function file(name: string, contentType: string): Reply {
  const bytes = readFileSync(new URL(name, WEB));
  return { status: 200, bytes, contentType, headers: { 'cache-control': 'no-cache' } };
}

// Safari probes the first two bytes before it decides whether it can play the clip.
function veil(range?: string): Reply {
  const clip = readFileSync(new URL('assets/veil.mp4', WEB));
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
function page(name: string, origin: string): Reply {
  const text = readFileSync(new URL(name, WEB), 'utf8').replaceAll('{{origin}}', origin);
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

export function staticRoutes(configuredOrigin?: string): { routes: Route[]; status: () => Reply } {
  const origin = publicOrigin(configuredOrigin);
  const routes = [
    route('GET', '/', async () => page('index.html', origin)),
    route('GET', '/review', async () => page('review.html', origin)),
    route('GET', '/proof', async () => page('proof.html', origin)),
    route('GET', '/assets/veil\\.mp4', async ({ req }) => veil(req.headers.range)),
    ...Object.entries(ASSETS).map(([name, type]) => route('GET', `/assets/${name.replace('.', '\\.')}`, async () => file(`assets/${name}`, type))),
  ];
  return { routes, status: () => page('status.html', origin) };
}
