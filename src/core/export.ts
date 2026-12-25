import type { Statement } from './statement.ts';

const KNOWN_REASONS = new Set([
  'over_limit',
  'quote_expired',
  'deadline_passed',
  'provider_not_approved',
  'tool_not_allowed',
  'local_runner_unavailable',
  'job_frozen',
  'job_canceled',
  'overcharge',
  'provider_timeout',
  'worker_interrupted',
  'provider_rejected',
  'earlier_step_stopped',
  'never_dispatched',
  'stopped_by_operator',
  'provider_auth_failed',
  'provider_rate_limited',
  'provider_spend_cap_reached',
  'resolved_by_owner',
  'no_charge_reported_by_caller',
  'canceled_by_owner',
]);
const KNOWN_PATTERN = /^(already_(denied|reserved|dispatching|unknown|settled|released)|[a-z_]+_before_dispatch)$/;

/**
 * Reasons written by this service pass through. Anything else came from a provider or an operator as free text
 * and may quote a prompt or a credential, so it leaves the service only as a generic code.
 */
export function publicReason(reason: string | null, fallback = 'provider_reported_failure'): string | null {
  if (reason === null) return null;
  return KNOWN_REASONS.has(reason) || KNOWN_PATTERN.test(reason) ? reason : fallback;
}

/** The provider chooses this value. If it is anything other than a plain identifier it is withheld, since it could echo content. */
export function publicProviderId(id: string | null): string | null {
  if (id === null) return null;
  return /^[A-Za-z0-9._:-]{1,128}$/.test(id) ? id : 'withheld';
}

export const OMISSIONS = [
  'Prompts and model outputs',
  'Client documents',
  'Credentials',
  'Full provider responses and provider failure detail',
  'Free-text operator notes',
];

export const SIMULATED_NOTICE = 'Simulated prices. No external charges.';
/** A live charge is this service's own arithmetic on reported usage. Only the provider's invoice is the bill. */
export const LIVE_NOTICE = 'Live provider. Charges are computed from reported usage and a configured price table, not from the provider invoice.';

/** The caller's code made the request and stated the charge. Nothing here was read from a provider. */
export const CALLER_NOTICE =
  'Caller-reported. Your own code called the provider and reported each charge. Vesuna did not contact the provider or check an invoice.';

export type Reconciliation = 'reconciled' | 'reported_by_caller' | 'pending' | 'released_no_charge' | 'not_applicable';

export interface ExportLine {
  operationId: string;
  label: string;
  provider: string;
  quotedMaxMicros: bigint;
  state: string;
  reconciliation: Reconciliation;
  confirmedMicros: bigint | null;
  heldMicros: bigint;
  releasedMicros: bigint;
  /** Calls observed at the test adapter when that log exists, otherwise dispatch permits granted by the ledger. */
  dispatches: number;
  providerRequestId: string | null;
  reason: string | null;
}

export interface StatementExport {
  mode: string;
  notice: string | null;
  jobId: string;
  generatedAt: string;
  build: string;
  schemaVersion: number;
  currency: string;
  status: string;
  statusReason: string | null;
  policyVersion: number;
  limitMicros: bigint;
  limitHistory: Statement['limitHistory'];
  limitRequests: Statement['limitRequests'];
  totals: { confirmedMicros: bigint; heldMicros: bigint; releasedMicros: bigint; availableMicros: bigint; rejectedCount: number };
  marginAfterApiChargesMicros: bigint | null;
  marginUnavailableReason: string | null;
  incidents: Statement['incidents'];
  incidentReviews: Statement['incidentReviews'];
  incidentsAwaitingReview: number;
  operations: ExportLine[];
  omissions: string[];
}

const RECONCILIATION: Record<string, Reconciliation> = {
  settled: 'reconciled',
  held: 'pending',
  unknown: 'pending',
  released: 'released_no_charge',
  denied: 'not_applicable',
};

export function buildExport(
  statement: Statement,
  meta: { generatedAt: Date; build: string; schemaVersion: number; observedDispatches?: Record<string, number>; callerReported?: boolean },
): StatementExport {
  const reconciliation = (state: string): Reconciliation =>
    meta.callerReported && state === 'settled' ? 'reported_by_caller' : (RECONCILIATION[state] ?? 'pending');
  return {
    mode: statement.mode,
    notice: meta.callerReported ? CALLER_NOTICE : statement.mode === 'simulated' ? SIMULATED_NOTICE : statement.mode === 'live' ? LIVE_NOTICE : null,
    jobId: statement.jobId,
    generatedAt: meta.generatedAt.toISOString(),
    build: meta.build,
    schemaVersion: meta.schemaVersion,
    currency: statement.currency,
    status: statement.status,
    statusReason: publicReason(statement.statusReason, 'operator_note_withheld'),
    policyVersion: statement.policyVersion,
    limitMicros: statement.limitMicros,
    limitHistory: statement.limitHistory,
    limitRequests: statement.limitRequests,
    totals: {
      confirmedMicros: statement.confirmedMicros,
      heldMicros: statement.heldMicros,
      releasedMicros: statement.releasedMicros,
      availableMicros: statement.availableMicros,
      rejectedCount: statement.rejectedCount,
    },
    marginAfterApiChargesMicros: statement.marginAfterApiChargesMicros,
    marginUnavailableReason: statement.marginUnavailableReason,
    incidents: statement.incidents,
    incidentReviews: statement.incidentReviews,
    incidentsAwaitingReview: statement.incidentsAwaitingReview,
    operations: statement.lines.map((line) => ({
      operationId: line.operationId,
      label: line.label,
      provider: line.provider,
      quotedMaxMicros: line.quotedMaxMicros,
      state: line.state,
      reconciliation: reconciliation(line.state),
      confirmedMicros: line.confirmedMicros,
      heldMicros: line.heldMicros,
      releasedMicros: line.releasedMicros,
      dispatches: meta.observedDispatches?.[line.operationId] ?? line.dispatchAttempts,
      providerRequestId: publicProviderId(line.providerRequestId),
      reason: publicReason(line.reason),
    })),
    omissions: OMISSIONS,
  };
}

type Cell = string | number | bigint | null;

/**
 * Text that a spreadsheet would run as a formula gets a leading apostrophe. Numbers this service produced itself
 * are passed as number or bigint and stay untouched, so a negative balance is still a number in the sheet.
 */
export function csvCell(value: Cell): string {
  if (value === null) return '';
  let text = String(value);
  if (typeof value === 'string' && /^\s*[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text)) text = `"${text.replaceAll('"', '""')}"`;
  return text;
}

export const toCsv = (rows: Cell[][]): string => `${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;

const CSV_HEADER = [
  'record',
  'mode',
  'job_id',
  'operation_id',
  'label',
  'provider',
  'state',
  'reconciliation',
  'quoted_max_micros',
  'confirmed_micros',
  'held_micros',
  'released_micros',
  'dispatches',
  'provider_request_id',
  'reason',
  'limit_micros',
  'available_micros',
  'currency',
  'generated_at',
  'build',
  'limit_request_id',
  'previous_limit_micros',
];

/** Every row repeats the mode, so a cropped or filtered sheet still says whether the statement is simulated or live. */
export function exportToCsv(data: StatementExport): string {
  const tail = (limit: bigint | null, available: bigint | null, requestId: string | null = null, previous: bigint | null = null): Cell[] => [
    limit,
    available,
    data.currency,
    data.generatedAt,
    data.build,
    requestId,
    previous,
  ];
  const rows: Cell[][] = [CSV_HEADER];
  for (const line of data.operations) {
    rows.push([
      'operation',
      data.mode,
      data.jobId,
      line.operationId,
      line.label,
      line.provider,
      line.state,
      line.reconciliation,
      line.quotedMaxMicros,
      line.confirmedMicros,
      line.heldMicros,
      line.releasedMicros,
      line.dispatches,
      line.providerRequestId,
      line.reason,
      ...tail(null, null),
    ]);
  }
  // A limit request row carries the limit that was asked for. Only an approved one changed the budget.
  for (const request of data.limitRequests) {
    rows.push([
      'limit_request',
      data.mode,
      data.jobId,
      null,
      null,
      null,
      request.state,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      ...tail(request.requestedMicros, null, request.requestId, request.fromMicros),
    ]);
  }
  // Quoted maximums are left blank on the total row: a ceiling on a blocked request is not a cost and not a saving.
  rows.push([
    'total',
    data.mode,
    data.jobId,
    null,
    null,
    null,
    data.status,
    null,
    null,
    data.totals.confirmedMicros,
    data.totals.heldMicros,
    data.totals.releasedMicros,
    null,
    null,
    null,
    ...tail(data.limitMicros, data.totals.availableMicros),
  ]);
  return toCsv(rows);
}

export const toJson = (value: unknown, indent?: number): string => JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v), indent);
