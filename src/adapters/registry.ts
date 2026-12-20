import { sandboxDoubles } from '../fixtures/market-brief.ts';
import type { ProviderAdapter } from './provider.ts';

export interface RegisteredProvider {
  adapter: ProviderAdapter;
  kind: 'test-double';
  /** Where request data goes. Shown to the caller with every decision. */
  destination: string;
}

/**
 * The only way to name an upstream. Callers pick a registered provider by name and can never supply a URL,
 * so the set of destinations is fixed by this file and reviewed with the code.
 */
export type Registry = Map<string, RegisteredProvider>;

export function sandboxRegistry(): Registry {
  const registry: Registry = new Map();
  for (const [name, adapter] of sandboxDoubles()) {
    registry.set(name, { adapter, kind: 'test-double', destination: 'In-process test double. Nothing leaves the server.' });
  }
  return registry;
}
