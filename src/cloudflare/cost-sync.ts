import { reconcileCaptures } from '../meter-reconciliation.ts';
import { type ModelStore, syncModels } from '../model-usage.ts';
import { type Access, interval, refresh, type Snapshot } from '../provider-costs.ts';

interface Collector extends Access {
  VESUNA_MODEL_USAGE?: ModelStore;
  VESUNA_COSTS: { get(key: string, type: 'json'): Promise<Snapshot | null>; put(key: string, value: string): Promise<void> };
}

export default {
  async scheduled(event: { scheduledTime: number }, env: Collector) {
    if (!env.DG_USAGE || !env.DG_PROJECT || !env.REPLICATE_READ) throw new Error('Missing cost collector configuration');
    const previous = await env.VESUNA_COSTS.get('cloud-v1', 'json');
    if (
      previous?.scheduledAt &&
      (!env.VESUNA_MODEL_USAGE || (await env.VESUNA_MODEL_USAGE.get('attempt'))) &&
      event.scheduledTime - previous.scheduledAt < interval &&
      Object.values(previous.records).every((row) => row.cost !== null && (!row.images || row.createdAt))
    )
      return;
    const current = await refresh(env, previous ?? undefined, async (input, init) => {
      const host = new URL(String(input)).hostname;
      try {
        const result = await fetch(input, init);
        console.log(JSON.stringify({ host, status: result.status }));
        return result;
      } catch (error) {
        console.log(JSON.stringify({ host, error: error instanceof Error ? error.name : 'unknown' }));
        throw error;
      }
    });
    current.scheduledAt = event.scheduledTime;
    await env.VESUNA_COSTS.put('cloud-v1', JSON.stringify(current));
    if (env.VESUNA_MODEL_USAGE) {
      const kv = env.VESUNA_MODEL_USAGE;
      await kv.put('attempt', String(current.checkedAt), { expirationTtl: 3600 });
      try {
        const stats = await syncModels(kv, env.REPLICATE_READ, current);
        await reconcileCaptures(kv, env.REPLICATE_READ, current.checkedAt);
        await kv.put('last', JSON.stringify(stats), { expirationTtl: 86400 });
        await env.VESUNA_COSTS.put('model-health', JSON.stringify({ checkedAt: stats.checkedAt, ok: !stats.truncated && !stats.failures }));
      } catch (err) {
        const failure =
          err instanceof Error && /^(Prediction list unavailable [0-9]{3}|Unexpected pagination|Missing prediction list)$/.test(err.message)
            ? err.message
            : err instanceof Error
              ? err.name
              : 'Unknown';
        await kv.put('failure', JSON.stringify({ failure, checkedAt: current.checkedAt }), { expirationTtl: 3600 });
        await env.VESUNA_COSTS.put('model-health', JSON.stringify({ checkedAt: current.checkedAt, ok: false }));
        console.log('Model usage sync failed', failure);
      }
    }
    const missing = Object.values(current.records).filter((row) => row.cost === null).length;
    console.log(JSON.stringify({ checkedAt: current.checkedAt, missing, voiceRate: current.voiceRate, unitMicros: current.unitMicros }));
  },
};
