import { LIVE_TOOLS } from './adapters/live-tools.ts';
import type { JobMode } from './core/types.ts';
import { ANY, LOCAL_ONLY } from './ledger/ledger.ts';

export interface Policy {
  id: string;
  description: string;
  approvedProviders: string[];
  allowedTools: string[];
  dataClass: string;
  maxLimitMicros: bigint;
  mode: JobMode;
}

export const CALLER_REPORTED = 'caller-reported';

// Ids that jobs created before a rename still carry. They resolve, and are listed nowhere.
const FORMER_POLICY_IDS: Record<string, string> = { 'sandbox-market-brief': 'market-brief' };

export const currentPolicyId = (id: string | null): string | null => (id !== null && Object.hasOwn(FORMER_POLICY_IDS, id) ? FORMER_POLICY_IDS[id]! : id);

export function findPolicy(id: string | null): Policy | null {
  const current = currentPolicyId(id);
  return current !== null && Object.hasOwn(POLICIES, current) ? POLICIES[current]! : null;
}

/** Jobs are created from one of these. A caller chooses a policy and cannot widen it. */
export const POLICIES: Record<string, Policy> = {
  'market-brief': {
    id: 'market-brief',
    description: 'Public data only. Stand-in model and data adapters with simulated prices.',
    approvedProviders: ['example-model', 'example-data'],
    allowedTools: ['summarize', 'dataset-lookup', 'follow-up'],
    dataClass: 'public',
    maxLimitMicros: 100_000_000n,
    mode: 'simulated',
  },
  // No local runner exists yet, so every request under this policy is blocked. It is here to prove the block.
  'local-only': {
    id: 'local-only',
    description: 'Material that must stay on a local runner. Hosted providers are never used.',
    approvedProviders: ['example-model', 'example-data'],
    allowedTools: ['summarize', 'dataset-lookup', 'follow-up'],
    dataClass: LOCAL_ONLY,
    maxLimitMicros: 100_000_000n,
    mode: 'simulated',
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
  // The caller's own code reaches the provider with the caller's own key. This service decides before the call and
  // records the charge the caller reports afterwards. It contacts nobody, so a job may name any provider.
  [CALLER_REPORTED]: {
    id: CALLER_REPORTED,
    description: 'Your code calls the provider with its own key. Each request is reserved before the call and settled from the charge you report.',
    approvedProviders: [ANY],
    allowedTools: [ANY],
    dataClass: 'caller-held',
    maxLimitMicros: 100_000_000_000n,
    mode: 'live',
  },
};
