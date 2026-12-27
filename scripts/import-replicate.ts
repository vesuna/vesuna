import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { reduceInvoice } from '../src/replicate-invoice.ts';

const file = process.argv[2];
if (!file) throw Error('Provide the Replicate monthly usage JSON file');
const line = reduceInvoice(readFileSync(file, 'utf8'), Math.floor(statSync(file).mtimeMs));
if (process.argv.includes('--publish')) {
  execFileSync(
    'node_modules/.bin/wrangler',
    ['kv', 'key', 'put', 'flux-schnell-2026-12', JSON.stringify(line), '--remote', '--binding', 'VESUNA_COSTS', '-c', 'wrangler.costs.jsonc'],
    { stdio: 'pipe' },
  );
}
console.log(JSON.stringify(line));
