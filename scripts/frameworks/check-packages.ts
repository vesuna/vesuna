import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openDb } from '../../tests/helpers.ts';
import { startApp } from '../../tests/http-helpers.ts';
import { request } from './budget.ts';

const db = openDb();
const app = await startApp(db, { selfServe: true });
const adapters = [
  ['vesuna-langchain', 'return tool.invoke({ticket:"Missing invoice"})'],
  ['vesuna-openai-agents', 'return tool.invoke(new RunContext(),JSON.stringify({ticket:"Missing invoice"}))'],
  ['vesuna-vercel-ai', 'return tool.execute!({ticket:"Missing invoice"},{toolCallId:requestId,messages:[],context:{}})'],
] as const;
try {
  const { tokens } = await (
    await fetch(app.url + '/v1/workspaces', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Local package check' }),
    })
  ).json();
  for (const [name, invoke] of adapters) {
    const dir = mkdtempSync(resolve(tmpdir(), 'vesuna-consumer-'));
    try {
      const file = name + '-0.1.1.tgz';
      const src = process.argv[2] === 'registry' ? name : process.argv[2] ? process.argv[2] + '/' + file : resolve('artifacts/sdk', file);
      writeFileSync(resolve(dir, 'package.json'), JSON.stringify({ type: 'module', private: true }));
      execFileSync('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', src], { cwd: dir, stdio: 'inherit' });
      const consumer = `import {createTool} from '${name}';
import {z} from 'zod';
${name === 'vesuna-openai-agents' ? "import {RunContext} from '@openai/agents';" : ''}
export async function run(origin:string,token:string,jobId:string){
 let calls=0;
 async function attempt(requestId:string){
 const tool=createTool({
 budget:{origin,token,jobId,requestId,label:'Classify',provider:'local',tool:'classify',maxMicros:'1000'},
 description:'Classify ticket',
 schema:z.object({ticket:z.string()}).strict(),
 execute: async({ticket})=>{calls++;return {output:ticket.toLowerCase(),providerRequestId:'local-test',chargedMicros:'50'};}
 });
 ${invoke};
 }
 return {first:await attempt('first-step'),replay:await attempt('first-step'),second:await attempt('second-step'),calls};
}`;
      writeFileSync(resolve(dir, 'consumer.ts'), consumer);
      execFileSync(
        resolve('node_modules/.bin/tsc'),
        ['--ignoreConfig', '--module', 'nodenext', '--target', 'es2023', '--strict', '--skipLibCheck', 'consumer.ts'],
        { cwd: dir, stdio: 'inherit' },
      );
      const { run } = await import(pathToFileURL(resolve(dir, 'consumer.js')).href);
      const { data } = await request(app.url, tokens.operator, '', { providers: 'local', clientRef: name, policyId: 'caller-reported', limitMicros: '1000' });
      const r = await run(app.url, tokens.operator, data.jobId);
      assert.deepEqual(
        [r.first.decision, r.first.output, r.replay.decision, r.second.decision, r.calls],
        ['settled', 'missing invoice', 'replayed', 'blocked', 1],
      );
      const stmt = await request(app.url, tokens.operator, '/' + data.jobId + '/statement');
      assert.deepEqual(
        stmt.data.operations.map((op: { dispatches: number }) => op.dispatches),
        [1, 0],
      );
      const stats = await (await fetch(app.url + '/api/usage')).json();
      const row = stats.sdkUsage.packages.find((entry: { name: string }) => entry.name === name);
      assert.deepEqual(row.unclassified, { workspaces: 1, activated: 1, jobs: 1, requests: 2, settled: 1, blocked: 1 });
      console.log(name, 'passed: TypeScript, native tool, settlement, replay and block');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
} finally {
  await app.close();
  await db.end();
}
