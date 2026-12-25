import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type RecoveryStorage, recovery } from '../src/cloudflare/recovery.ts';

const KEY = 'k'.repeat(40);
function fake() {
  const calls: string[] = [];
  let restarts = 0;
  const storage: RecoveryStorage = {
    getCurrentBookmark: async () => 'now-mark',
    getBookmarkForTime: async (time) => {
      if (new Date(time).getUTCFullYear() < 2026) throw new Error('out of range');
      return `mark-${new Date(time).toISOString()}`;
    },
    onNextSessionRestoreBookmark: async (bookmark) => {
      if (bookmark === 'not-a-bookmark') throw new Error('invalid');
      calls.push(bookmark);
      return 'undo-mark';
    },
  };
  const ask = (path: string, key: string | undefined, init: RequestInit = {}, bearer: string | null = KEY) =>
    recovery(
      new Request(`https://ledger.test${path}`, { ...init, headers: bearer === null ? {} : { authorization: `Bearer ${bearer}` } }),
      storage,
      () => {
        restarts += 1;
      },
      key,
    );
  return { ask, calls, restarts: () => restarts };
}

test('recovery leaves application paths alone', async () => {
  const { ask } = fake();
  assert.equal(await ask('/status', KEY), null);
  assert.equal(await ask('/v1/workspace', KEY), null);
});

test('recovery does not exist without a key, or with a short one', async () => {
  const { ask, calls } = fake();
  for (const key of [undefined, '', 'short-key']) {
    assert.equal((await ask('/_recovery/bookmark', key, {}, key ?? ''))?.status, 404);
    const restore = await ask('/_recovery/restore', key, { method: 'POST', body: JSON.stringify({ bookmark: 'x' }) }, key ?? '');
    assert.equal(restore?.status, 404);
  }
  assert.deepEqual(calls, []);
});

test('recovery refuses a missing or wrong key and restores nothing', async () => {
  const { ask, calls, restarts } = fake();
  const body = { method: 'POST', body: JSON.stringify({ bookmark: 'x' }) };
  assert.equal((await ask('/_recovery/restore', KEY, body, null))?.status, 401);
  assert.equal((await ask('/_recovery/restore', KEY, body, `${KEY}x`))?.status, 401);
  assert.equal((await ask('/_recovery/bookmark', KEY, {}, 'k'.repeat(39)))?.status, 401);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(calls, []);
  assert.equal(restarts(), 0);
});

test('recovery gives a bookmark for now and for a past time', async () => {
  const { ask } = fake();
  assert.equal((await (await ask('/_recovery/bookmark', KEY))?.json())?.bookmark, 'now-mark');
  const past = await ask('/_recovery/bookmark?at=2026-12-25T04:00:00Z', KEY);
  assert.equal((await past?.json())?.bookmark, 'mark-2026-12-25T04:00:00.000Z');
  assert.equal((await ask('/_recovery/bookmark?at=yesterday', KEY))?.status, 400);
});

test('recovery restores to a bookmark, returns the undo bookmark and restarts once', async () => {
  const { ask, calls, restarts } = fake();
  assert.equal((await ask('/_recovery/restore', KEY, { method: 'POST', body: '{}' }))?.status, 400);
  const answer = await ask('/_recovery/restore', KEY, { method: 'POST', body: JSON.stringify({ bookmark: 'then' }) });
  assert.equal(answer?.status, 202);
  assert.equal((await answer?.json())?.undoBookmark, 'undo-mark');
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.deepEqual(calls, ['then']);
  assert.equal(restarts(), 1);
});

test('recovery answers 422 when the platform has no point for a time or refuses a bookmark', async () => {
  const { ask, restarts } = fake();
  assert.equal((await ask('/_recovery/bookmark?at=2020-01-01T00:00:00Z', KEY))?.status, 422);
  assert.equal((await ask('/_recovery/restore', KEY, { method: 'POST', body: JSON.stringify({ bookmark: 'not-a-bookmark' }) }))?.status, 422);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(restarts(), 0);
});
