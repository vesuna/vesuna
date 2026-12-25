import type { Db, Queryable } from './db.ts';
import { eraseWorkspace } from './ledger.ts';

/** Days an example run, or a workspace that never got a job, is kept. */
export const RETENTION_DAYS = 30;
/** Written to the deletion record, so a scheduled removal can be told from an owner's. */
export const RETENTION_ACTOR = 'system:retention';
const DAY_MS = 24 * 60 * 60_000;

// An example run lives in a workspace of its own that the example pages create. Former builds named them sandbox-.
// The two extra conditions keep a workspace an operator happened to name that way: one with a token, or a live job.
const EXAMPLE_RUN = `(w.id LIKE 'example-%' OR w.id LIKE 'sandbox-%')
  AND NOT EXISTS (SELECT 1 FROM api_tokens t WHERE t.workspace_id = w.id)
  AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.workspace_id = w.id AND j.mode <> 'sandbox')`;
// Only workspaces opened through sign-up. One created with the admin command is the operator's to remove.
const UNUSED_WORKSPACE = `w.id LIKE 'ws-%' AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.workspace_id = w.id)`;

export interface RetentionCounts {
  exampleRuns: number;
  unusedWorkspaces: number;
}

const cutoff = (now: Date) => new Date(now.getTime() - RETENTION_DAYS * DAY_MS);

/** What the next pass would remove. It changes nothing. */
export async function retentionDue(db: Queryable, now = new Date()): Promise<RetentionCounts> {
  const row = (
    await db.query(
      `SELECT (SELECT COUNT(*) FROM workspaces w WHERE w.created_at < $1 AND ${EXAMPLE_RUN}) AS examples,
              (SELECT COUNT(*) FROM workspaces w WHERE w.created_at < $1 AND ${UNUSED_WORKSPACE}) AS unused`,
      [cutoff(now)],
    )
  ).rows[0];
  return { exampleRuns: Number(row.examples), unusedWorkspaces: Number(row.unused) };
}

/**
 * Removes example runs, and signed-up workspaces that never got a job, once they are older than the retention time.
 * Each goes whole, in its own transaction, and leaves a deletion record with counts. A workspace with any job is
 * never touched here: only its owner can delete it. `more` says the pass stopped at its size limit.
 */
export async function purgeRetained(db: Db, now = new Date(), limit = 50): Promise<RetentionCounts & { more: boolean }> {
  const before = cutoff(now);
  const removed = { exampleRuns: 0, unusedWorkspaces: 0 };
  const pass = async (condition: string, kind: keyof RetentionCounts, room: number): Promise<number> => {
    const found = await db.query(`SELECT w.id FROM workspaces w WHERE w.created_at < $1 AND ${condition} ORDER BY w.created_at, w.id LIMIT $2`, [before, room]);
    for (const row of found.rows) {
      await db.tx(async (client) => {
        // Checked again inside the transaction: a job may have arrived since the list was read.
        const still = await client.query(`SELECT 1 FROM workspaces w WHERE w.id = $1 AND w.created_at < $2 AND ${condition}`, [row.id, before]);
        if (!still.rowCount) return;
        await eraseWorkspace(client, row.id, RETENTION_ACTOR, now);
        removed[kind] += 1;
      });
    }
    return found.rows.length;
  };
  const examples = await pass(EXAMPLE_RUN, 'exampleRuns', limit);
  const unused = examples < limit ? await pass(UNUSED_WORKSPACE, 'unusedWorkspaces', limit - examples) : 0;
  return { ...removed, more: examples + unused >= limit };
}

const HOUR_MS = 60 * 60_000;

/**
 * The scheduled form, called from housekeeping. It runs at most once an hour, and again on the next call while a
 * pass keeps stopping at its size limit. The time of the last pass is in memory, so a restart runs one early.
 */
export function retentionSchedule(db: Db, log: (entry: Record<string, unknown>) => void): (now?: Date) => Promise<void> {
  let next = 0;
  return async (now = new Date()) => {
    if (now.getTime() < next) return;
    next = now.getTime() + HOUR_MS;
    const result = await purgeRetained(db, now);
    if (result.more) next = 0;
    if (result.exampleRuns || result.unusedWorkspaces)
      log({ retention: 'removed', exampleRuns: result.exampleRuns, unusedWorkspaces: result.unusedWorkspaces });
  };
}
