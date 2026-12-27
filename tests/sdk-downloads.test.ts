import assert from 'node:assert/strict';
import { test } from 'node:test';
import { downloadWindow } from '../src/api/sdk.ts';

test('npm unavailable and mismatched reports are distinct from a real zero', async () => {
  const name = 'vesuna-langchain';
  const data = { start: '2026-12-01', end: '2026-12-07', downloads: 0 };
  assert.deepEqual(await downloadWindow(name, async () => Response.json({ ...data, package: name })), data);
  assert.equal(await downloadWindow(name, async () => Response.json({ ...data, package: 'another' })), null);
  assert.equal(await downloadWindow(name, async () => new Response(null, { status: 404 })), null);
  assert.equal(
    await downloadWindow(name, async () => {
      throw Error('offline');
    }),
    null,
  );
});
