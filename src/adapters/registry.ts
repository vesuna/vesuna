import Anthropic from '@anthropic-ai/sdk';
import type { LiveConfig } from '../config.ts';
import { sandboxDoubles } from '../fixtures/market-brief.ts';
import type { Db } from '../ledger/db.ts';
import { AnthropicAdapter } from './anthropic.ts';
import { LIVE_TOOLS } from './live-tools.ts';
import type { ProviderAdapter } from './provider.ts';
import { withSpendCap } from './spend-cap.ts';

export interface RegisteredProvider {
  adapter: ProviderAdapter;
  kind: 'test-double' | 'live';
  /** Where request data goes. Shown to the caller with every decision. */
  destination: string;
}

/**
 * The only way to name an upstream. Callers pick a registered provider by name and can never supply a URL,
 * so the set of destinations is fixed by this file and reviewed with the code.
 */
export type Registry = Map<string, RegisteredProvider>;

export const LIVE_PROVIDER_NAME = 'anthropic';
const ANTHROPIC_API = 'https://api.anthropic.com';

export function sandboxRegistry(): Registry {
  const registry: Registry = new Map();
  for (const [name, adapter] of sandboxDoubles()) {
    registry.set(name, { adapter, kind: 'test-double', destination: 'In-process test double. Nothing leaves the server.' });
  }
  return registry;
}

/** Adds the live provider to a registry. The client is passed in by tests that point it at a local stand-in. */
export function registerLiveProvider(registry: Registry, db: Db, live: LiveConfig, client?: Anthropic): Registry {
  const adapter = new AnthropicAdapter({
    name: LIVE_PROVIDER_NAME,
    // The address is fixed here so an environment variable cannot send the key somewhere else. Retries are off
    // because the API has no idempotency key: a second attempt could be a second bill.
    client: client ?? new Anthropic({ apiKey: live.apiKey, baseURL: ANTHROPIC_API, maxRetries: 0, timeout: live.timeoutMs }),
    model: live.model,
    prices: live.prices,
    tools: LIVE_TOOLS,
    effort: live.effort,
  });
  registry.set(LIVE_PROVIDER_NAME, {
    adapter: withSpendCap(adapter, db, live.spendCapMicros),
    kind: 'live',
    destination: `Claude API at api.anthropic.com, model ${live.model}. Request data leaves this server.`,
  });
  return registry;
}
