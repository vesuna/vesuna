import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { type Reply, type Route, route } from './http.ts';

const WEB = new URL('../../web/', import.meta.url);

// Pages load only their own files: no inline script, no third-party origin, no framing.
const PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const ASSETS: Record<string, string> = {
  'app.css': 'text/css; charset=utf-8',
  'shared.js': 'text/javascript; charset=utf-8',
  'sandbox.js': 'text/javascript; charset=utf-8',
  'review.js': 'text/javascript; charset=utf-8',
  'status.js': 'text/javascript; charset=utf-8',
  'proof.js': 'text/javascript; charset=utf-8',
  'mark.svg': 'image/svg+xml',
  'favicon.svg': 'image/svg+xml',
};

/** Files are read per request. The set is fixed by the table above, so a path can never reach outside web/. */
function file(name: string, contentType: string, headers: Record<string, string> = {}): Reply {
  return { status: 200, text: readFileSync(new URL(name, WEB), 'utf8'), contentType, headers: { 'cache-control': 'no-cache', ...headers } };
}

const page = (name: string) => file(name, 'text/html; charset=utf-8', { 'content-security-policy': PAGE_CSP });

export const wantsHtml = (req: IncomingMessage): boolean => (req.headers.accept ?? '').includes('text/html');

export function staticRoutes(): { routes: Route[]; status: () => Reply } {
  const routes = [
    route('GET', '/', async () => page('index.html')),
    route('GET', '/review', async () => page('review.html')),
    route('GET', '/proof', async () => page('proof.html')),
    ...Object.entries(ASSETS).map(([name, type]) => route('GET', `/assets/${name.replace('.', '\\.')}`, async () => file(`assets/${name}`, type))),
  ];
  return { routes, status: () => page('status.html') };
}
