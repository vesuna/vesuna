import { createHash, randomUUID } from 'node:crypto';
import { conflict, forbidden, invalid, notFound } from '../core/errors.ts';
import { assertAmount, assertCurrency, CURRENCY } from '../core/money.ts';
import { foldEvents, type Statement } from '../core/statement.ts';
import type { Actor, Amendment, Job, JobMode, LedgerEvent, Operation, OperationRequest, Role } from '../core/types.ts';
import { type Db, type Queryable, tx } from './db.ts';

type Client = Queryable;

/** Data class of a job whose material may only be processed by a local runner. No hosted provider is allowed. */
export const LOCAL_ONLY = 'local_only';

/**
 * A provider or tool list holding this entry accepts any name. Only the caller-reported policy uses it: there the
 * caller's own code reaches the provider, so this service has no destination to restrict.
 */
export const ANY = '*';
const allows = (list: string[], name: string): boolean => list.includes(ANY) || list.includes(name);

const SYSTEM_PREFIX = 'system:';
const RECONCILER = `${SYSTEM_PREFIX}reconciler`;

/** Identity of the background reconciler. No token can carry it, because tokens only exist for member rows. */
export const systemActor = (workspaceId: string): Actor => ({ workspaceId, actorId: RECONCILER });

// The jobs table and the job.created event keep the word the schema's CHECK constraint was written with.
const STORED_SIMULATED = 'sandbox';
const toStoredMode = (mode: JobMode | undefined): string => (mode === 'live' ? 'live' : STORED_SIMULATED);
/** Turns the mode column of a jobs row into the public word. Any query that selects the column must pass it through here. */
export const fromStoredMode = (stored: unknown): JobMode => (stored === 'live' ? 'live' : 'simulated');

function toJob(row: any): Job {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    clientRef: row.client_ref,
    policyId: row.policy_id,
    mode: fromStoredMode(row.mode),
    currency: row.currency,
    limitMicros: BigInt(row.limit_micros),
    policyVersion: row.policy_version,
    deadline: row.deadline,
    approvedProviders: row.approved_providers,
    allowedTools: row.allowed_tools,
    dataClass: row.data_class,
    operatorId: row.operator_id,
    status: row.status,
    statusReason: row.status_reason,
    clientFeeMicros: row.client_fee_micros == null ? null : BigInt(row.client_fee_micros),
    createdAt: row.created_at,
  };
}

function toOperation(row: any): Operation {
  return {
    id: row.id,
    jobId: row.job_id,
    clientKey: row.client_key,
    fingerprint: row.fingerprint,
    label: row.label,
    provider: row.provider,
    tool: row.tool,
    quoteMaxMicros: BigInt(row.quote_max_micros),
    quoteExpiresAt: row.quote_expires_at,
    reservedMicros: BigInt(row.reserved_micros),
    confirmedMicros: row.confirmed_micros == null ? null : BigInt(row.confirmed_micros),
    releasedMicros: BigInt(row.released_micros),
    providerRequestId: row.provider_request_id,
    state: row.state,
    reason: row.reason,
    policyVersion: row.policy_version,
    dispatchAttempts: row.dispatch_attempts,
  };
}

function toAmendment(row: any): Amendment {
  return {
    id: row.id,
    jobId: row.job_id,
    requestedBy: row.requested_by,
    requestedLimitMicros: BigInt(row.requested_limit_micros),
    policyVersion: row.policy_version,
    expiresAt: row.expires_at,
    state: row.state,
    decidedBy: row.decided_by,
  };
}

function text(value: unknown, field: string, max = 200): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) {
    throw invalid('field_invalid', `${field} must be a string of 1 to ${max} characters.`);
  }
  return value;
}

function date(value: unknown, field: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw invalid('field_invalid', `${field} must be a valid date.`);
  return value;
}

export function fingerprint(request: OperationRequest): string {
  const canonical = JSON.stringify([
    request.label,
    request.provider,
    request.tool,
    request.currency,
    request.maxMicros === null ? null : request.maxMicros.toString(),
    request.quoteExpiresAt.toISOString(),
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}

async function roleOf(client: Client | Db, actor: Actor): Promise<Role | null> {
  if (actor.actorId === RECONCILER) return 'operator';
  const result = await client.query('SELECT role FROM members WHERE workspace_id = $1 AND actor_id = $2', [actor.workspaceId, actor.actorId]);
  return result.rows[0]?.role ?? null;
}

/**
 * Reads the job inside the caller's transaction. The database runs one transaction at a time, so no other
 * decision can change the job or its balance until this one commits.
 * A job in another workspace looks exactly like a missing one, so no metadata crosses tenants.
 */
async function lockJob(client: Client, actor: Actor, jobId: string): Promise<Job> {
  if (!(await roleOf(client, actor))) throw notFound('job_not_found');
  const result = await client.query('SELECT * FROM jobs WHERE id = $1 AND workspace_id = $2', [jobId, actor.workspaceId]);
  if (!result.rows[0]) throw notFound('job_not_found');
  return toJob(result.rows[0]);
}

async function lockOperation(client: Client, job: Job, operationId: string): Promise<Operation> {
  const result = await client.query('SELECT * FROM operations WHERE id = $1 AND job_id = $2', [operationId, job.id]);
  if (!result.rows[0]) throw notFound('operation_not_found');
  return toOperation(result.rows[0]);
}

async function jobIdOfOperation(db: Db, actor: Actor, operationId: string): Promise<string> {
  const result = await db.query('SELECT job_id FROM operations WHERE id = $1 AND workspace_id = $2', [operationId, actor.workspaceId]);
  if (!result.rows[0]) throw notFound('operation_not_found');
  return result.rows[0].job_id;
}

async function balance(client: Client, job: Job): Promise<{ confirmed: bigint; held: bigint; available: bigint }> {
  const result = await client.query(
    `SELECT COALESCE(SUM(confirmed_micros) FILTER (WHERE state = 'settled'), 0) AS confirmed,
            COALESCE(SUM(reserved_micros) FILTER (WHERE state IN ('reserved', 'dispatching', 'unknown')), 0) AS held
       FROM operations WHERE job_id = $1`,
    [job.id],
  );
  const confirmed = BigInt(result.rows[0].confirmed);
  const held = BigInt(result.rows[0].held);
  return { confirmed, held, available: job.limitMicros - confirmed - held };
}

async function append(
  client: Client,
  job: Job,
  operationId: string | null,
  type: string,
  actorId: string,
  payload: Record<string, unknown>,
  now: Date,
): Promise<void> {
  await client.query('INSERT INTO events (job_id, workspace_id, operation_id, type, actor_id, payload, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
    job.id,
    job.workspaceId,
    operationId,
    type,
    actorId,
    JSON.stringify(payload),
    now,
  ]);
}

async function updateOperation(client: Client, id: string, fields: Record<string, unknown>, now: Date): Promise<Operation> {
  const names = Object.keys(fields);
  const sets = names.map((name, index) => `${name} = $${index + 3}`).join(', ');
  const values = names.map((name) => (typeof fields[name] === 'bigint' ? String(fields[name]) : fields[name]));
  const result = await client.query(`UPDATE operations SET updated_at = $2, ${sets} WHERE id = $1 RETURNING *`, [id, now, ...values]);
  return toOperation(result.rows[0]);
}

export async function createWorkspace(
  db: Db,
  input: { id: string; name: string; members: { actorId: string; role: Role }[] },
  now = new Date(),
): Promise<void> {
  if (input.members.some((member) => member.actorId.startsWith(SYSTEM_PREFIX))) throw invalid('field_invalid', 'Reserved actor id.');
  await tx(db, async (client) => {
    // A deleted workspace's id is never handed out again, so nothing new can sit under its deletion record.
    const retired = await client.query('SELECT 1 FROM workspace_deletions WHERE workspace_id = $1', [input.id]);
    if (retired.rowCount) throw conflict('workspace_id_retired', 'This workspace id belonged to a deleted workspace.');
    await client.query('INSERT INTO workspaces (id, name, created_at) VALUES ($1, $2, $3)', [input.id, input.name, now]);
    for (const member of input.members) {
      await client.query('INSERT INTO members (workspace_id, actor_id, role) VALUES ($1, $2, $3)', [input.id, member.actorId, member.role]);
    }
  });
}

export interface CreateJobInput {
  clientRef: string;
  currency: string;
  limitMicros: bigint;
  approvedProviders: string[];
  allowedTools: string[];
  dataClass: string;
  deadline?: Date | null;
  clientFeeMicros?: bigint | null;
  policyId?: string | null;
  /** Defaults to simulated. Only a policy that names a live provider creates a live job. */
  mode?: JobMode;
}

export async function createJob(db: Db, actor: Actor, input: CreateJobInput, now = new Date()): Promise<Job> {
  assertCurrency(input.currency);
  const limit = assertAmount(input.limitMicros, { allowZero: true });
  const fee = input.clientFeeMicros == null ? null : assertAmount(input.clientFeeMicros, { allowZero: true });
  text(input.clientRef, 'clientRef');
  text(input.dataClass, 'dataClass');
  const deadline = input.deadline == null ? null : date(input.deadline, 'deadline');

  return tx(db, async (client) => {
    if (!(await roleOf(client, actor))) throw forbidden('not_a_member');
    const result = await client.query(
      `INSERT INTO jobs (id, workspace_id, client_ref, mode, currency, limit_micros, deadline, approved_providers,
                         allowed_tools, data_class, operator_id, client_fee_micros, created_at, policy_id)
       VALUES ($1, $2, $3, $14, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *`,
      [
        randomUUID(),
        actor.workspaceId,
        input.clientRef,
        CURRENCY,
        limit.toString(),
        deadline,
        input.approvedProviders,
        input.allowedTools,
        input.dataClass,
        actor.actorId,
        fee === null ? null : fee.toString(),
        now,
        input.policyId ?? null,
        toStoredMode(input.mode),
      ],
    );
    const job = toJob(result.rows[0]);
    await append(
      client,
      job,
      null,
      'job.created',
      actor.actorId,
      {
        mode: toStoredMode(job.mode),
        currency: job.currency,
        limitMicros: limit.toString(),
        policyVersion: job.policyVersion,
        clientFeeMicros: fee === null ? null : fee.toString(),
      },
      now,
    );
    return job;
  });
}

export async function getJob(db: Db, actor: Actor, jobId: string): Promise<Job> {
  return tx(db, (client) => lockJob(client, actor, jobId));
}

export interface Decision {
  outcome: 'reserved' | 'denied';
  /** True when this key had already been decided and the stored decision was returned. */
  replayed: boolean;
  operation: Operation;
  /** Balance after this decision. */
  availableMicros: bigint;
}

/**
 * Decides one paid request. Either it reserves the full quoted maximum or it is denied, and the decision
 * is stored under the client key so a retry gets the same answer instead of a second reservation.
 */
export async function requestOperation(db: Db, actor: Actor, jobId: string, request: OperationRequest, now = new Date()): Promise<Decision> {
  text(request.clientKey, 'clientKey');
  text(request.label, 'label');
  text(request.provider, 'provider');
  text(request.tool, 'tool');
  assertCurrency(request.currency);
  date(request.quoteExpiresAt, 'quoteExpiresAt');
  if (request.maxMicros === null) throw invalid('quote_unbounded', 'A request without an upper bound cannot be reserved.');
  const max = assertAmount(request.maxMicros, { allowZero: false });
  const print = request.fingerprint ?? fingerprint(request);

  return tx(db, async (client) => {
    const job = await lockJob(client, actor, jobId);

    const existing = await client.query('SELECT * FROM operations WHERE job_id = $1 AND client_key = $2', [job.id, request.clientKey]);
    if (existing.rows[0]) {
      const operation = toOperation(existing.rows[0]);
      if (operation.fingerprint !== print) throw conflict('key_reused', 'This key is already bound to a different request.');
      const { available } = await balance(client, job);
      return { outcome: operation.state === 'denied' ? 'denied' : 'reserved', replayed: true, operation, availableMicros: available };
    }

    const { available } = await balance(client, job);
    let reason: string | null = null;
    if (job.status !== 'open') reason = `job_${job.status}`;
    else if (job.deadline && now > job.deadline) reason = 'deadline_passed';
    else if (job.dataClass === LOCAL_ONLY) reason = 'local_runner_unavailable';
    else if (!allows(job.approvedProviders, request.provider)) reason = 'provider_not_approved';
    else if (!allows(job.allowedTools, request.tool)) reason = 'tool_not_allowed';
    else if (now >= request.quoteExpiresAt) reason = 'quote_expired';
    else if (max > available) reason = 'over_limit';

    const denied = reason !== null;
    const inserted = await client.query(
      `INSERT INTO operations (id, job_id, workspace_id, client_key, fingerprint, label, provider, tool, quote_max_micros,
                               quote_expires_at, reserved_micros, state, reason, policy_version, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $15) RETURNING *`,
      [
        randomUUID(),
        job.id,
        job.workspaceId,
        request.clientKey,
        print,
        request.label,
        request.provider,
        request.tool,
        max.toString(),
        request.quoteExpiresAt,
        denied ? '0' : max.toString(),
        denied ? 'denied' : 'reserved',
        reason,
        job.policyVersion,
        now,
      ],
    );
    const operation = toOperation(inserted.rows[0]);
    const shared = {
      ...(request.sdk ? { sdk: request.sdk } : {}),
      label: request.label,
      provider: request.provider,
      tool: request.tool,
      maxMicros: max.toString(),
      policyVersion: job.policyVersion,
    };
    if (denied) {
      await append(
        client,
        job,
        operation.id,
        'operation.denied',
        actor.actorId,
        {
          ...shared,
          reason,
          availableMicros: available.toString(),
          limitMicros: job.limitMicros.toString(),
        },
        now,
      );
      return { outcome: 'denied', replayed: false, operation, availableMicros: available };
    }
    await append(client, job, operation.id, 'operation.reserved', actor.actorId, shared, now);
    return { outcome: 'reserved', replayed: false, operation, availableMicros: available - max };
  });
}

export interface DispatchPermit {
  go: boolean;
  reason: string | null;
  operation: Operation;
}

/**
 * Last check before the provider is contacted. It grants the dispatch at most once per operation.
 * A hold that never left this process is released here, because no dispatch is a known fact at this point.
 */
export async function beginDispatch(db: Db, actor: Actor, operationId: string, now = new Date()): Promise<DispatchPermit> {
  const jobId = await jobIdOfOperation(db, actor, operationId);
  return tx(db, async (client) => {
    const job = await lockJob(client, actor, jobId);
    const operation = await lockOperation(client, job, operationId);
    if (operation.state !== 'reserved') return { go: false, reason: `already_${operation.state}`, operation };

    let stop: string | null = null;
    if (job.status !== 'open') stop = `job_${job.status}`;
    else if (job.deadline && now > job.deadline) stop = 'deadline_passed';
    else if (now >= operation.quoteExpiresAt) stop = 'quote_expired';
    else if (!allows(job.approvedProviders, operation.provider)) stop = 'provider_not_approved';

    if (stop) {
      const reason = `${stop}_before_dispatch`;
      const released = await updateOperation(client, operation.id, { state: 'released', reason, released_micros: operation.reservedMicros }, now);
      await append(
        client,
        job,
        operation.id,
        'operation.released',
        actor.actorId,
        {
          reason,
          releasedMicros: operation.reservedMicros.toString(),
          dispatched: false,
        },
        now,
      );
      return { go: false, reason, operation: released };
    }

    const started = await updateOperation(client, operation.id, { state: 'dispatching', dispatch_attempts: operation.dispatchAttempts + 1 }, now);
    await append(client, job, operation.id, 'operation.dispatch_started', actor.actorId, { attempt: started.dispatchAttempts }, now);
    return { go: true, reason: null, operation: started };
  });
}

/** The provider outcome is not known. The hold stays until the provider confirms a bill or a no-charge failure. */
export async function markUnknown(db: Db, actor: Actor, operationId: string, reason: string, now = new Date()): Promise<Operation> {
  const jobId = await jobIdOfOperation(db, actor, operationId);
  return tx(db, async (client) => {
    const job = await lockJob(client, actor, jobId);
    const operation = await lockOperation(client, job, operationId);
    if (operation.state !== 'dispatching') return operation;
    const unknown = await updateOperation(client, operation.id, { state: 'unknown', reason }, now);
    await append(client, job, operation.id, 'operation.outcome_unknown', actor.actorId, { reason }, now);
    return unknown;
  });
}

export interface Settlement {
  operation: Operation;
  replayed: boolean;
  overcharged: boolean;
}

/**
 * Records the confirmed bill exactly once and frees the unused part of the hold.
 * A bill above the reservation is recorded in full and freezes the job for review.
 */
export async function settle(
  db: Db,
  actor: Actor,
  operationId: string,
  bill: { providerRequestId: string; chargedMicros: bigint },
  now = new Date(),
): Promise<Settlement> {
  text(bill.providerRequestId, 'providerRequestId');
  const charged = assertAmount(bill.chargedMicros, { allowZero: true });
  const jobId = await jobIdOfOperation(db, actor, operationId);

  return tx(db, async (client) => {
    const job = await lockJob(client, actor, jobId);
    const operation = await lockOperation(client, job, operationId);

    if (operation.state === 'settled') {
      if (operation.providerRequestId !== bill.providerRequestId || operation.confirmedMicros !== charged) {
        throw conflict('settlement_mismatch', 'This operation is already settled with a different bill.');
      }
      return { operation, replayed: true, overcharged: operation.confirmedMicros > operation.reservedMicros };
    }
    if (operation.state !== 'dispatching' && operation.state !== 'unknown') {
      throw conflict('not_awaiting_settlement', `Operation is ${operation.state}.`);
    }

    const overcharged = charged > operation.reservedMicros;
    const released = overcharged ? 0n : operation.reservedMicros - charged;
    const settled = await updateOperation(
      client,
      operation.id,
      {
        state: 'settled',
        reason: overcharged ? 'overcharge' : null,
        confirmed_micros: charged,
        released_micros: released,
        provider_request_id: bill.providerRequestId,
      },
      now,
    );
    await append(
      client,
      job,
      operation.id,
      'operation.settled',
      actor.actorId,
      {
        providerRequestId: bill.providerRequestId,
        chargedMicros: charged.toString(),
        releasedMicros: released.toString(),
      },
      now,
    );

    if (overcharged) {
      await append(
        client,
        job,
        operation.id,
        'incident.overcharge',
        actor.actorId,
        {
          reservedMicros: operation.reservedMicros.toString(),
          chargedMicros: charged.toString(),
          excessMicros: (charged - operation.reservedMicros).toString(),
        },
        now,
      );
      if (job.status === 'open') {
        await client.query("UPDATE jobs SET status = 'frozen', status_reason = 'overcharge' WHERE id = $1", [job.id]);
        await append(client, job, operation.id, 'job.frozen', actor.actorId, { reason: 'overcharge' }, now);
      }
    }
    return { operation: settled, replayed: false, overcharged };
  });
}

/**
 * Owner-only. Closes a hold that the provider cannot report on, from the owner's own reading of the provider's
 * usage record. It is the only way out of an unknown outcome when a provider offers no lookup, and the event
 * it writes carries the owner's id, so the statement shows a person made the call.
 */
export async function resolveUnknown(
  db: Db,
  actor: Actor,
  jobId: string,
  operationId: string,
  input: { chargedMicros: bigint | null; providerRequestId?: string },
  now = new Date(),
): Promise<Operation> {
  if ((await roleOf(db, actor)) !== 'owner') {
    // Same answer for a stranger and for an operator of another workspace: the job lookup below decides what exists.
    await getOperation(db, actor, jobId, operationId);
    throw forbidden('owner_required');
  }
  const operation = await getOperation(db, actor, jobId, operationId);
  if (operation.state !== 'unknown') throw conflict('not_unknown', `Operation is ${operation.state}. Only an unknown outcome can be resolved by hand.`);
  if (input.chargedMicros === null) return confirmNoCharge(db, actor, operationId, 'resolved_by_owner', now);
  const bill = { providerRequestId: input.providerRequestId ?? 'resolved-by-owner', chargedMicros: input.chargedMicros };
  return (await settle(db, actor, operationId, bill, now)).operation;
}

/** The provider confirmed that nothing was charged. Frees the hold once and keeps the failure reason. */
export async function confirmNoCharge(db: Db, actor: Actor, operationId: string, reason: string, now = new Date()): Promise<Operation> {
  text(reason, 'reason');
  const jobId = await jobIdOfOperation(db, actor, operationId);
  return tx(db, async (client) => {
    const job = await lockJob(client, actor, jobId);
    const operation = await lockOperation(client, job, operationId);
    if (operation.state === 'released') return operation;
    if (operation.state !== 'dispatching' && operation.state !== 'unknown') {
      throw conflict('not_awaiting_settlement', `Operation is ${operation.state}.`);
    }
    const released = await updateOperation(client, operation.id, { state: 'released', reason, released_micros: operation.reservedMicros }, now);
    await append(
      client,
      job,
      operation.id,
      'operation.released',
      actor.actorId,
      {
        reason,
        releasedMicros: operation.reservedMicros.toString(),
        dispatched: true,
      },
      now,
    );
    return released;
  });
}

/**
 * Releases a reservation that never got a dispatch permit. Nothing was sent, so there is nothing to wait for.
 * An operation in any other state is returned unchanged.
 */
export async function releaseUndispatched(db: Db, actor: Actor, operationId: string, reason: string, now = new Date()): Promise<Operation> {
  text(reason, 'reason');
  const jobId = await jobIdOfOperation(db, actor, operationId);
  return tx(db, async (client) => {
    const job = await lockJob(client, actor, jobId);
    const operation = await lockOperation(client, job, operationId);
    if (operation.state !== 'reserved') return operation;
    const released = await updateOperation(client, operation.id, { state: 'released', reason, released_micros: operation.reservedMicros }, now);
    await append(
      client,
      job,
      operation.id,
      'operation.released',
      actor.actorId,
      { reason, releasedMicros: operation.reservedMicros.toString(), dispatched: false },
      now,
    );
    return released;
  });
}

export async function cancelJob(db: Db, actor: Actor, jobId: string, reason: string, now = new Date()): Promise<Job> {
  text(reason, 'reason');
  return tx(db, async (client) => {
    const job = await lockJob(client, actor, jobId);
    if (job.status === 'canceled') return job;
    await client.query("UPDATE jobs SET status = 'canceled', status_reason = $2 WHERE id = $1", [job.id, reason]);
    await append(client, job, null, 'job.canceled', actor.actorId, { reason }, now);
    return { ...job, status: 'canceled', statusReason: reason };
  });
}

export interface Publication {
  publicId: string;
  jobId: string;
  workspaceId: string;
  publishedAt: string;
}

const PUBLISHED = 'statement.published';
const WITHDRAWN = 'statement.withdrawn';
const iso = (value: unknown): string => (value instanceof Date ? value.toISOString() : String(value));

async function publicationOf(client: Queryable, job: { id: string; workspaceId: string }): Promise<Publication | null> {
  const result = await client.query(
    `SELECT type, payload, created_at FROM events WHERE job_id = $1 AND type IN ('${PUBLISHED}', '${WITHDRAWN}') ORDER BY seq DESC LIMIT 1`,
    [job.id],
  );
  const row = result.rows[0];
  if (!row || row.type !== PUBLISHED) return null;
  return { publicId: row.payload.publicId, jobId: job.id, workspaceId: job.workspaceId, publishedAt: iso(row.created_at) };
}

/**
 * Makes one job's statement readable by anyone who has its public id. The id is random and is not the job id,
 * so publishing one statement reveals nothing about the workspace's other jobs. Publishing twice returns the same id.
 */
export async function publishStatement(db: Db, actor: Actor, jobId: string, now = new Date()): Promise<Publication & { replayed: boolean }> {
  return tx(db, async (client) => {
    const job = await lockJob(client, actor, jobId);
    const existing = await publicationOf(client, job);
    if (existing) return { ...existing, replayed: true };
    const publicId = randomUUID().replaceAll('-', '');
    await append(client, job, null, PUBLISHED, actor.actorId, { publicId }, now);
    return { publicId, jobId: job.id, workspaceId: job.workspaceId, publishedAt: now.toISOString(), replayed: false };
  });
}

/** Takes the statement back out of public view. The old public id stops working and is never reused. */
export async function withdrawStatement(db: Db, actor: Actor, jobId: string, now = new Date()): Promise<{ withdrawn: boolean }> {
  return tx(db, async (client) => {
    const job = await lockJob(client, actor, jobId);
    const existing = await publicationOf(client, job);
    if (!existing) return { withdrawn: false };
    await append(client, job, null, WITHDRAWN, actor.actorId, { publicId: existing.publicId }, now);
    return { withdrawn: true };
  });
}

const STILL_PUBLIC = `e.type = '${PUBLISHED}' AND NOT EXISTS (SELECT 1 FROM events w WHERE w.job_id = e.job_id AND w.type = '${WITHDRAWN}' AND w.seq > e.seq)`;

/** Looks a statement up by its public id. No token is involved: the owner's publication is the permission. */
export async function findPublication(db: Db, publicId: string): Promise<Publication | null> {
  const result = await db.query(
    `SELECT e.job_id, e.workspace_id, e.created_at FROM events e WHERE json_extract(e.payload, '$.publicId') = $1 AND ${STILL_PUBLIC}`,
    [publicId],
  );
  const row = result.rows[0];
  return row ? { publicId, jobId: row.job_id, workspaceId: row.workspace_id, publishedAt: iso(row.created_at) } : null;
}

export async function listPublications(db: Db, limit = 50): Promise<Publication[]> {
  const result = await db.query(`SELECT e.job_id, e.workspace_id, e.created_at, e.payload FROM events e WHERE ${STILL_PUBLIC} ORDER BY e.seq DESC LIMIT $1`, [
    limit,
  ]);
  return result.rows.map((row) => ({ publicId: row.payload.publicId, jobId: row.job_id, workspaceId: row.workspace_id, publishedAt: iso(row.created_at) }));
}

export interface Resumption {
  job: Job;
  /** False when this review had already reopened the job, so the call changed nothing. */
  applied: boolean;
  acknowledgedIncidents: number;
  balance: { confirmed: bigint; held: bigint; available: bigint };
}

/**
 * Owner-only. Reopens a job frozen by a charge above its reservation. Every recorded charge stays as it is.
 * The owner states how many overcharges they have read, so one that lands in between is never accepted unseen.
 */
export async function resumeJob(db: Db, actor: Actor, jobId: string, input: { acknowledgedIncidents: number }, now = new Date()): Promise<Resumption> {
  const stated = input.acknowledgedIncidents;
  if (!Number.isSafeInteger(stated) || stated < 1) throw invalid('field_invalid', 'acknowledgedIncidents must be a whole number of 1 or more.');

  return tx(db, async (client) => {
    const job = await lockJob(client, actor, jobId);
    if ((await roleOf(client, actor)) !== 'owner') throw forbidden('owner_required');
    if (job.status === 'canceled') throw conflict('job_canceled', 'A canceled job cannot be resumed.');

    const incidents = await client.query("SELECT payload FROM events WHERE job_id = $1 AND type = 'incident.overcharge' ORDER BY seq", [job.id]);
    const last = await client.query("SELECT payload FROM events WHERE job_id = $1 AND type = 'job.resumed' ORDER BY seq DESC LIMIT 1", [job.id]);
    const reviewed = last.rows[0] ? Number(last.rows[0].payload.acknowledgedIncidents) : 0;
    const totals = await balance(client, job);

    if (job.status === 'open') {
      // A job is open after a review only while no later overcharge exists, so the same number means the same review.
      if (reviewed > 0 && reviewed === stated) return { job, applied: false, acknowledgedIncidents: reviewed, balance: totals };
      throw conflict('not_frozen', 'The job is not frozen.');
    }
    if (job.statusReason !== 'overcharge') throw conflict('freeze_not_reviewable', 'This freeze has no review path.');
    if (stated !== incidents.rows.length) {
      throw conflict('incidents_changed', `The job has ${incidents.rows.length} recorded overcharge(s). Read the statement again and send that number.`);
    }

    await client.query("UPDATE jobs SET status = 'open', status_reason = NULL WHERE id = $1", [job.id]);
    const excess = incidents.rows.slice(reviewed).reduce((sum: bigint, row) => sum + BigInt(row.payload.excessMicros), 0n);
    await append(
      client,
      job,
      null,
      'job.resumed',
      actor.actorId,
      {
        reason: 'overcharge_reviewed',
        acknowledgedIncidents: stated,
        acceptedExcessMicros: excess.toString(),
        confirmedMicros: totals.confirmed.toString(),
        heldMicros: totals.held.toString(),
        limitMicros: job.limitMicros.toString(),
        availableMicros: totals.available.toString(),
      },
      now,
    );
    return { job: { ...job, status: 'open', statusReason: null }, applied: true, acknowledgedIncidents: stated, balance: totals };
  });
}

export interface WorkspaceDeletion {
  workspaceId: string;
  deletedAt: Date;
  removed: { jobs: number; operations: number; limitRequests: number; events: number; tokens: number };
}

/**
 * Owner-only and not reversible. Removes the workspace with every job, journal row and token in one transaction,
 * and leaves a record with counts only. Refused while any request still holds money, so no outcome is left open.
 */
export async function deleteWorkspace(db: Db, actor: Actor, input: { confirmWorkspaceId: string }, now = new Date()): Promise<WorkspaceDeletion> {
  return tx(db, async (client) => {
    const role = await roleOf(client, actor);
    if (!role) throw notFound('workspace_not_found');
    if (role !== 'owner') throw forbidden('owner_required');
    if (input.confirmWorkspaceId !== actor.workspaceId) {
      throw invalid('confirmation_mismatch', 'confirmWorkspaceId must be the id of the workspace this token belongs to.');
    }
    const id = actor.workspaceId;
    const held = await client.query("SELECT COUNT(*) AS n FROM operations WHERE workspace_id = $1 AND state IN ('reserved', 'dispatching', 'unknown')", [id]);
    if (held.rows[0].n > 0) {
      throw conflict('holds_open', `${held.rows[0].n} request(s) still hold money. Settle or release each one, then delete the workspace.`);
    }

    return { workspaceId: id, deletedAt: now, removed: await eraseWorkspace(client, id, actor.actorId, now) };
  });
}

/**
 * Removes one workspace with everything under it and leaves the deletion record. The caller decides whether the
 * workspace may go, and runs this inside its own transaction.
 */
export async function eraseWorkspace(client: Queryable, id: string, deletedBy: string, now: Date): Promise<WorkspaceDeletion['removed']> {
  const size = await client.query(
    `SELECT (SELECT COUNT(*) FROM jobs WHERE workspace_id = $1) AS jobs,
            (SELECT COUNT(*) FROM operations WHERE workspace_id = $1) AS operations,
            (SELECT COUNT(*) FROM events WHERE workspace_id = $1) AS events`,
    [id],
  );
  const { jobs, operations, events } = size.rows[0];
  // The record goes in first: the journal's delete rule lets rows go only for a workspace that has one.
  await client.query('INSERT INTO workspace_deletions (workspace_id, deleted_at, deleted_by, jobs, operations, events) VALUES ($1, $2, $3, $4, $5, $6)', [
    id,
    now,
    deletedBy,
    jobs,
    operations,
    events,
  ]);
  await client.query('DELETE FROM events WHERE workspace_id = $1', [id]);
  const limitRequests = await client.query('DELETE FROM amendments WHERE workspace_id = $1', [id]);
  await client.query('DELETE FROM operations WHERE workspace_id = $1', [id]);
  await client.query('DELETE FROM sandbox_runs WHERE workspace_id = $1', [id]);
  await client.query('DELETE FROM jobs WHERE workspace_id = $1', [id]);
  const tokens = await client.query('DELETE FROM api_tokens WHERE workspace_id = $1', [id]);
  await client.query('DELETE FROM wallet_links WHERE workspace_id = $1', [id]);
  await client.query('DELETE FROM members WHERE workspace_id = $1', [id]);
  await client.query('DELETE FROM workspaces WHERE id = $1', [id]);
  return { jobs, operations, limitRequests: limitRequests.rowCount, events, tokens: tokens.rowCount };
}

/** Any member can ask for a new limit. Asking changes nothing about the budget. */
export async function requestAmendment(
  db: Db,
  actor: Actor,
  jobId: string,
  input: { limitMicros: bigint; expiresAt: Date; reusePending?: boolean },
  now = new Date(),
): Promise<Amendment> {
  const limit = assertAmount(input.limitMicros, { allowZero: true });
  date(input.expiresAt, 'expiresAt');
  return tx(db, async (client) => {
    const job = await lockJob(client, actor, jobId);
    if (input.reusePending) {
      // A repeat of the same ask, for the same limit under the same policy version, is the same request.
      const same = await client.query(
        `SELECT * FROM amendments WHERE job_id = $1 AND state = 'pending' AND requested_limit_micros = $2 AND policy_version = $3 AND expires_at > $4
         ORDER BY created_at LIMIT 1`,
        [job.id, limit.toString(), job.policyVersion, now],
      );
      if (same.rows[0]) return toAmendment(same.rows[0]);
    }
    const result = await client.query(
      `INSERT INTO amendments (id, job_id, workspace_id, requested_by, requested_limit_micros, policy_version, expires_at, state, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8) RETURNING *`,
      [randomUUID(), job.id, job.workspaceId, actor.actorId, limit.toString(), job.policyVersion, input.expiresAt, now],
    );
    const amendment = toAmendment(result.rows[0]);
    await append(
      client,
      job,
      null,
      'amendment.requested',
      actor.actorId,
      {
        amendmentId: amendment.id,
        requestedLimitMicros: limit.toString(),
        currentLimitMicros: job.limitMicros.toString(),
        policyVersion: job.policyVersion,
        expiresAt: input.expiresAt.toISOString(),
      },
      now,
    );
    return amendment;
  });
}

export interface AmendmentDecision {
  amendment: Amendment;
  job: Job;
  /** False when the amendment had already been decided or had expired, so this call changed no limit. */
  applied: boolean;
}

/**
 * Owner-only. The approval is bound to the job, the amount, the policy version it was requested under and an expiry,
 * so it cannot be replayed onto a job whose limit has moved since.
 */
export async function decideAmendment(
  db: Db,
  actor: Actor,
  amendmentId: string,
  input: { approve: boolean; expectedPolicyVersion: number; jobId?: string },
  now = new Date(),
): Promise<AmendmentDecision> {
  const lookup = await db.query('SELECT job_id FROM amendments WHERE id = $1 AND workspace_id = $2', [amendmentId, actor.workspaceId]);
  if (!lookup.rows[0] || (input.jobId && lookup.rows[0].job_id !== input.jobId)) throw notFound('amendment_not_found');

  return tx(db, async (client) => {
    const job = await lockJob(client, actor, lookup.rows[0].job_id);
    if ((await roleOf(client, actor)) !== 'owner') throw forbidden('owner_required');
    const row = await client.query('SELECT * FROM amendments WHERE id = $1', [amendmentId]);
    const amendment = toAmendment(row.rows[0]);
    if (amendment.state !== 'pending') return { amendment, job, applied: false };

    const close = async (state: Amendment['state'], type: string, payload: Record<string, unknown>) => {
      const updated = await client.query('UPDATE amendments SET state = $2, decided_by = $3, decided_at = $4 WHERE id = $1 RETURNING *', [
        amendment.id,
        state,
        actor.actorId,
        now,
      ]);
      await append(client, job, null, type, actor.actorId, { amendmentId: amendment.id, ...payload }, now);
      return toAmendment(updated.rows[0]);
    };

    if (now >= amendment.expiresAt) return { amendment: await close('expired', 'amendment.expired', {}), job, applied: false };
    if (!input.approve) return { amendment: await close('rejected', 'amendment.rejected', {}), job, applied: false };
    if (input.expectedPolicyVersion !== job.policyVersion || amendment.policyVersion !== job.policyVersion) {
      throw conflict('policy_version_stale', 'The job limit changed after this amendment was requested.');
    }
    const { confirmed, held } = await balance(client, job);
    if (amendment.requestedLimitMicros < confirmed + held) {
      throw conflict('limit_below_committed', 'The new limit is below the amount already confirmed or held.');
    }

    const newVersion = job.policyVersion + 1;
    await client.query('UPDATE jobs SET limit_micros = $2, policy_version = $3 WHERE id = $1', [job.id, amendment.requestedLimitMicros.toString(), newVersion]);
    const approved = await close('approved', 'amendment.approved', {
      oldLimitMicros: job.limitMicros.toString(),
      newLimitMicros: amendment.requestedLimitMicros.toString(),
      oldPolicyVersion: job.policyVersion,
      newPolicyVersion: newVersion,
    });
    return { amendment: approved, job: { ...job, limitMicros: amendment.requestedLimitMicros, policyVersion: newVersion }, applied: true };
  });
}

export async function listEvents(db: Db, actor: Actor, jobId: string): Promise<LedgerEvent[]> {
  if (!(await roleOf(db, actor))) throw notFound('job_not_found');
  const result = await db.query('SELECT * FROM events WHERE job_id = $1 AND workspace_id = $2 ORDER BY seq', [jobId, actor.workspaceId]);
  if (result.rows.length === 0) throw notFound('job_not_found');
  return result.rows.map((row) => ({
    seq: BigInt(row.seq),
    jobId: row.job_id,
    operationId: row.operation_id,
    type: row.type,
    actorId: row.actor_id,
    payload: row.type === 'job.created' ? { ...row.payload, mode: fromStoredMode(row.payload.mode) } : row.payload,
    createdAt: row.created_at,
  }));
}

export async function getStatement(db: Db, actor: Actor, jobId: string): Promise<Statement> {
  return foldEvents(await listEvents(db, actor, jobId));
}

/** Totals straight from the operation rows. Tests compare this with the journal-derived statement. */
export async function tableBalance(db: Db, actor: Actor, jobId: string): Promise<{ confirmed: bigint; held: bigint; available: bigint }> {
  return tx(db, async (client) => balance(client, await lockJob(client, actor, jobId)));
}

export async function getOperation(db: Db, actor: Actor, jobId: string, operationId: string): Promise<Operation> {
  return tx(db, async (client) => lockOperation(client, await lockJob(client, actor, jobId), operationId));
}

export interface AwaitingOutcome {
  operationId: string;
  jobId: string;
  workspaceId: string;
  provider: string;
  state: 'reserved' | 'dispatching' | 'unknown';
  updatedAt: Date;
}

export interface AwaitingCursor {
  updatedAt: Date;
  operationId: string;
}

/**
 * Operations whose provider outcome is still open: every unknown one, plus dispatches that have been in flight
 * longer than a live request could be, which means the process that started them is gone.
 */
export async function listAwaitingOutcome(
  db: Db,
  staleBefore: Date,
  workspaceId: string | null = null,
  limit = 100,
  after: AwaitingCursor | null = null,
): Promise<AwaitingOutcome[]> {
  const result = await db.query(
    `SELECT id, job_id, workspace_id, provider, state, updated_at FROM operations
      WHERE (state = 'unknown' OR (state IN ('dispatching', 'reserved') AND updated_at < $1)) AND ($3 IS NULL OR workspace_id = $3)
        AND ($4 IS NULL OR (updated_at, id) > ($4, $5))
      ORDER BY updated_at, id LIMIT $2`,
    [staleBefore, limit, workspaceId, after?.updatedAt ?? null, after?.operationId ?? null],
  );
  return result.rows.map((row) => ({
    operationId: row.id,
    jobId: row.job_id,
    workspaceId: row.workspace_id,
    provider: row.provider,
    state: row.state,
    updatedAt: row.updated_at,
  }));
}
