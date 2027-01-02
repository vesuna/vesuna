import { randomBytes } from 'node:crypto';
import { request } from './frameworks/budget.ts';

export const url = 'https://www.octio.xyz/v1/markets/hours';
export const asset = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
export const seller = '0x3c7022c492bAD845106430dB43D1A3fBFB88f3eB';
export const network = 'eip155:4663';
const max = 5813n;
type Offer = {
  scheme: string;
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra: { name: string; version: string };
};
export async function quote(http = fetch) {
  const start = Date.now();
  const response = await http(url, { redirect: 'error', cache: 'no-store', headers: { 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(12000) });
  const header = response.headers.get('payment-required');
  await response.body?.cancel();
  if (response.status !== 402 || !header || Number(response.headers.get('age')) > 0) throw Error('Expected a fresh Octio 402');
  const body = JSON.parse(Buffer.from(header, 'base64').toString());
  if (body.x402Version !== 2 || body.resource?.url !== url) throw Error('Wrong resource');
  const offers: Offer[] = body.accepts.filter((o: Offer) => o.network === network && o.scheme === 'exact' && o.asset.toLowerCase() === asset.toLowerCase());
  const o = offers[0];
  if (
    offers.length !== 1 ||
    !o ||
    o.payTo.toLowerCase() !== seller.toLowerCase() ||
    o.extra.name !== 'Global Dollar' ||
    o.extra.version !== '1' ||
    !Number.isSafeInteger(o.maxTimeoutSeconds) ||
    o.maxTimeoutSeconds < 10 ||
    typeof o.amount !== 'string' ||
    !/^\d{1,6}$/.test(o.amount) ||
    BigInt(o.amount) > max ||
    BigInt(o.amount) < 1n
  )
    throw Error('Unexpected USDG terms');
  const expires = start + Math.min(o.maxTimeoutSeconds, 65) * 1000;
  if (expires - Date.now() < 10000) throw Error('Quote expired');
  return { offer: o, expires };
}
export type Job = { origin: string; token: string; jobId: string };
export async function reserve(job: Job, key: string, http = fetch) {
  const q = await quote(http);
  const path = `/${job.jobId}`;
  const { data: op, status } = await request(
    job.origin,
    job.token,
    `${path}/reservations`,
    {
      provider: 'octio',
      label: 'Market hours on Robinhood Chain',
      tool: 'markets/hours',
      maxMicros: q.offer.amount,
      expiresInSeconds: Math.floor((q.expires - Date.now()) / 1000),
    },
    key,
  );
  if (op.replayed !== false || status !== 201) throw Error('Reservation already used');
  if (op.decision === 'blocked' && op.state === 'denied' && op.reason === 'over_limit') return { blocked: true as const, amount: q.offer.amount };
  if (op.decision !== 'allowed' || op.state !== 'dispatching' || op.heldMicros !== q.offer.amount || op.destination?.provider !== 'octio')
    throw Error('No matching reservation');
  const finish = (action: string, body: object) => request(job.origin, job.token, `${path}/operations/${op.operationId}/${action}`, body);
  let used = false;
  async function release() {
    if (used) throw Error('Already used');
    used = true;
    await finish('release', {});
  }
  async function pay(from: string, sign: (typed: object) => Promise<string>, verify: (response: Response, amount: string) => Promise<string>) {
    if (used) throw Error('Already used');
    used = true;
    const accepted = q.offer;
    const authorization = {
      from,
      to: seller,
      value: accepted.amount,
      validAfter: '0',
      validBefore: String(Math.floor(q.expires / 1000)),
      nonce: `0x${randomBytes(32).toString('hex')}`,
    };
    let signature: string;
    try {
      if (Date.now() >= q.expires - 2000 || !/^0x[0-9a-f]{40}$/i.test(from)) throw Error('Invalid payer or expired quote');
      signature = await sign({
        domain: { name: 'Global Dollar', version: '1', chainId: 4663, verifyingContract: asset },
        types: {
          TransferWithAuthorization: ['from', 'to', 'value', 'validAfter', 'validBefore', 'nonce'].map((name, i) => ({
            name,
            type: i < 2 ? 'address' : i === 5 ? 'bytes32' : 'uint256',
          })),
        },
        primaryType: 'TransferWithAuthorization',
        message: authorization,
      });
      if (!/^0x[0-9a-f]{130}$/i.test(signature) || Date.now() >= q.expires - 2000) throw Error('Invalid or expired authorization');
    } catch (e) {
      await finish('release', {});
      throw e;
    }
    const payment = Buffer.from(JSON.stringify({ x402Version: 2, accepted, payload: { signature, authorization } })).toString('base64');
    const result = await http(url, { headers: { 'payment-signature': payment }, redirect: 'manual', signal: AbortSignal.timeout(30000) });
    if (!result.ok) {
      if (result.status >= 300 && !result.headers.has('payment-response')) await finish('release', {});
      throw Error(`Octio HTTP ${result.status}`);
    }
    const hash = await verify(result, accepted.amount);
    if (!/^0x[0-9a-f]{64}$/i.test(hash)) throw Error('Missing transaction');
    const { data } = await finish('settlement', { chargedMicros: accepted.amount, providerRequestId: hash });
    if (data.state !== 'settled' || data.confirmedMicros !== accepted.amount) throw Error('Review settlement');
    return hash;
  }
  return { blocked: false as const, amount: q.offer.amount, release, pay };
}

type Log = { address: string; topics: string[]; data: string; removed?: boolean };
const transfer = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
export function checkTransfer(
  receipt: { transactionHash: string; status: string; logs: Log[] },
  hash: string,
  from: string,
  amount: string,
  recipient = seller,
) {
  const topic = (address: string) => `0x${address.toLowerCase().slice(2).padStart(64, '0')}`;
  const transfers = receipt.logs.filter(
    (log) => !log.removed && log.address.toLowerCase() === asset.toLowerCase() && log.topics[0] === transfer && log.topics[1]?.toLowerCase() === topic(from),
  );
  const event = transfers[0];
  if (
    receipt.transactionHash !== hash ||
    receipt.status !== '0x1' ||
    transfers.length !== 1 ||
    !event ||
    event.topics[2]?.toLowerCase() !== topic(recipient) ||
    BigInt(event.data) !== BigInt(amount)
  )
    throw Error('USDG transfer not confirmed');
}
type Wallet = { request: (data: { method: string; params?: unknown[] }) => Promise<unknown> };
export async function runWithWallet(job: Job, wallet: Wallet, from: string) {
  const rpc = (method: string, ...params: unknown[]) => wallet.request({ method, params });
  const check = async () => {
    const accounts = await rpc('eth_accounts');
    if (
      !/^0x[0-9a-f]{40}$/i.test(from) ||
      !Array.isArray(accounts) ||
      accounts[0]?.toLowerCase() !== from.toLowerCase() ||
      Number(await rpc('eth_chainId')) !== 4663
    )
      throw Error('Check account and chain');
  };
  await check();
  const balance = await rpc('eth_call', { to: asset, data: `0x70a08231${from.slice(2).padStart(64, '0')}` }, 'latest');
  if (typeof balance !== 'string' || BigInt(balance) < max) throw Error('Insufficient USDG for the test cap');
  const first = await reserve(job, 'octio-paid-first');
  if (first.blocked) throw Error('First step denied');
  const hash = await first.pay(
    from,
    async (typed) => {
      await check();
      const result = await rpc(
        'eth_signTypedData_v4',
        from,
        JSON.stringify({
          ...typed,
          types: {
            EIP712Domain: [
              { name: 'name', type: 'string' },
              { name: 'version', type: 'string' },
              { name: 'chainId', type: 'uint256' },
              { name: 'verifyingContract', type: 'address' },
            ],
            ...('types' in typed ? (typed.types as object) : {}),
          },
        }),
      );
      if (typeof result !== 'string') throw Error('Signature unavailable');
      return result;
    },
    async (response, amount) => {
      const header = response.headers.get('payment-response');
      if (!header) throw Error('Check wallet before retrying. Missing settlement response.');
      const settled = JSON.parse(Buffer.from(header, 'base64').toString());
      if (settled.success !== true || settled.network !== network || !/^0x[0-9a-f]{64}$/i.test(settled.transaction))
        throw Error('Check the settlement response');
      await check();
      for (let attempt = 0; attempt < 10; attempt++) {
        const receipt = await rpc('eth_getTransactionReceipt', settled.transaction);
        if (receipt) {
          checkTransfer(receipt as Parameters<typeof checkTransfer>[0], settled.transaction, from, amount);
          return settled.transaction;
        }
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      throw Error('Awaiting receipt. Do not resend.');
    },
  );
  const next = await reserve(job, 'octio-paid-second');
  if (!next.blocked) await next.release();
  return { hash, amount: first.amount, secondBlocked: next.blocked };
}
