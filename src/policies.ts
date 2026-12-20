import { LIVE_TOOLS } from './adapters/live-tools.ts';
import type { JobMode } from './core/types.ts';
import { LOCAL_ONLY } from './ledger/ledger.ts';

export interface Policy {
  id: string;
  description: string;
  approvedProviders: string[];
  allowedTools: string[];
  dataClass: string;
  maxLimitMicros: bigint;
  mode: JobMode;
}

/** Jobs are created from one of these. A caller chooses a policy and cannot widen it. */
export const POLICIES: Record<string, Policy> = {
  'sandbox-market-brief': {
    id: 'sandbox-market-brief',
    description: 'Public data only. Sandbox model and data adapters with simulated prices.',
    approvedProviders: ['sandbox-model', 'sandbox-data'],
    allowedTools: ['summarize', 'dataset-lookup', 'follow-up'],
    dataClass: 'public',
    maxLimitMicros: 100_000_000n,
    mode: 'sandbox',
  },
  // No local runner exists yet, so every request under this policy is blocked. It is here to prove the block.
  'local-only': {
    id: 'local-only',
    description: 'Material that must stay on a local runner. Hosted providers are never used.',
    approvedProviders: ['sandbox-model', 'sandbox-data'],
    allowedTools: ['summarize', 'dataset-lookup', 'follow-up'],
    dataClass: LOCAL_ONLY,
    maxLimitMicros: 100_000_000n,
    mode: 'sandbox',
  },
  // Usable only on a server where the live provider was switched on by configuration. Elsewhere job creation is refused.
  'live-model-brief': {
    id: 'live-model-brief',
    description: 'Public data only. One real model provider, fixed prompts, real charges.',
    approvedProviders: ['anthropic'],
    allowedTools: Object.keys(LIVE_TOOLS),
    dataClass: 'public',
    maxLimitMicros: 5_000_000n,
    mode: 'live',
  },
};
