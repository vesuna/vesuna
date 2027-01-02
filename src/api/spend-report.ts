import official from '../../web/official.json' with { type: 'json' };
import type { AppState } from './app.ts';
import { type Context, HttpError, type Reply } from './http.ts';
import { PRIVATE } from './v1.ts';
import { walletCaller, walletSession } from './wallet-session.ts';

export async function holderBalance(address: string, request: typeof fetch = (url, init) => fetch(url, init)): Promise<bigint> {
  try {
    return await readBalance('https://rpc.mainnet.chain.robinhood.com', address, request);
  } catch {
    return readBalance('https://robinhood.rpc.pinax.network', address, request);
  }
}

async function readBalance(endpoint: string, address: string, request: typeof fetch): Promise<bigint> {
  const signal = AbortSignal.timeout(4000);
  async function rpc(method: string, params: unknown[]) {
    const response = await request(endpoint, {
      method: 'POST',
      signal,
      redirect: 'manual',
      headers: { 'content-type': 'application/json', 'user-agent': 'Vesuna/1.0 (+https://vesuna.app)' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    if (!response.ok) throw new Error('RPC unavailable');
    const reply = (await response.json()) as { id: number; result?: string; error?: unknown };
    if (reply.id !== 1 || reply.error || typeof reply.result !== 'string') throw new Error('Invalid RPC reply');
    return reply.result;
  }
  if (!/^0x[0-9a-f]{40}$/i.test(address) || (await rpc('eth_chainId', [])) !== '0x1237') throw new Error('Unexpected account or network');
  const value = await rpc('eth_call', [{ to: official.token.ca, data: `0x70a08231${address.slice(2).padStart(64, '0')}` }, 'latest']);
  if (!/^0x[0-9a-f]{64}$/i.test(value)) throw new Error('Invalid balance');
  return BigInt(value);
}

export async function spendReport(app: AppState, ctx: Context): Promise<Reply> {
  const owner = await walletCaller(app, ctx);
  if (!owner) throw new HttpError(401, 'wallet_required', 'Open the workspace with a linked wallet.');
  const { address } = await walletSession(app, ctx);
  app.limiter.take(`report:${address}`, 6, 60000, ctx.now);
  let balance: bigint;
  try {
    balance = await (app.readHolderBalance ?? holderBalance)(address);
  } catch {
    throw new HttpError(503, 'balance_unavailable', 'Robinhood Chain did not return a valid balance. Try again later.');
  }
  if (balance < 100_000n * 10n ** 18n)
    throw new HttpError(
      403,
      'balance_required',
      'This report requires at least 100,000 $VESUNA on Robinhood Chain. Individual job statements remain available.',
    );
  const tier = balance >= 10_000_000n * 10n ** 18n ? 3 : balance >= 1_000_000n * 10n ** 18n ? 2 : 1;
  const cutoff = (days: number) => new Date(ctx.now.getTime() - days * 86400000);
  const from = cutoff(90);
  await walletCaller(app, ctx);
  const { rows } = await app.db.query(
    `SELECT o.provider, o.job_id, j.client_ref,
       CASE WHEN o.created_at >= $4 THEN 0 WHEN o.created_at >= $5 THEN 1 ELSE 2 END AS period,
       COUNT(*) AS requests, SUM(CASE WHEN o.state='denied' THEN 1 ELSE 0 END) AS blocked,
       CAST(SUM(COALESCE(o.confirmed_micros,0)) AS TEXT) AS confirmed
     FROM operations o JOIN jobs j ON j.id=o.job_id AND j.workspace_id=o.workspace_id
     WHERE o.workspace_id=$1 AND j.mode='live' AND o.created_at >= $2 AND o.created_at <= $3
     GROUP BY o.provider,o.job_id,period ORDER BY o.provider,o.job_id,period`,
    [owner.workspaceId, from, ctx.now, cutoff(30), cutoff(60)],
  );
  const empty = () => ({ requests: 0, blocked: 0, confirmedMicros: '0' });
  type Summary = ReturnType<typeof empty>;
  const groups = new Map<string, Summary & { provider: string; ids: Set<string> }>();
  const periods = [0, 1, 2].map((index) => ({ ...empty(), from: cutoff(30 * (index + 1)), through: cutoff(30 * index) }));
  const jobs = new Map<string, Summary & { jobId: string; clientRef: string }>();
  for (const row of rows) {
    const provider = groups.get(row.provider) ?? { ...empty(), provider: row.provider, ids: new Set<string>() };
    provider.ids.add(row.job_id);
    groups.set(row.provider, provider);
    const targets: Summary[] = [provider];
    if (tier >= 2) targets.push(periods[row.period]!);
    if (tier === 3) {
      const job = jobs.get(row.job_id) ?? { ...empty(), jobId: row.job_id, clientRef: row.client_ref };
      jobs.set(row.job_id, job);
      targets.push(job);
    }
    for (const item of targets) {
      item.requests += row.requests;
      item.blocked += row.blocked;
      item.confirmedMicros = (BigInt(item.confirmedMicros) + BigInt(row.confirmed)).toString();
    }
  }
  const byCost = (a: Summary, b: Summary) => Math.sign(Number(BigInt(b.confirmedMicros) - BigInt(a.confirmedMicros)));
  const providers = Array.from(groups.values(), ({ ids, ...item }) => ({ ...item, jobs: ids.size })).sort(byCost);
  return {
    status: 200,
    headers: PRIVATE,
    json: {
      workspaceId: owner.workspaceId,
      from,
      through: ctx.now,
      tier,
      providers,
      ...(tier >= 2 ? { periods } : {}),
      ...(tier === 3 ? { jobs: Array.from(jobs.values()).sort(byCost) } : {}),
      confirmedMicros: providers.reduce((sum, row) => sum + BigInt(row.confirmedMicros), 0n).toString(),
    },
  };
}
