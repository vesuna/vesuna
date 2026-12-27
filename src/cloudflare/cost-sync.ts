import { type Access, interval, refresh, type Snapshot } from '../provider-costs.ts';

interface Collector extends Access {
  VESUNA_COSTS: { get(key: string, type: 'json'): Promise<Snapshot | null>; put(key: string, value: string): Promise<void> };
}

export default {
  async scheduled(event: { scheduledTime: number }, env: Collector) {
    if (!env.DG_USAGE || !env.DG_PROJECT || !env.REPLICATE_READ) throw new Error('Missing cost collector configuration');
    const previous = await env.VESUNA_COSTS.get('cloud-v1', 'json');
    if (
      previous?.scheduledAt &&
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
    const missing = Object.values(current.records).filter((row) => row.cost === null).length;
    console.log(JSON.stringify({ checkedAt: current.checkedAt, missing, voiceRate: current.voiceRate, unitMicros: current.unitMicros }));
  },
};
