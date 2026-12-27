export type Role = 'owner' | 'operator';

export interface Actor {
  workspaceId: string;
  actorId: string;
}

/** simulated jobs run on in-process test doubles. live jobs may reach a real provider and cost real money. */
export type JobMode = 'simulated' | 'live';

export type JobStatus = 'open' | 'frozen' | 'canceled';

export interface Job {
  id: string;
  workspaceId: string;
  clientRef: string;
  policyId: string | null;
  mode: JobMode;
  currency: string;
  limitMicros: bigint;
  policyVersion: number;
  deadline: Date | null;
  approvedProviders: string[];
  allowedTools: string[];
  dataClass: string;
  operatorId: string;
  status: JobStatus;
  statusReason: string | null;
  clientFeeMicros: bigint | null;
  createdAt: Date;
}

/** reserved, dispatching and unknown all hold money. Only settled carries a charge. */
export type OperationState = 'denied' | 'reserved' | 'dispatching' | 'unknown' | 'settled' | 'released';

export interface Operation {
  id: string;
  jobId: string;
  clientKey: string;
  fingerprint: string;
  label: string;
  provider: string;
  tool: string;
  quoteMaxMicros: bigint;
  quoteExpiresAt: Date;
  reservedMicros: bigint;
  confirmedMicros: bigint | null;
  releasedMicros: bigint;
  providerRequestId: string | null;
  state: OperationState;
  reason: string | null;
  policyVersion: number;
  dispatchAttempts: number;
}

export interface OperationRequest {
  sdk?: string;
  clientKey: string;
  label: string;
  provider: string;
  tool: string;
  currency: string;
  /** null means the provider gave no upper bound. Such a request is never reserved. */
  maxMicros: bigint | null;
  quoteExpiresAt: Date;
  /** Set by a caller that owns the quote itself, so a retry matches even though the quote was fetched again. */
  fingerprint?: string;
}

export interface LedgerEvent {
  seq: bigint;
  jobId: string;
  operationId: string | null;
  type: string;
  actorId: string;
  payload: Record<string, unknown>;
  createdAt: Date;
}

export interface Amendment {
  id: string;
  jobId: string;
  requestedBy: string;
  requestedLimitMicros: bigint;
  policyVersion: number;
  expiresAt: Date;
  state: 'pending' | 'approved' | 'rejected' | 'expired';
  decidedBy: string | null;
}
