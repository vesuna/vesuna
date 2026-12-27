import assert from 'node:assert/strict';
import test from 'node:test';
import { runVoice } from '../scripts/voice.ts';
import { openDb } from './helpers.ts';
import { startApp } from './http-helpers.ts';

test('voice starter calls the provider once, isolates credentials and stops at the task limit', async (t) => {
  const db = openDb();
  const app = await startApp(db, { selfServe: true });
  t.after(async () => {
    await app.close();
    await db.end();
  });
  const { tokens } = await (
    await fetch(app.url + '/v1/workspaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Vesuna team: voice' }),
    })
  ).json();
  let calls = 0;
  const send: typeof fetch = async (url, init) => {
    const u = new URL(String(url));
    const headers = new Headers(init?.headers);
    if (u.origin === 'https://vesuna.app') {
      assert.equal(headers.has('xi-api-key'), false);
      return fetch(app.url + u.pathname, init);
    }
    assert.equal(u.origin, 'https://api.elevenlabs.io');
    assert.equal(headers.has('authorization'), false);
    assert.equal(headers.get('xi-api-key'), 'voice-key');
    calls++;
    return new Response('audio', { headers: { 'request-id': 'demo-record', 'character-cost': '19', 'content-type': 'audio/mpeg' } });
  };
  const result = await runVoice(tokens.operator, 'voice-key', send, () => {});
  assert.equal(calls, 1);
  assert.equal(result.second, 'blocked');
  assert.equal(result.reportedMicros, '1520');
  const job = await (await fetch(app.url + '/v1/jobs/' + result.jobId + '/statement', { headers: { authorization: 'Bearer ' + tokens.operator } })).json();
  assert.deepEqual(
    job.operations.map((o: { state: string; dispatches: number }) => [o.state, o.dispatches]),
    [
      ['settled', 1],
      ['denied', 0],
    ],
  );
});
test('no provider dispatch on a replay, denial, or missing credentials', async () => {
  for (const patch of [{ replayed: true }, { decision: 'blocked' }, { heldMicros: '0' }]) {
    let calls = 0;
    const send: typeof fetch = async (url) => {
      calls++;
      assert.equal(new URL(String(url)).hostname, 'vesuna.app');
      return Response.json(
        calls === 1
          ? { jobId: 'job-one' }
          : {
              decision: 'allowed',
              state: 'dispatching',
              heldMicros: '1520',
              destination: { provider: 'elevenlabs' },
              replayed: false,
              operationId: 'operation-one',
              ...patch,
            },
        { status: 201 },
      );
    };
    await assert.rejects(
      runVoice('operator', 'voice', send, () => {}),
      /No fresh reservation/,
    );
    assert.equal(calls, 2);
    await assert.rejects(runVoice('', 'voice', send), /Set VESUNA/);
    assert.equal(calls, 2);
  }
});

test('Workers AI reports rounded usage and never retries a missing receipt', async () => {
  const { runInference } = await import('../scripts/workers-ai.ts');
  for (const complete of [true, false]) {
    let dispatched = 0,
      settlements = 0;
    const send: typeof fetch = async (url, init) => {
      const u = new URL(String(url));
      const auth = new Headers(init?.headers).get('authorization');
      if (u.hostname === 'api.cloudflare.com') {
        assert.equal(auth, 'Bearer cloud');
        dispatched++;
        return Response.json(
          {
            success: true,
            result: {
              choices: [{ message: { content: 'Billing' }, finish_reason: 'stop' }],
              usage: complete ? { prompt_tokens: 35, completion_tokens: 64 } : null,
            },
          },
          { headers: { 'cf-ray': 'sample-ray' } },
        );
      }
      assert.equal(u.hostname, 'vesuna.app');
      assert.equal(auth, 'Bearer operator');
      if (u.pathname === '/v1/jobs') return Response.json({ jobId: 'job-one' });
      if (u.pathname.endsWith('/settlement')) {
        settlements++;
        assert.deepEqual(JSON.parse(String(init?.body)), { chargedMicros: '23', providerRequestId: 'sample-ray' });
        return Response.json({ state: 'settled', confirmedMicros: '23' });
      }
      return Response.json(
        settlements
          ? { decision: 'blocked', state: 'denied', reason: 'over_limit' }
          : {
              operationId: 'example-one',
              state: 'dispatching',
              decision: 'allowed',
              destination: { provider: 'cloudflare' },
              heldMicros: '1000',
              replayed: false,
            },
        { status: 201 },
      );
    };
    const run = runInference('operator', 'a'.repeat(32), 'cloud', send, () => {});
    if (complete) {
      const result = await run;
      assert.equal(result.answer, 'Billing');
      assert.equal(result.second, 'blocked');
    } else await assert.rejects(run, /Missing Cloudflare usage/);
    assert.equal(dispatched, 1);
    assert.equal(settlements, Number(complete));
  }
});

test('only a confirmed ElevenLabs quota refusal releases the hold automatically', async () => {
  for (const status of [401, 503]) {
    let releases = 0;
    const send: typeof fetch = async (url) => {
      const u = new URL(String(url));
      if (u.hostname === 'api.elevenlabs.io') return Response.json({ detail: { status: 'quota_exceeded' } }, { status });
      if (u.pathname === '/v1/jobs') return Response.json({ jobId: 'job-one' });
      if (u.pathname.endsWith('/release')) {
        releases++;
        return Response.json({ state: 'released' });
      }
      assert.ok(u.pathname.endsWith('/reservations'));
      return Response.json(
        { operationId: 'example-one', state: 'dispatching', decision: 'allowed', destination: { provider: 'elevenlabs' }, heldMicros: '1520', replayed: false },
        { status: 201 },
      );
    };
    await assert.rejects(
      runVoice('operator', 'voice', send, () => {}),
      status === 401 ? /hold was released/ : /Check provider history/,
    );
    assert.equal(releases, status === 401 ? 1 : 0);
  }
});
