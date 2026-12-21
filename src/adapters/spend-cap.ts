import type { Db } from '../ledger/db.ts';
import type { DispatchRequest, ProviderAdapter, ProviderOutcome, Quote } from './provider.ts';

/** Confirmed charges plus open holds for one provider, across every job on this database. */
export async function providerExposureMicros(db: Db, provider: string): Promise<bigint> {
  const result = await db.query(
    `SELECT COALESCE(SUM(CASE WHEN state = 'settled' THEN confirmed_micros
                               WHEN state IN ('reserved', 'dispatching', 'unknown') THEN reserved_micros
                               ELSE 0 END), 0) AS total
       FROM operations WHERE provider = $1`,
    [provider],
  );
  return BigInt(result.rows[0].total);
}

/**
 * A second limit above every job limit: the most this server may ever spend with one provider.
 * The check runs after the operation's own hold is written, so concurrent requests each see the other's hold
 * and the total can stop early but never go over.
 */
export function withSpendCap(adapter: ProviderAdapter, db: Db, capMicros: bigint): ProviderAdapter {
  return {
    name: adapter.name,
    quote: (tool: string, now: Date): Promise<Quote | null> => adapter.quote(tool, now),
    lookup: (key: string): Promise<ProviderOutcome | null> => adapter.lookup(key),
    async dispatch(request: DispatchRequest): Promise<ProviderOutcome> {
      if ((await providerExposureMicros(db, adapter.name)) > capMicros) {
        return { kind: 'no_charge', providerRequestId: 'not-sent', reason: 'provider_spend_cap_reached' };
      }
      return adapter.dispatch(request);
    },
  };
}
