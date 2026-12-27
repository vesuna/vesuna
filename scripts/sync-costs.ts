import { execFileSync } from 'node:child_process';
import { refresh } from '../src/provider-costs.ts';

const { REPLICATE_API_TOKEN, DG_USAGE, DG_PROJECT, DEEPGRAM_API_KEY, ...env } = process.env;
if (!REPLICATE_API_TOKEN || !DG_PROJECT || !(DG_USAGE || DEEPGRAM_API_KEY)) throw new Error('Missing provider configuration');
const snapshot = await refresh({ DG_USAGE: DG_USAGE || DEEPGRAM_API_KEY, DG_PROJECT, REPLICATE_READ: REPLICATE_API_TOKEN });
if (process.argv.includes('--publish')) {
  execFileSync('node_modules/.bin/wrangler', ['kv', 'key', 'put', 'current', JSON.stringify(snapshot), '--remote', '--binding', 'VESUNA_COSTS'], {
    env,
    stdio: 'pipe',
  });
}
console.log(JSON.stringify(snapshot));
