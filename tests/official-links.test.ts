import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { abiString, parseListing, withToken } from '../scripts/fill-after-launch.ts';

const FILE = readFileSync(new URL('../web/official.json', import.meta.url), 'utf8');
const ADDRESS = `0x${'Ab'.repeat(20)}`;

test('the published record names the site, the accounts and at most one contract', () => {
  const record = JSON.parse(FILE);
  assert.equal(record.website, 'https://vesuna.app');
  assert.equal(record.x, 'https://x.com/useVesuna');
  assert.equal(record.github, 'https://github.com/vesuna/vesuna');
  if (record.token === null) assert.deepEqual(record.contracts, []);
  else {
    assert.match(record.token.ca, /^0x[0-9a-f]{40}$/);
    assert.match(record.token.ticker, /^[A-Z0-9]{2,12}$/);
    assert.deepEqual(record.contracts, [record.token.ca]);
  }
});

test('a listing is accepted only as an address, a short ticker and an https chart', () => {
  assert.deepEqual(parseListing(ADDRESS, '$ves', undefined), { ca: ADDRESS.toLowerCase(), ticker: 'VES', chart: null });
  assert.deepEqual(parseListing(ADDRESS, 'VES', 'https://example.com/chart'), { ca: ADDRESS.toLowerCase(), ticker: 'VES', chart: 'https://example.com/chart' });
  assert.equal(typeof parseListing(undefined, 'VES', undefined), 'string');
  assert.equal(typeof parseListing(ADDRESS, undefined, undefined), 'string');
  assert.equal(typeof parseListing(`${ADDRESS}0`, 'VES', undefined), 'string');
  assert.equal(typeof parseListing('vesuna.eth', 'VES', undefined), 'string');
  assert.equal(typeof parseListing(ADDRESS, 'not a ticker', undefined), 'string');
  assert.equal(typeof parseListing(ADDRESS, 'VES', 'http://example.com'), 'string');
  assert.equal(typeof parseListing(ADDRESS, 'VES', 'https://example.com/"><script>'), 'string');
});

test('setting and clearing the token changes only the token fields', () => {
  const token = { ticker: 'VES', ca: ADDRESS.toLowerCase(), chart: null, added: '2026-01-01T00:00:00Z' };
  const filled = JSON.parse(withToken(FILE, token));
  assert.deepEqual(filled.token, token);
  assert.deepEqual(filled.contracts, [token.ca]);
  assert.equal(filled.website, 'https://vesuna.app');
  const cleared = JSON.parse(withToken(JSON.stringify(filled), null));
  assert.equal(cleared.token, null);
  assert.deepEqual(cleared.contracts, []);
  assert.equal(cleared.x, filled.x);
});

test('a contract string is read in both the dynamic and the fixed form', () => {
  const dynamic = `0x${'0'.repeat(62)}20${'0'.repeat(62)}03${Buffer.from('VES').toString('hex').padEnd(64, '0')}`;
  assert.equal(abiString(dynamic), 'VES');
  assert.equal(abiString(`0x${Buffer.from('VES').toString('hex').padEnd(64, '0')}`), 'VES');
});
