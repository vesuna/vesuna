import { randomBytes } from 'node:crypto';
import { request } from './frameworks/budget.ts';
import { asset, checkTransfer, type Job, network } from './octio.ts';

export const recipient = '0x30428cf923a77917e351aad7417adc7f98a99c5d';
const root = 'https://zolvaagent.app/api/x402/v1/';
const market = /^[a-zA-Z0-9._-]{1,32}$/;
const pack = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64');
const unpack = (value: string) => JSON.parse(Buffer.from(value, 'base64').toString());
export async function terms(symbol: string | undefined, http = fetch) {
  if (symbol !== undefined && !market.test(symbol)) throw Error('Invalid market');
  const url = root + (symbol ? 'backtest' : 'scan');
  const amount = symbol ? '30000' : '20000';
  const init: RequestInit = symbol
    ? {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ strategy: 'mean_reversion', markets: [symbol], days: 30, compact: true }),
      }
    : { method: 'GET' };
  const start = Date.now();
  const resp = await http(url, { ...init, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12000) });
  const header = resp.headers.get('payment-required');
  await resp.body?.cancel();
  if (!header || resp.status !== 402 || Number(resp.headers.get('age')) > 0) throw Error('Expected a fresh quote');
  const quote = unpack(header);
  const accepted = quote.accepts?.[0];
  if (
    quote.x402Version !== 2 ||
    quote.resource?.url !== url ||
    quote.accepts?.length !== 1 ||
    accepted?.scheme !== 'exact' ||
    accepted.network !== network ||
    accepted.asset?.toLowerCase() !== asset.toLowerCase() ||
    accepted.payTo?.toLowerCase() !== recipient ||
    accepted.amount !== amount ||
    accepted.extra?.name !== 'Global Dollar' ||
    accepted.extra.version !== '1' ||
    accepted.maxTimeoutSeconds !== 300
  )
    throw Error('Unexpected Zolva terms');
  return { url, init, amount, accepted, expires: Math.floor(start / 1000) + 285 };
}
export function dips(data: unknown) {
  const rows = Array.isArray(data) ? data : Object.values(data as object).find(Array.isArray);
  if (!Array.isArray(rows)) throw Error('Missing scan rows');
  const ranked = rows
    .filter((r) => typeof r?.symbol === 'string' && market.test(r.symbol) && Number.isFinite(r.zscore48h))
    .sort((a, b) => a.zscore48h - b.zscore48h);
  const list = Array.from(new Set<string>(ranked.map((r) => r.symbol))).slice(0, 3);
  if (list.length !== 3) throw Error('Expected three ranked markets');
  return list;
}
export function authorization(from: string, amount: string, expires: number) {
  if (!/^0x[0-9a-f]{40}$/i.test(from) || !['20000', '30000'].includes(amount)) throw Error('Bad authorization');
  const fields = (names: string[], types: string[]) => names.map((name, i) => ({ name, type: types[i] }));
  return {
    domain: { name: 'Global Dollar', version: '1', chainId: 4663, verifyingContract: asset.toLowerCase() },
    types: {
      EIP712Domain: fields(['name', 'version', 'chainId', 'verifyingContract'], ['string', 'string', 'uint256', 'address']),
      TransferWithAuthorization: fields(
        ['from', 'to', 'value', 'validAfter', 'validBefore', 'nonce'],
        ['address', 'address', 'uint256', 'uint256', 'uint256', 'bytes32'],
      ),
    },
    primaryType: 'TransferWithAuthorization',
    message: { from, to: recipient, value: amount, validAfter: '0', validBefore: String(expires), nonce: `0x${randomBytes(32).toString('hex')}` },
  };
}
export type Sign = (label: string, typed: ReturnType<typeof authorization>) => Promise<string>;
export async function verifyReceipt(hash: string, from: string, amount: string) {
  for (let i = 0; i < 12; i++) {
    const host = i % 2 ? 'robinhood.rpc.pinax.network' : 'rpc.mainnet.chain.robinhood.com';
    const res = await fetch(`https://${host}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'eth_getTransactionReceipt', params: [hash], id: 1 }),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    }).catch(() => null);
    const receipt = res?.ok ? (await res.json()).result : null;
    if (receipt) {
      checkTransfer(receipt, hash, from, amount, recipient);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw Error('Receipt pending. Do not pay again.');
}
export async function research(
  job: Job,
  from: string,
  sign: Sign,
  http = fetch,
  verify = verifyReceipt,
  save: (index: number, data: unknown) => void = () => {},
) {
  const path = `/${job.jobId}`;
  const hashes = new Set<string>();
  let picks: string[] = [];
  for (let index = 0; index < 4; index++) {
    const symbol = picks[index - 1];
    if (index && !symbol) throw Error('No market selected');
    const label = symbol ? `Backtest ${symbol}` : 'Market scan';
    const q = await terms(symbol, http);
    const { data: op, status } = await request(
      job.origin,
      job.token,
      `${path}/reservations`,
      { provider: 'zolva', label, tool: symbol ? 'backtest' : 'scan', maxMicros: q.amount, expiresInSeconds: Math.floor(q.expires - Date.now() / 1000) },
      `zolva-step-${index}`,
    );
    if (op.replayed !== false || status !== 201) throw Error('No new reservation');
    const finish = (action: string, body: object) => request(job.origin, job.token, `${path}/operations/${op.operationId}/${action}`, body);
    if (index === 3) {
      if (op.decision === 'blocked' && op.state === 'denied' && op.reason === 'over_limit') return picks;
      if (op.decision === 'allowed') await finish('release', {});
      throw Error('Third backtest was not denied. No payment submitted.');
    }
    if (op.decision !== 'allowed' || op.state !== 'dispatching' || op.heldMicros !== q.amount || op.destination?.provider !== 'zolva')
      throw Error('Mismatched grant');
    const typed = authorization(from, q.amount, q.expires);
    let signature: string;
    try {
      signature = await sign(label, typed);
      if (!/^0x[0-9a-f]{130}$/i.test(signature) || Date.now() >= q.expires * 1000 - 3000) throw Error('Invalid or expired signature');
    } catch (error) {
      await finish('release', {});
      throw error;
    }
    const headers = new Headers(q.init.headers);
    headers.set('payment-signature', pack({ x402Version: 2, accepted: q.accepted, payload: { authorization: typed.message, signature } }));
    const res = await http(q.url, { ...q.init, headers, redirect: 'error', signal: AbortSignal.timeout(60000) });
    const header = res.headers.get('payment-response') ?? res.headers.get('x-payment-response');
    const data = await res.json();
    save(index, { status: res.status, header, data });
    if (!res.ok || !header) throw Error(`Check Zolva status ${res.status} before any retry.`);
    const proof = unpack(header);
    const hash = proof.transaction ?? proof.txHash;
    if (proof.success === false || !/^0x[0-9a-f]{64}$/i.test(hash) || hashes.has(hash) || (proof.network && ![network, 'robinhood'].includes(proof.network)))
      throw Error('Review settlement');
    await verify(hash, from, q.amount);
    hashes.add(hash);
    const { data: done } = await finish('settlement', { chargedMicros: q.amount, providerRequestId: hash });
    if (done.state !== 'settled' || done.confirmedMicros !== q.amount) throw Error('Review ledger');
    if (index === 0) picks = dips(data);
    else if (!data?.result) throw Error('Missing backtest result');
  }
  throw Error('No final denial');
}
