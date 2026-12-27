import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { draftKey, finalKey } from '../src/invoice-state.ts';
import { reduceInvoice } from '../src/replicate-invoice.ts';

const file = process.argv[2];
if (!file) throw Error('Provide the Replicate monthly usage JSON file');
const stat = lstatSync(file);
if (!stat.isFile() || stat.size > 5_000_000) throw Error('Expected a regular JSON export');
const line = reduceInvoice(readFileSync(file, 'utf8'), Math.floor(stat.mtimeMs));
const finalOnly = process.argv.includes('--final-only');
if (process.argv.includes('--publish') && !(finalOnly && line.draft)) {
  const key = line.draft ? draftKey : finalKey;
  execFileSync(
    'node_modules/.bin/wrangler',
    ['kv', 'key', 'put', key, JSON.stringify(line), '--remote', '--binding', 'VESUNA_COSTS', '-c', 'wrangler.costs.jsonc'],
    { stdio: 'pipe' },
  );
}
console.log(JSON.stringify(line));
