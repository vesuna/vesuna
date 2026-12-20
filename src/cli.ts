import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { LedgerError } from './core/errors.ts';
import { formatUsd, parseUsd } from './core/money.ts';
import { MARKET_BRIEF, type Replay, replayMarketBrief } from './fixtures/market-brief.ts';
import { connect, migrate, schemaVersion } from './ledger/db.ts';

const USAGE = `Usage: npm run replay -- --cap <usd> [--json]

Replays the "${MARKET_BRIEF.name}" sandbox scenario against a fresh job with the given limit.
Prices are simulated and no request leaves this machine.

  --cap <usd>   Job limit in US dollars, up to six decimals. Example: 0.50
  --json        Print the result as JSON with amounts in integer microdollars.`;

function buildId(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return 'uncommitted';
  }
}

function toJson(value: unknown): string {
  return JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v), 2);
}

const OUTCOME_TEXT: Record<string, string> = {
  settled: 'Confirmed',
  denied: 'Blocked before dispatch',
  released: 'Released, no charge',
  unknown: 'Outcome unknown, amount on hold',
  frozen: 'Overcharged, job frozen',
  not_dispatched: 'Not dispatched',
  not_attempted: 'Not attempted',
};

function render(replay: Replay, capMicros: bigint, build: string, schema: number): string {
  const s = replay.statement;
  const out: string[] = [
    'SANDBOX · Simulated prices · No external charges',
    `Scenario   ${MARKET_BRIEF.name}`,
    `Job        ${replay.jobId}`,
    `Started    ${replay.startedAt} (UTC)`,
    `Build      ${build} · schema ${schema}`,
    `Limit      ${formatUsd(capMicros)} USD`,
    '',
  ];
  replay.steps.forEach((step, index) => {
    out.push(`${index + 1}. ${step.label} via ${step.provider} · up to ${formatUsd(step.quotedMaxMicros)}`);
    const detail = [OUTCOME_TEXT[step.outcome] ?? step.outcome];
    if (step.confirmedMicros !== null) detail.push(`${formatUsd(step.confirmedMicros)} confirmed`);
    if (step.releasedMicros > 0n) detail.push(`${formatUsd(step.releasedMicros)} released`);
    if (step.outcome === 'denied' && step.availableAfterDecisionMicros !== null) {
      detail.push(`${formatUsd(step.availableAfterDecisionMicros)} was available`);
      if (step.reason === 'over_limit') detail.push(`short by ${formatUsd(step.quotedMaxMicros - step.availableAfterDecisionMicros)}`);
      else detail.push(`reason ${step.reason}`);
    }
    detail.push(`dispatches ${step.dispatches}`);
    out.push(`   ${detail.join(' · ')}`);
  });
  out.push(
    '',
    `Confirmed  ${formatUsd(s.confirmedMicros)}`,
    `On hold    ${formatUsd(s.heldMicros)}`,
    `Released   ${formatUsd(s.releasedMicros)}`,
    `Available  ${formatUsd(s.availableMicros)}`,
    `Blocked    ${s.rejectedCount} request(s), not counted as cost or as savings`,
    `Dispatches ${replay.totalDispatches} call(s) reached the test adapters`,
  );
  return out.join('\n');
}

async function main(): Promise<number> {
  const [command, ...rest] = process.argv.slice(2);
  if (command !== 'replay') {
    console.error(USAGE);
    return 2;
  }
  let values: { cap?: string; json: boolean };
  try {
    ({ values } = parseArgs({ args: rest, options: { cap: { type: 'string' }, json: { type: 'boolean', default: false } } }));
  } catch {
    // parseArgs also throws on "--cap -1". "--cap=-1" reaches the amount check below and is rejected there.
    console.error(USAGE);
    return 2;
  }
  if (!values.cap) {
    console.error(USAGE);
    return 2;
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is not set. Use "npm run replay", which starts a disposable local database first.');
    return 2;
  }

  let capMicros: bigint;
  try {
    capMicros = parseUsd(values.cap);
  } catch (error) {
    if (!(error instanceof LedgerError)) throw error;
    console.error(`Invalid --cap: ${error.message}`);
    return 2;
  }

  const db = connect(databaseUrl);
  try {
    await migrate(db);
    const replay = await replayMarketBrief(db, capMicros);
    const build = buildId();
    const schema = await schemaVersion(db);
    console.log(values.json ? toJson({ build, schemaVersion: schema, limitMicros: capMicros, ...replay }) : render(replay, capMicros, build, schema));
    return 0;
  } finally {
    await db.end();
  }
}

process.exitCode = await main();
