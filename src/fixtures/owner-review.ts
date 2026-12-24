import { ProviderDouble } from '../adapters/double.ts';
import { MARKET_BRIEF } from './market-brief.ts';

export interface RouteFixture {
  id: string;
  name: string;
  /** A made-up model name. No real model stands behind any route in this example. */
  model: string;
  provider: string;
  tool: string;
  maxMicros: bigint;
  simulatedChargeMicros: bigint;
  /** Quoted maximum once the visitor switches on the simulated price change. Null when the route has no such variant. */
  raisedMaxMicros: bigint | null;
  outputs: string[];
  constraint: string;
}

/**
 * One job that is blocked on its third call and then waits for a decision. Everything here is a fixture:
 * the dataset has no rows, the questions are never answered and the prices are invented for the example.
 */
export const OWNER_REVIEW = {
  id: 'owner-review',
  name: MARKET_BRIEF.name,
  startLimitMicros: 500_000n,
  firstSteps: MARKET_BRIEF.steps.slice(0, 2),
  approvedProviders: ['example-model', 'example-data'],
  allowedTools: ['summarize', 'dataset-lookup', 'follow-up', 'follow-up-compact'],
  dataClass: 'public',
  dataset: { id: 'sample-market-figures', label: 'Sample market figures', note: 'A named fixture. This example holds no rows for it and no data is read.' },
  questions: [
    { id: 'fastest-line', text: 'Which product line grew fastest in the latest quarter?' },
    { id: 'largest-region', text: 'Which region holds the largest share of sales?' },
    { id: 'price-trend', text: 'How did the average selling price change over the year?' },
  ],
  outputs: [
    { id: 'short-answer', label: 'Short answer, one paragraph' },
    { id: 'table', label: 'Table with the rows it used' },
  ],
  /** Listed in order of preference. The first one that the policy permits and that supports the output is the preferred route. */
  routes: [
    {
      id: 'standard',
      name: 'Standard route',
      model: 'fixture-model-standard',
      provider: 'example-model',
      tool: 'follow-up',
      maxMicros: 100_000n,
      simulatedChargeMicros: 100_000n,
      raisedMaxMicros: 120_000n,
      outputs: ['short-answer', 'table'],
      constraint: 'Supports both outputs. Reads the full lookup result.',
    },
    {
      id: 'compact',
      name: 'Compact route',
      model: 'fixture-model-compact',
      provider: 'example-model',
      tool: 'follow-up-compact',
      maxMicros: 60_000n,
      simulatedChargeMicros: 50_000n,
      raisedMaxMicros: null,
      outputs: ['short-answer'],
      constraint: 'Short answers only. Reads a trimmed lookup result.',
    },
    {
      id: 'partner',
      name: 'Partner route',
      model: 'fixture-model-partner',
      provider: 'example-partner',
      tool: 'follow-up',
      maxMicros: 40_000n,
      simulatedChargeMicros: 40_000n,
      raisedMaxMicros: null,
      outputs: ['short-answer', 'table'],
      constraint: 'Supports both outputs. Hosted by a provider outside this job’s data policy.',
    },
  ] satisfies RouteFixture[],
};

export const FOLLOW_UP_TOOLS = new Set(OWNER_REVIEW.routes.map((route) => route.tool));

export const routeMax = (route: RouteFixture, priceRaised: boolean): bigint =>
  priceRaised && route.raisedMaxMicros !== null ? route.raisedMaxMicros : route.maxMicros;

/**
 * Fresh doubles for one request. A raised price is billed at the raised maximum, so the example stays
 * within its own quote.
 */
export function reviewDoubles(priceRaised: boolean): Map<string, ProviderDouble> {
  const tables = new Map<string, { prices: Record<string, bigint>; tariffs: Record<string, bigint> }>();
  const add = (provider: string, tool: string, charge: bigint, max: bigint) => {
    const table = tables.get(provider) ?? { prices: {}, tariffs: {} };
    table.prices[tool] = charge;
    table.tariffs[tool] = max;
    tables.set(provider, table);
  };
  for (const step of OWNER_REVIEW.firstSteps) add(step.provider, step.tool, step.simulatedChargeMicros, step.maxMicros);
  for (const route of OWNER_REVIEW.routes) {
    const raised = priceRaised && route.raisedMaxMicros !== null;
    add(route.provider, route.tool, raised ? route.raisedMaxMicros! : route.simulatedChargeMicros, routeMax(route, priceRaised));
  }
  return new Map([...tables].map(([provider, table]) => [provider, new ProviderDouble(provider, table.prices, {}, table.tariffs)]));
}
