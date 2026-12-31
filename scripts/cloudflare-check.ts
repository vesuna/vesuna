import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Runs the Cloudflare build in the local Workers runtime. Nothing is deployed and no account is needed.
//   1. The engine checks, inside a Durable Object, on the storage driver the deployment uses.
//   2. The service itself, checked signed out over HTTP with the four example budgets.
const root = fileURLToPath(new URL('../', import.meta.url));
const wrangler = join(root, 'node_modules/.bin/wrangler');
const state = mkdtempSync(join(tmpdir(), 'vesuna-workers-'));

async function serve(args: string[], port: number): Promise<ChildProcess> {
  const child = spawn(wrangler, ['dev', ...args, '--port', String(port), '--ip', '127.0.0.1', '--persist-to', join(state, String(port))], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' },
  });
  let output = '';
  child.stdout?.on('data', (chunk) => (output += chunk));
  child.stderr?.on('data', (chunk) => (output += chunk));
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`The local runtime stopped early.\n${output}`);
    if (output.includes('Ready on')) return child;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  child.kill();
  throw new Error(`The local runtime did not start within 60 s.\n${output}`);
}

let failed = false;
const running: ChildProcess[] = [];
try {
  const engine = await serve(['-c', 'tests/cloudflare/wrangler.jsonc'], 8795);
  running.push(engine);
  const checks: { name: string; ok: boolean; detail: string }[] = await (await fetch('http://127.0.0.1:8795/')).json();
  console.log('Engine checks inside a Durable Object:');
  for (const check of checks) {
    console.log(`${check.ok ? 'ok  ' : 'FAIL'} ${check.name}${check.detail ? ` (${check.detail})` : ''}`);
    if (!check.ok) failed = true;
  }
  if (checks.length !== 8) {
    console.error(`Expected 8 engine checks, got ${checks.length}.`);
    failed = true;
  }
  engine.kill();

  const build = execFileSync(process.execPath, ['scripts/cloudflare-build.ts'], { cwd: root }).toString().trim();
  // The deployed configuration names the public address. Locally the runtime would rewrite every request to that
  // address, so this run is told to keep its own and to accept writes from it.
  const local = '127.0.0.1:8794';
  running.push(await serve(['--var', `BUILD_ID:${build}`, '--var', `PUBLIC_ORIGIN:http://${local}`, '--local-upstream', local], 8794));
  const origin = `http://${local}`;
  const session = await fetch(`${origin}/api/example/session`);
  const { csrfToken } = await session.json();
  for (const [scenarioId, limitMicros, expected] of [
    ['parallel-brief', '500000', 2],
    ['parallel-brief', '530000', 3],
    ['worker-race', '100000', 1],
  ] as const) {
    const response = await fetch(`${origin}/api/example/jobs`, {
      method: 'POST',
      headers: {
        origin,
        cookie: session.headers.getSetCookie()[0]!.split(';')[0]!,
        'x-csrf-token': csrfToken,
        'content-type': 'application/json',
        'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({ scenarioId, limitMicros }),
    });
    const result = await response.json();
    if (
      response.status !== 201 ||
      result.events.filter((event: { type: string }) => event.type === 'settled').length !== expected ||
      result.totals.heldMicros !== '0'
    )
      throw new Error(`Simulator failed for ${scenarioId} at ${limitMicros} (${response.status})`);
    console.log(`ok  ${scenarioId} at ${limitMicros} micros`);
  }
  console.log(`\nExample job served by the Worker, build ${build}:`);
  try {
    execFileSync(process.execPath, ['scripts/example-check.ts', 'http://127.0.0.1:8794'], { cwd: root, stdio: 'inherit' });
    execFileSync(process.execPath, ['scripts/workspace-check.ts', 'http://127.0.0.1:8794'], { cwd: root, stdio: 'inherit' });
  } catch {
    failed = true;
  }
} finally {
  for (const child of running) child.kill();
  rmSync(state, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
