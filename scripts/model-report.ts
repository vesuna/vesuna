import { execFileSync } from 'node:child_process';
import type { syncModels } from '../src/model-usage.ts';
import type { byModel } from '../src/monthly-invoices.ts';

const key = process.argv[2] ?? 'estimates:' + new Date().toISOString().slice(0, 7);
if (!/^(capture:\d{4}-\d{2}:[a-zA-Z0-9_-]{6,100}|estimates:\d{4}-\d{2}|invoice:\d{4}-\d{2}-\d{2}:(draft|final))$/.test(key)) throw Error('Invalid report key');
const raw = execFileSync(
  'node_modules/.bin/wrangler',
  ['kv', 'key', 'get', key, '--remote', '--text', '--binding', 'VESUNA_MODEL_USAGE', '-c', 'wrangler.costs.jsonc'],
  { encoding: 'utf8', env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' } },
);
function usd(value: string | number | null, scale: number) {
  if (value === null) return 'Unavailable';
  const n = BigInt(value);
  const digits = String(n < 0n ? -n : n).padStart(scale + 1, '0');
  return (n < 0n ? '-' : '') + digits.slice(0, -scale) + '.' + digits.slice(-scale);
}
const name = (s: string) => s.replace(/[^\w./-]/g, '?');
const data = JSON.parse(raw);
if (key.startsWith('capture:')) {
  console.log('Replicate · ' + name(data.facts.model) + ' · ' + new Date(data.receivedAt).toISOString());
  console.log(data.estimatedNanoUSD === null ? 'Captured. Pricing pending.' : 'Estimated USD ' + usd(data.estimatedNanoUSD, 9));
  process.exit(0);
}
console.log('## Replicate · ' + key + '\n\nChecked ' + new Date(data.checkedAt).toISOString() + '\n');
if (key.startsWith('invoice:')) {
  const report: ReturnType<typeof byModel> = data;
  console.log('Usage before credits and adjustments, USD ' + usd(report.beforeAdjustmentsMicros, 6) + '\n\n| Model | USD |\n|---|---:|');
  for (const row of report.models) console.log('| ' + name(row.model) + ' | ' + usd(row.costMicros, 6) + ' |');
} else {
  const stats: Awaited<ReturnType<typeof syncModels>> & {
    results: { model: string; runs: number; priced: number; ranged: number; lowNanoUSD: number; highNanoUSD: number; estimatedNanoUSD: number | null }[];
  } = data;
  console.log(
    'UTC calendar month. Current public rates cover ' +
      stats.priced +
      ' of ' +
      stats.predictions +
      ' observed successful predictions. Amounts exclude unpriced runs. Billing periods can differ.\n',
  );
  console.log('Successful predictions received via webhook in this period: ' + (stats.captured ?? 0) + '. Included once in the run counts.\n');
  if (stats.truncated || stats.failures) console.log('Partial sync. Check the collector.\n');
  console.log(
    'Separate ranges cover ' + (stats.ranged ?? 0) + ' additional runs across possible public price tiers. The estimate column excludes these ranges.\n',
  );
  console.log('| Model | Priced / successful | Estimated USD | Range only (runs) | Range USD | Unpriced |\n|---|---:|---:|---:|---:|---:|');
  for (const row of stats.results)
    console.log(
      '| ' +
        name(row.model) +
        ' | ' +
        row.priced +
        ' / ' +
        row.runs +
        ' | ' +
        usd(row.estimatedNanoUSD, 9) +
        ' | ' +
        (row.ranged ?? 0) +
        ' | ' +
        (row.ranged ? usd(row.lowNanoUSD, 9) + ' – ' + usd(row.highNanoUSD, 9) : 'N/A') +
        ' | ' +
        (row.runs - row.priced - (row.ranged ?? 0)) +
        ' |',
    );
}
