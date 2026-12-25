import type { LedgerEvent } from './types.ts';

export interface StatementLine {
  operationId: string;
  label: string;
  provider: string;
  tool: string;
  quotedMaxMicros: bigint;
  state: 'denied' | 'held' | 'unknown' | 'settled' | 'released';
  heldMicros: bigint;
  confirmedMicros: bigint | null;
  releasedMicros: bigint;
  reason: string | null;
  providerRequestId: string | null;
  dispatchAttempts: number;
}

export interface LimitRequest {
  requestId: string;
  fromMicros: bigint;
  requestedMicros: bigint;
  policyVersion: number;
  expiresAt: string;
  state: 'pending' | 'approved' | 'rejected' | 'expired';
}

export interface Statement {
  jobId: string;
  mode: string;
  currency: string;
  status: string;
  statusReason: string | null;
  policyVersion: number;
  limitMicros: bigint;
  limitHistory: { fromMicros: bigint; toMicros: bigint; policyVersion: number }[];
  /** Every request to change the limit, decided or not. A request nobody decided stays pending here even after it lapses. */
  limitRequests: LimitRequest[];
  confirmedMicros: bigint;
  heldMicros: bigint;
  releasedMicros: bigint;
  /** Negative only after an overcharge. The excess is shown, never clipped to zero. */
  availableMicros: bigint;
  rejectedCount: number;
  incidents: { operationId: string; reservedMicros: bigint; chargedMicros: bigint; excessMicros: bigint }[];
  /** Each time the owner read the overcharges and reopened the job. incidents is how many they had read by then. */
  incidentReviews: { decision: 'resumed'; incidents: number; at: string }[];
  /** Overcharges recorded after the last review, or all of them when there was none. */
  incidentsAwaitingReview: number;
  /** Agreed fee minus reconciled model and tool costs. Null while the fee or any charge is unknown. */
  marginAfterApiChargesMicros: bigint | null;
  marginUnavailableReason: string | null;
  lines: StatementLine[];
  lastSeq: bigint;
}

const big = (value: unknown): bigint => BigInt(value as string);

/** Rebuilds the statement from the journal alone, so the report cannot drift from the recorded decisions. */
export function foldEvents(events: LedgerEvent[]): Statement {
  const first = events[0];
  if (first?.type !== 'job.created') throw new Error('Journal must start with job.created.');

  const lines = new Map<string, StatementLine>();
  const statement: Statement = {
    jobId: first.jobId,
    mode: String(first.payload.mode),
    currency: String(first.payload.currency),
    status: 'open',
    statusReason: null,
    policyVersion: Number(first.payload.policyVersion),
    limitMicros: big(first.payload.limitMicros),
    limitHistory: [],
    limitRequests: [],
    confirmedMicros: 0n,
    heldMicros: 0n,
    releasedMicros: 0n,
    availableMicros: 0n,
    rejectedCount: 0,
    incidents: [],
    incidentReviews: [],
    incidentsAwaitingReview: 0,
    marginAfterApiChargesMicros: null,
    marginUnavailableReason: null,
    lines: [],
    lastSeq: first.seq,
  };
  const fee = first.payload.clientFeeMicros == null ? null : big(first.payload.clientFeeMicros);

  const line = (event: LedgerEvent): StatementLine => {
    const found = event.operationId ? lines.get(event.operationId) : undefined;
    if (!found) throw new Error(`Event ${event.seq} refers to an operation with no opening entry.`);
    return found;
  };

  for (const event of events.slice(1)) {
    const p = event.payload;
    statement.lastSeq = event.seq;
    switch (event.type) {
      case 'operation.reserved':
      case 'operation.denied': {
        const denied = event.type === 'operation.denied';
        lines.set(event.operationId!, {
          operationId: event.operationId!,
          label: String(p.label),
          provider: String(p.provider),
          tool: String(p.tool),
          quotedMaxMicros: big(p.maxMicros),
          state: denied ? 'denied' : 'held',
          heldMicros: denied ? 0n : big(p.maxMicros),
          confirmedMicros: null,
          releasedMicros: 0n,
          reason: denied ? String(p.reason) : null,
          providerRequestId: null,
          dispatchAttempts: 0,
        });
        break;
      }
      case 'operation.dispatch_started':
        line(event).dispatchAttempts += 1;
        break;
      case 'operation.outcome_unknown': {
        const l = line(event);
        l.state = 'unknown';
        l.reason = String(p.reason);
        break;
      }
      case 'operation.settled': {
        const l = line(event);
        l.state = 'settled';
        l.heldMicros = 0n;
        l.confirmedMicros = big(p.chargedMicros);
        l.releasedMicros = big(p.releasedMicros);
        l.providerRequestId = String(p.providerRequestId);
        l.reason = null;
        break;
      }
      case 'operation.released': {
        const l = line(event);
        l.state = 'released';
        l.releasedMicros = l.heldMicros;
        l.heldMicros = 0n;
        l.reason = String(p.reason);
        break;
      }
      case 'incident.overcharge':
        statement.incidents.push({
          operationId: event.operationId!,
          reservedMicros: big(p.reservedMicros),
          chargedMicros: big(p.chargedMicros),
          excessMicros: big(p.excessMicros),
        });
        break;
      case 'job.frozen':
        statement.status = 'frozen';
        statement.statusReason = String(p.reason);
        break;
      case 'job.resumed':
        // A canceled job stays canceled. Only a freeze is lifted.
        if (statement.status === 'frozen') {
          statement.status = 'open';
          statement.statusReason = null;
        }
        statement.incidentReviews.push({ decision: 'resumed', incidents: Number(p.acknowledgedIncidents), at: event.createdAt.toISOString() });
        break;
      case 'job.canceled':
        statement.status = 'canceled';
        statement.statusReason = String(p.reason);
        break;
      case 'amendment.requested':
        statement.limitRequests.push({
          requestId: String(p.amendmentId),
          fromMicros: big(p.currentLimitMicros),
          requestedMicros: big(p.requestedLimitMicros),
          policyVersion: Number(p.policyVersion),
          expiresAt: String(p.expiresAt),
          state: 'pending',
        });
        break;
      case 'amendment.rejected':
      case 'amendment.expired': {
        const request = statement.limitRequests.find((r) => r.requestId === p.amendmentId);
        if (request) request.state = event.type === 'amendment.rejected' ? 'rejected' : 'expired';
        break;
      }
      case 'amendment.approved': {
        const request = statement.limitRequests.find((r) => r.requestId === p.amendmentId);
        if (request) request.state = 'approved';
        statement.limitHistory.push({
          fromMicros: big(p.oldLimitMicros),
          toMicros: big(p.newLimitMicros),
          policyVersion: Number(p.newPolicyVersion),
        });
        statement.limitMicros = big(p.newLimitMicros);
        statement.policyVersion = Number(p.newPolicyVersion);
        break;
      }
      default:
        break;
    }
  }

  statement.lines = [...lines.values()];
  for (const l of statement.lines) {
    statement.confirmedMicros += l.confirmedMicros ?? 0n;
    statement.heldMicros += l.heldMicros;
    statement.releasedMicros += l.releasedMicros;
    if (l.state === 'denied') statement.rejectedCount += 1;
  }
  statement.availableMicros = statement.limitMicros - statement.confirmedMicros - statement.heldMicros;

  statement.incidentsAwaitingReview = statement.incidents.length - (statement.incidentReviews.at(-1)?.incidents ?? 0);

  if (fee === null) statement.marginUnavailableReason = 'client_fee_unknown';
  else if (statement.heldMicros > 0n) statement.marginUnavailableReason = 'charges_pending';
  else if (statement.incidentsAwaitingReview > 0) statement.marginUnavailableReason = 'incident_under_review';
  else statement.marginAfterApiChargesMicros = fee - statement.confirmedMicros;

  return statement;
}
