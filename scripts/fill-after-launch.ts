// Puts the token's contract address on the official links page, or takes it off again.
//   node scripts/fill-after-launch.ts <contract address> --ticker <TICKER> [--chart https://...] [--dry-run]
//   node scripts/fill-after-launch.ts --clear
// It reads the contract on Robinhood Chain first: there must be code at the address and its symbol() must equal the
// ticker, otherwise nothing is written. It writes web/official.json only. It never deploys, posts, signs or touches a wallet.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const FILE = fileURLToPath(new URL('../web/official.json', import.meta.url));
const CHAIN_ID = 4663;
// The first that answers is used. RPC_URL, when set, goes first and is never printed or written.
const RPCS = [process.env.RPC_URL, 'https://robinhood.drpc.org', 'https://robinhood.rpc.pinax.network', 'https://rpc.mainnet.chain.robinhood.com'].filter(
  (url): url is string => Boolean(url),
);

export interface Token {
  ticker: string;
  ca: string;
  chart: string | null;
  added: string;
}

/** Checks what the owner typed. Returns the cleaned values or a sentence saying what is wrong. */
export function parseListing(
  ca: string | undefined,
  ticker: string | undefined,
  chart: string | undefined,
): { ca: string; ticker: string; chart: string | null } | string {
  if (!ca || !ticker) return 'Give the contract address and --ticker, or use --clear.';
  if (!/^0x[0-9a-fA-F]{40}$/.test(ca.trim())) return 'That is not an EVM address (0x and 40 hex characters).';
  const symbol = ticker.replace(/^\$/, '').toUpperCase();
  if (!/^[A-Z0-9]{2,12}$/.test(symbol)) return '--ticker must be 2 to 12 letters or digits.';
  if (chart !== undefined && !/^https:\/\/[^\s"'<>]+$/.test(chart)) return '--chart must be an https:// address.';
  return { ca: ca.trim().toLowerCase(), ticker: symbol, chart: chart ?? null };
}

/** Decodes a string returned by a contract call, in either the dynamic or the old fixed 32-byte form. */
export function abiString(hex: string): string {
  const bytes = Buffer.from(hex.replace(/^0x/, ''), 'hex');
  if (bytes.length >= 64) {
    const length = Number(BigInt(`0x${bytes.subarray(32, 64).toString('hex')}`));
    return bytes.subarray(64, 64 + length).toString('utf8');
  }
  return bytes.toString('utf8').replace(/\0+$/, '');
}

/** The file with the token set or removed. Every other field stays as it was. */
export function withToken(current: string, token: Token | null): string {
  const record = JSON.parse(current) as Record<string, unknown>;
  record.token = token;
  record.contracts = token ? [token.ca] : [];
  return `${JSON.stringify(record, null, 2)}\n`;
}

async function rpc(method: string, params: unknown[]): Promise<string> {
  let last = 'no endpoint configured';
  for (const url of RPCS) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(20_000),
      });
      const answer = (await response.json()) as { result?: string; error?: { message?: string } };
      if (answer.error || typeof answer.result !== 'string') throw new Error(answer.error?.message ?? 'no result');
      return answer.result;
    } catch (error) {
      // The address is left out of the message on purpose: it may carry a key.
      last = error instanceof Error ? error.message : 'unknown error';
    }
  }
  throw new Error(`No RPC answered ${method}. Last error: ${last}`);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      ticker: { type: 'string' },
      chart: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      clear: { type: 'boolean', default: false },
    },
  });
  const save = (token: Token | null) => {
    const text = withToken(readFileSync(FILE, 'utf8'), token);
    if (values['dry-run']) {
      console.log(text);
      return;
    }
    writeFileSync(FILE, text);
    console.log('Wrote web/official.json.');
    console.log('Next: npm run check, commit, npm run evidence, deploy, then open /links on the public address and compare every character.');
  };
  if (values.clear) return save(null);

  const listing = parseListing(positionals[0], values.ticker, values.chart);
  if (typeof listing === 'string') throw new Error(listing);
  if (Number(BigInt(await rpc('eth_chainId', []))) !== CHAIN_ID) throw new Error(`The RPC is not Robinhood Chain (${CHAIN_ID}).`);
  const code = await rpc('eth_getCode', [listing.ca, 'latest']);
  if (code === '0x' || code === '0x0')
    throw new Error(`No contract at ${listing.ca} on Robinhood Chain. Check the address and that the launch transaction confirmed.`);
  const call = (data: string) => rpc('eth_call', [{ to: listing.ca, data }, 'latest']);
  const symbol = abiString(await call('0x95d89b41'));
  const name = abiString(await call('0x06fdde03'));
  if (symbol.toUpperCase() !== listing.ticker)
    throw new Error(`The contract's symbol is "${symbol}", not ${listing.ticker}. Wrong address, or pass --ticker ${symbol}.`);
  console.log(`Contract found: ${name} (${symbol}) on Robinhood Chain.`);
  save({ ...listing, added: new Date().toISOString().replace(/\.\d+Z$/, 'Z') });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
