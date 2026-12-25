import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forward, isOverloaded, OVERLOAD_RETRY_SECONDS } from '../src/cloudflare/overload.ts';

const refused = () => Object.assign(new Error('Durable Object is overloaded. Requests queued for too long.'), { overloaded: true, retryable: false });

test('an answer from the ledger passes through unchanged', async () => {
  const answer = Response.json({ ok: true }, { status: 201 });
  assert.equal(await forward(async () => answer), answer);
});

test('a request the platform refused as overloaded is answered 503 with a time to wait', async () => {
  const response = await forward(async () => {
    throw refused();
  });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('retry-after'), String(OVERLOAD_RETRY_SECONDS));
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = (await response.json()) as { error: { code: string; message: string } };
  assert.equal(body.error.code, 'overloaded');
  assert.match(body.error.message, /send it again/);
});

test('the overload is recognised by its flag or by its message alone', () => {
  assert.equal(isOverloaded({ overloaded: true }), true);
  assert.equal(isOverloaded(new Error('Durable Object is overloaded. Too many requests queued.')), true);
  assert.equal(isOverloaded(new Error('Network connection lost.')), false);
  assert.equal(isOverloaded({ overloaded: 'yes' }), false);
  assert.equal(isOverloaded(null), false);
  assert.equal(isOverloaded('Durable Object is overloaded'), false);
});

test('any other failure is not turned into a retry answer', async () => {
  await assert.rejects(
    forward(async () => {
      throw new TypeError('broken');
    }),
    TypeError,
  );
});
