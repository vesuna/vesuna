import { type DispatchRequest, type ProviderAdapter, type ProviderOutcome, ProviderTimeout, type Quote } from './provider.ts';

export type Behavior = 'ok' | 'accept_then_timeout' | 'fail_no_charge';

export interface DoubleCall {
  provider: string;
  operationId: string;
  idempotencyKey: string;
  tool: string;
}

/**
 * In-process stand-in for a paid provider. Prices are fixed by the test or scenario, nothing leaves the process,
 * and every inbound call is logged so a test can assert that a blocked request never arrived.
 */
export class ProviderDouble implements ProviderAdapter {
  readonly name: string;
  readonly calls: DoubleCall[] = [];
  /** Tests change these between calls to script a failure. */
  readonly behaviors: Record<string, Behavior>;
  failureReason = 'provider_rejected';
  /** Appended to the request id. Lets a test play a provider that echoes content into its own identifier. */
  requestIdNote = '';
  quoteTtlMs = 5 * 60_000;
  private readonly prices: Record<string, bigint>;
  private readonly tariffs: Record<string, bigint | null>;
  private readonly accepted = new Map<string, ProviderOutcome>();

  /** prices are what gets billed. tariffs are the quoted maximums and default to the prices. */
  constructor(name: string, prices: Record<string, bigint>, behaviors: Record<string, Behavior> = {}, tariffs: Record<string, bigint | null> = prices) {
    this.name = name;
    this.prices = prices;
    this.behaviors = behaviors;
    this.tariffs = tariffs;
  }

  async quote(tool: string, now: Date): Promise<Quote | null> {
    const maxMicros = this.tariffs[tool];
    if (maxMicros === undefined) return null;
    return { maxMicros, expiresAt: new Date(now.getTime() + this.quoteTtlMs) };
  }

  async dispatch(request: DispatchRequest): Promise<ProviderOutcome> {
    this.calls.push({ provider: this.name, operationId: request.operationId, idempotencyKey: request.idempotencyKey, tool: request.tool });
    // Lets concurrent callers interleave the way they would around a real network call.
    await new Promise((resolve) => setImmediate(resolve));

    const price = this.prices[request.tool];
    if (price === undefined) throw new Error(`No scripted price for ${request.tool}.`);
    const behavior = this.behaviors[request.tool] ?? 'ok';

    let outcome = this.accepted.get(request.idempotencyKey);
    if (!outcome) {
      const providerRequestId = `${this.name}-${this.accepted.size + 1}${this.requestIdNote}`;
      outcome =
        behavior === 'fail_no_charge'
          ? { kind: 'no_charge', providerRequestId, reason: this.failureReason }
          : { kind: 'charged', providerRequestId, chargedMicros: price };
      this.accepted.set(request.idempotencyKey, outcome);
    }
    if (behavior === 'accept_then_timeout') throw new ProviderTimeout(this.name);
    return outcome;
  }

  async lookup(idempotencyKey: string): Promise<ProviderOutcome | null> {
    return this.accepted.get(idempotencyKey) ?? null;
  }

  callsFor(operationId: string): number {
    return this.calls.filter((call) => call.operationId === operationId).length;
  }
}
