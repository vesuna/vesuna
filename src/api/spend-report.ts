import official from '../../web/official.json' with { type: 'json' };
import type { AppState } from './app.ts';
import { type Context, HttpError, type Reply } from './http.ts';
import { PRIVATE } from './v1.ts';
import { walletCaller, walletSession } from './wallet-session.ts';

export async function holderBalance(address: string, request = fetch): Promise<bigint> {
  const signal = AbortSignal.timeout(5500);
  async function rpc(method: string, params: unknown[]) {
    const response = await request('https://rpc.mainnet.chain.robinhood.com', {
      method: 'POST',
      signal,
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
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
  const from = new Date(ctx.now.getTime() - 90 * 86400000);
  await walletCaller(app, ctx);
  const { rows } = await app.db.query(
    `SELECT o.provider, COUNT(DISTINCT o.job_id) AS jobs, COUNT(*) AS requests,
       SUM(CASE WHEN o.state='denied' THEN 1 ELSE 0 END) AS blocked,
       CAST(SUM(COALESCE(o.confirmed_micros,0)) AS TEXT) AS confirmed
     FROM operations o JOIN jobs j ON j.id=o.job_id AND j.workspace_id=o.workspace_id
     WHERE o.workspace_id=$1 AND j.mode='live' AND o.created_at >= $2 AND o.created_at <= $3
     GROUP BY o.provider ORDER BY SUM(COALESCE(o.confirmed_micros,0)) DESC, o.provider`,
    [owner.workspaceId, from, ctx.now],
  );
  const providers = rows.map(({ provider, jobs, requests, blocked, confirmed }) => ({ provider, jobs, requests, blocked, confirmedMicros: confirmed }));
  return {
    status: 200,
    headers: PRIVATE,
    json: {
      workspaceId: owner.workspaceId,
      from,
      through: ctx.now,
      providers,
      confirmedMicros: providers.reduce((sum, row) => sum + BigInt(row.confirmedMicros), 0n).toString(),
    },
  };
}
