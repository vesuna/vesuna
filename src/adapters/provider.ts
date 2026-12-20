export interface DispatchRequest {
  /** Stable per operation. A provider that supports deduplication must treat repeats as one request. */
  idempotencyKey: string;
  operationId: string;
  tool: string;
  maxMicros: bigint;
}

export type ProviderOutcome =
  { kind: 'charged'; providerRequestId: string; chargedMicros: bigint } | { kind: 'no_charge'; providerRequestId: string; reason: string };

/** Thrown when the reply was lost. The request may still have been accepted and billed. */
export class ProviderTimeout extends Error {
  constructor(provider: string) {
    super(`No reply from ${provider}.`);
    this.name = 'ProviderTimeout';
  }
}

export interface Quote {
  /** null means the provider would not commit to an upper bound. */
  maxMicros: bigint | null;
  expiresAt: Date;
}

export interface ProviderAdapter {
  readonly name: string;
  /** Null when the provider does not offer this tool at all. */
  quote(tool: string, now: Date): Promise<Quote | null>;
  dispatch(request: DispatchRequest): Promise<ProviderOutcome>;
  /** Asks the provider what happened to an earlier request. Null means it has no record of it. */
  lookup(idempotencyKey: string): Promise<ProviderOutcome | null>;
}
