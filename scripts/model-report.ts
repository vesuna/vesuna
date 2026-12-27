import { execFileSync } from 'node:child_process';
import type { Match } from '../src/meter-reconciliation.ts';
import type { syncModels } from '../src/model-usage.ts';
import { invoiceAmounts } from '../src/monthly-invoices.ts';

const key = process.argv[2] ?? 'estimates:' + new Date().toISOString().slice(0, 7);
if (!/^(reconciliation|capture:\d{4}-\d{2}:[a-zA-Z0-9_-]{6,100}|estimates:\d{4}-\d{2}|invoice:\d{4}-\d{2}-\d{2}:(draft|final))$/.test(key))
  throw Error('Invalid report key');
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
if (key === 'reconciliation') {
  console.log(
    'Amounts below are model-level invoice changes before credits. A single prediction matched the interval. Replicate does not identify the request on these invoice lines. Draft amounts can change.\n',
  );
  for (const match of data.results as Match[]) {
    console.log('### ' + name(match.evidence?.model ?? 'Replicate') + ' · ' + name(match.id) + '\n');
    console.log('Status ' + match.status + (match.reason ? ' (' + match.reason + ')' : '') + '\n');
    if (match.apiAt) console.log('Prediction history checked ' + new Date(match.apiAt).toISOString() + '.');
    if (match.invoiceAt)
      console.log(
        'Billing evidence from ' +
          (match.source === 'invoice-mail' ? 'authenticated email' : 'saved provider export') +
          ' dated ' +
          new Date(match.invoiceAt).toISOString() +
          '.\n',
      );
    const evidence = match.evidence;
    if (!evidence || match.status === 'review') continue;
    if (match.repeatedAt) console.log('A later invoice snapshot confirms unchanged quantities and prices for the matched meters.');
    if (evidence.apiMeasuresMatched !== undefined)
      console.log(
        evidence.apiMeasuresMatched
          ? 'Prediction API metrics match the captured usage. The invoice supplies the billed units.'
          : 'Prediction ID and completion matched. The API omitted usage details. Billed units come from the invoice delta.',
      );
    if (match.status === 'awaiting-invoice') console.log('Historical draft only. Waiting for fresh billing evidence.\n');
    console.log('Interval ' + new Date(evidence.from).toISOString() + ' to ' + new Date(evidence.to).toISOString() + '\n');
    console.log('| Unit | Quantity | USD per unit | USD |\n|---|---:|---:|---:|');
    for (const line of evidence.items)
      console.log('| ' + name(line.metric) + ' | ' + line.quantity + ' | ' + usd(line.unitNano, 9) + ' | ' + usd(line.costNano, 9) + ' |');
    console.log('\nAttributed usage USD ' + usd(evidence.costNano, 9) + '.');
    if (evidence.estimatedNano !== null)
      console.log(
        'Webhook estimate USD ' +
          usd(evidence.estimatedNano, 9) +
          '. Difference USD ' +
          usd(String(BigInt(evidence.costNano) - BigInt(evidence.estimatedNano)), 9) +
          '.',
      );
    else console.log('No webhook estimate was available.');
    console.log('');
  }
} else if (key.startsWith('invoice:')) {
  const report = invoiceAmounts(data);
  console.log('Usage before credits and adjustments, USD ' + usd(report.beforeAdjustmentsNanoUSD, 9) + '\n\n| Model | USD |\n|---|---:|');
  for (const row of report.models) console.log('| ' + name(row.model) + ' | ' + usd(row.costNanoUSD, 9) + ' |');
  if (Array.isArray(data.changes) && Number.isSafeInteger(data.comparedAt)) {
    console.log(
      '\n### Changes since ' +
        new Date(data.comparedAt).toISOString() +
        '\n\nThese are changes to model totals before credits. They may include late charges and adjustments from earlier requests.\n',
    );
    if (!data.changes.length) console.log('No changes recorded.');
    else {
      console.log('| Model | Change in USD |\n|---|---:|');
      for (const change of data.changes)
        console.log('| ' + name(change.model) + ' | ' + (change.deltaNanoUSD !== undefined ? usd(change.deltaNanoUSD, 9) : usd(change.deltaMicros, 6)) + ' |');
    }
  }
} else {
  const stats: Awaited<ReturnType<typeof syncModels>> & {
    results: {
      webhookPriced?: number;
      webhookRuns?: number;
      model: string;
      runs: number;
      priced: number;
      ranged: number;
      lowNanoUSD: number;
      highNanoUSD: number;
      estimatedNanoUSD: number | null;
    }[];
  } = data;
  console.log(
    'UTC calendar month. Current public rates cover ' +
      stats.priced +
      ' of ' +
      stats.predictions +
      ' observed successful predictions. Amounts exclude unpriced runs. Billing periods can differ.\n',
  );
  console.log('The run counts include ' + (stats.captured ?? 0) + ' successful predictions received via webhook. Each prediction counts once.\n');
  if (stats.captured && stats.capturedPriced !== undefined) {
    console.log('After reconciliation, ' + stats.capturedPriced + ' of ' + stats.captured + ' webhook predictions have an estimate.\n');
    for (const row of stats.results)
      if (row.webhookRuns && row.webhookPriced !== undefined && row.webhookRuns > row.webhookPriced)
        console.log(
          '- ' +
            name(row.model) +
            ' has ' +
            (row.webhookRuns - row.webhookPriced) +
            (row.webhookRuns - row.webhookPriced === 1 ? ' webhook prediction' : ' webhook predictions') +
            ' without a price. Check usage counters and the current rate card.',
        );
    console.log('');
  }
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
