import { ceilUsdToMicros, parseUsd } from './core/money.ts';

export const LIVE_ACK = 'real-charges-approved';
const EFFORTS = ['low', 'medium', 'high'] as const;

export interface LiveConfig {
  provider: 'anthropic';
  apiKey: string;
  model: string;
  effort: (typeof EFFORTS)[number];
  prices: { inputMicrosPerMTok: bigint; outputMicrosPerMTok: bigint; checkedOn: string };
  spendCapMicros: bigint;
  timeoutMs: number;
}

/** Thrown at startup. The message names the variable and never its value. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

type Env = Record<string, string | undefined>;

function required(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new ConfigError(`${name} is required when LIVE_PROVIDER is set.`);
  return value;
}

function amount(env: Env, name: string, parse: (input: string) => bigint): bigint {
  let micros: bigint;
  try {
    micros = parse(required(env, name));
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError(`${name} must be a positive decimal amount in US dollars.`);
  }
  if (micros <= 0n) throw new ConfigError(`${name} must be above zero.`);
  return micros;
}

/**
 * Live calls are off unless every part of the opt-in is present: the provider name, the written acknowledgment,
 * a key, a price table with the date it was checked, and a spend cap. Anything missing stops the server from starting,
 * so a half-configured deployment cannot fall back to guessed prices or an unlimited account.
 */
export function readLiveConfig(env: Env): LiveConfig | null {
  const provider = env.LIVE_PROVIDER?.trim();
  if (!provider) return null;
  if (provider !== 'anthropic') throw new ConfigError('LIVE_PROVIDER must be "anthropic" or unset.');
  if (env.LIVE_PROVIDER_ACK !== LIVE_ACK) {
    throw new ConfigError(`LIVE_PROVIDER_ACK must be exactly "${LIVE_ACK}". Live calls cost real money.`);
  }
  const effort = (env.LIVE_EFFORT?.trim() || 'low') as LiveConfig['effort'];
  if (!EFFORTS.includes(effort)) throw new ConfigError('LIVE_EFFORT must be low, medium or high.');
  const checkedOn = required(env, 'LIVE_PRICE_CHECKED_ON');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checkedOn) || Number.isNaN(Date.parse(checkedOn))) {
    throw new ConfigError('LIVE_PRICE_CHECKED_ON must be a date such as 2027-01-31.');
  }
  const timeoutMs = Number(env.LIVE_TIMEOUT_MS ?? 60_000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 600_000) {
    throw new ConfigError('LIVE_TIMEOUT_MS must be a whole number between 1000 and 600000.');
  }
  return {
    provider,
    apiKey: required(env, 'ANTHROPIC_API_KEY'),
    model: env.LIVE_MODEL?.trim() || 'claude-opus-5-5',
    effort,
    prices: {
      // A tariff rounds up, so a price with more than six decimals can never understate a ceiling.
      inputMicrosPerMTok: amount(env, 'LIVE_PRICE_INPUT_USD_PER_MTOK', ceilUsdToMicros),
      outputMicrosPerMTok: amount(env, 'LIVE_PRICE_OUTPUT_USD_PER_MTOK', ceilUsdToMicros),
      checkedOn,
    },
    spendCapMicros: amount(env, 'LIVE_SPEND_CAP_USD', parseUsd),
    timeoutMs,
  };
}

const LIMIT_VARIABLES = {
  SIGNUPS_PER_HOUR_PER_ADDRESS: 'workspacesPerHourPerAddress',
  SIGNUPS_PER_DAY: 'workspacesPerDay',
  V1_REQUESTS_PER_MINUTE: 'v1RequestsPerMinute',
} as const;

export type LimitOverrides = Partial<Record<(typeof LIMIT_VARIABLES)[keyof typeof LIMIT_VARIABLES], number>>;

/**
 * Optional caps an operator can change without a code change, for example to tighten sign-up during abuse.
 * Zero is allowed for the two sign-up caps and closes sign-up. A value that is not a whole number stops the start.
 */
export function readLimits(env: Env): LimitOverrides {
  const out: LimitOverrides = {};
  for (const [name, field] of Object.entries(LIMIT_VARIABLES)) {
    const raw = env[name]?.trim();
    if (!raw) continue;
    const value = Number(raw);
    const least = field === 'v1RequestsPerMinute' ? 1 : 0;
    if (!/^\d{1,7}$/.test(raw) || value < least) throw new ConfigError(`${name} must be a whole number from ${least} to 9999999.`);
    out[field as keyof LimitOverrides] = value;
  }
  return out;
}
