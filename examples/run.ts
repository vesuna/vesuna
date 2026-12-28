import assert from 'node:assert/strict';
import { type Budget, request } from '../scripts/frameworks/budget.ts';
import { openDb } from '../tests/helpers.ts';
import { startApp } from '../tests/http-helpers.ts';

interface Step {
  budget: Budget;
  second: boolean;
  record: (output: string) => { output: string; providerRequestId: string; chargedMicros: string };
}

export async function run(tool: string, invoke: (step: Step) => Promise<unknown>) {
  const flags = process.argv.slice(2);
  if (flags.some((flag) => !['--hosted', '--raise'].includes(flag))) throw Error('Use --hosted or --raise.');
  const hosted = flags.includes('--hosted');
  const raised = flags.includes('--raise');
  const limitMicros = raised ? '1200' : '1000';
  const db = hosted ? undefined : openDb();
  const app = db ? await startApp(db, { selfServe: true }) : undefined;
  const origin = app?.url ?? 'https://vesuna.app';
  try {
    let token = process.env.VESUNA_TOKEN;
    if (app) {
      const response = await fetch(origin + '/v1/workspaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'SDK example ' + tool }),
      });
      if (!response.ok) throw Error('Could not start the local workspace');
      token = (await response.json()).tokens.operator;
    }
    if (!token?.trim()) throw Error('Set VESUNA_TOKEN to your workspace operator token or omit --hosted.');
    const {
      data: { jobId },
    } = await request(origin, token, '', {
      policyId: 'caller-reported',
      providers: 'local',
      clientRef: 'vesuna-sdk-example',
      limitMicros,
    });
    console.log(hosted ? 'Hosted job ' + jobId : 'Local SQLite job', '| limit', limitMicros, 'microdollars | simulated costs');
    let calls = 0;
    const decisions = [];
    for (const requestId of ['first-step', 'first-step', 'second-step']) {
      const budget = { origin, token, jobId, requestId, tool, label: tool, provider: 'local', maxMicros: '600' };
      const result = await invoke({
        budget,
        second: requestId === 'second-step',
        record(output) {
          calls++;
          return { output, providerRequestId: 'sample-' + requestId, chargedMicros: '600' };
        },
      });
      if (!result || typeof result !== 'object' || !('decision' in result)) throw Error('Missing SDK decision');
      decisions.push(result.decision);
      console.log(requestId, result.decision, 'output' in result ? result.output : 'callback skipped');
    }
    const { data } = await request(origin, token, '/' + jobId + '/statement');
    assert.deepEqual(decisions, ['settled', 'replayed', raised ? 'settled' : 'blocked']);
    assert.equal(calls, raised ? 2 : 1);
    assert.deepEqual(
      data.operations.map((op: { dispatches: number }) => op.dispatches),
      [1, raised ? 1 : 0],
    );
    console.log('Verified against the statement. Callback count:', calls);
  } finally {
    await app?.close();
    await db?.end();
  }
}
