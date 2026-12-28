import type { Snapshot } from './provider-costs.ts';
export type ModelStore = {
  list?(options: {
    prefix: string;
    cursor?: string;
  }): Promise<{ keys: { name: string; metadata?: { facts: Usage; createdAt: number } }[]; list_complete: boolean; cursor?: string }>;
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options: { expirationTtl: number; metadata?: { facts: Usage; createdAt: number } }): Promise<void>;
};
export interface Usage {
  model: string;
  images?: number;
  files?: number;
  audio?: number;
  input?: number;
  output?: number;
  resolution?: string;
  measures?: Record<string, number>;
  variant?: string;
}
type Price = { metric: string; title: string; price: string; type: string };
type Tier = { criteria: { title: string; type: string; value: string | null; subtype?: string }[]; prices: Price[] };
const endpoint = 'https://api.replicate.com/v1/predictions';
const slug = /^[a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_.-]*$/i;
const count = (value: unknown) => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined);
export function usage(row: Record<string, unknown>, saved?: Usage, proof?: Snapshot['records'][string]): Usage | undefined {
  if (row.status !== 'succeeded' || typeof row.model !== 'string' || !slug.test(row.model)) return;
  const metrics = (row.metrics ?? {}) as Record<string, unknown>;
  const input = (row.input ?? {}) as Record<string, unknown>;
  const files = typeof row.output === 'string' ? [row.output] : row.output;
  const n = Array.isArray(files) && files.length && files.every((f) => typeof f === 'string' && f.startsWith('https://')) ? files.length : undefined;
  const tokenUsage = (metrics.usage ?? {}) as Record<string, unknown>;
  const flux = row.model === 'black-forest-labs/flux-schnell';
  const old = saved?.model === row.model ? saved : undefined;
  const measures: Record<string, number> = {};
  const billing = (metrics.billing ?? {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries({ ...old?.measures, ...metrics })) {
    if (
      /^(?:character_input_count|image_(?:input|output)_megapixel_count|(?:audio|video)_output_duration_seconds|predict_time)$/.test(key) &&
      typeof value === 'number' &&
      Number.isFinite(value) &&
      value >= 0
    )
      measures[key] = value;
  }
  const text = input.prompt ?? input.text;
  if (row.model === 'elevenlabs/v3' && typeof text === 'string' && text.length && measures.character_input_count === undefined)
    measures.character_input_count = Array.from(text).length;
  const resolution = metrics.resolution_target ?? billing.resolution_target ?? metrics.target_resolution ?? metrics.resolution ?? input.resolution;
  const variant = metrics.model_variant ?? billing.model_variant ?? (row.model === 'openai/gpt-image-2' ? input.quality : undefined);
  return {
    model: row.model,
    measures,
    variant: typeof variant === 'string' && /^[a-z0-9_-]{1,32}$/i.test(variant) ? variant : old?.variant,
    files: flux ? undefined : (n ?? old?.files),
    images: count(metrics.image_output_count) ?? (flux ? n : undefined) ?? old?.images ?? (flux ? (proof?.images ?? undefined) : undefined),
    audio: flux ? undefined : (count(metrics.audio_output_count) ?? old?.audio),
    input:
      count(metrics.input_token_count ?? metrics.token_input_count ?? metrics.input_tokens ?? tokenUsage.input_tokens ?? tokenUsage.prompt_tokens) ??
      old?.input,
    output:
      count(metrics.output_token_count ?? metrics.token_output_count ?? metrics.output_tokens ?? tokenUsage.output_tokens ?? tokenUsage.completion_tokens) ??
      old?.output,
    resolution: typeof resolution === 'string' && /^\d+(?:\.\d+)?(?:K|p|sq)?$/i.test(resolution) ? resolution : old?.resolution,
  };
}
export function tiers(html: string, model: string): Tier[] {
  for (const [, text] of html.matchAll(/<script[^>]+type="application\/json"[^>]*>([^<]+)<\/script>/g)) {
    if (!text?.includes(model)) continue;
    const data = JSON.parse(text);
    if (
      data.model?.visibility === 'public' &&
      data.model.owner + '/' + data.model.name === model &&
      data.billingConfig === null &&
      data.hardware &&
      typeof data.price === 'string'
    ) {
      const rate = /^(\$\d+(?:\.\d{1,9})?) per second$/.exec(data.price)?.[1];
      if (rate) return [{ criteria: [], prices: [{ metric: 'runtime_seconds', type: 'per-unit', title: 'per second', price: rate }] }];
    }
    if (data.modelName === model && Array.isArray(data.billingConfig?.current_tiers)) return data.billingConfig.current_tiers;
  }
  return [];
}
export function estimateNano(u: Usage, prices: Tier[]) {
  const hits = prices.filter((t) =>
    t.criteria?.length === 0
      ? prices.length === 1
      : t.criteria?.every((c) => {
          if (
            c.type === 'equals' &&
            c.subtype === 'null' &&
            c.value === null &&
            c.title === 'model variant' &&
            u.variant === undefined &&
            u.model === 'bytedance/seedream-5-pro'
          )
            return true;
          if (c.type !== 'equals' || typeof c.value !== 'string' || !c.value) return false;
          const actual = c.title === 'target resolution' ? u.resolution : c.title === 'model variant' ? u.variant : undefined;
          return actual !== undefined && actual.toLowerCase() === c.value.toLowerCase();
        }),
  );
  const [tier] = hits;
  if (hits.length !== 1 || !tier?.prices?.length) return null;
  let total = 0;
  const seen = new Set<string>();
  for (const p of tier.prices) {
    if ((p.type !== 'per-unit' && !(p.type === 'fixed' && p.metric === 'run_count')) || !/^\$\d+(?:\.\d{1,9})?$/.test(p.price) || seen.has(p.metric))
      return null;
    seen.add(p.metric);
    const pair = (
      {
        image_output_count: [u.images ?? u.files, 'output image'],
        audio_output_count: [u.audio ?? u.files, 'output audio file'],
        token_input_count: [u.input, 'input token'],
        token_output_count: [u.output, 'output token'],
        character_input_count: [u.measures?.character_input_count, 'input character'],
        image_input_megapixel_count: [u.measures?.image_input_megapixel_count, 'input image megapixel'],
        image_output_megapixel_count: [u.measures?.image_output_megapixel_count, 'output image megapixel'],
        audio_output_duration_seconds: [u.measures?.audio_output_duration_seconds, 'second of output audio'],
        video_output_duration_seconds: [u.measures?.video_output_duration_seconds, 'second of output video'],
        runtime_seconds: [u.measures?.predict_time === undefined ? undefined : Math.ceil(u.measures.predict_time), 'second'],
        run_count: [1, 'run'],
      } as Record<string, [number | undefined, string]>
    )[p.metric];
    if (!pair || pair[0] === undefined) return null;
    const [n, label] = pair;
    if (!Number.isFinite(n) || n < 0) return null;
    const plural = label.startsWith('second of') ? label.replace('second of', 'seconds of') : label + 's';
    const divisor = p.title === `per ${label}` ? 1 : p.title === `per thousand ${plural}` ? 1000 : p.title === `per million ${plural}` ? 1000000 : 0;
    const nano = Math.round(Number(p.price.slice(1)) * 1e9);
    if (!divisor || nano <= 0 || nano % divisor !== 0) return null;
    total += Math.round(n * (nano / divisor));
    if (!Number.isSafeInteger(total)) return null;
  }
  return total > 0 ? total : null;
}
export function tierRange(u: Usage, prices: Tier[]) {
  if (prices.length < 2) return null;
  const amounts: number[] = [];
  for (const tier of prices) {
    if (!tier.criteria?.length || tier.criteria.some((c) => c.type !== 'equals' || !['target resolution', 'model variant'].includes(c.title))) return null;
    const value = estimateNano(u, [{ ...tier, criteria: [] }]);
    if (value === null) return null;
    amounts.push(value);
  }
  return { low: Math.min(...amounts), high: Math.max(...amounts) };
}
export function rateKey(model: string) {
  return (model === 'firtoz/trellis' || model === 'chenxwh/depth-anything-v2' ? 'runtime:' : 'rates:') + model;
}
export async function syncModels(kv: ModelStore, token: string, proof: Snapshot, get: typeof fetch = fetch) {
  const now = proof.checkedAt;
  const period = new Date(now).toISOString().slice(0, 7);
  const key = `predictions:${period}`;
  const prev: { schema?: number; until?: number; resume?: string; started?: number; records: Record<string, Usage> } = JSON.parse(
    (await kv.get(key)) ?? '{"records":{}}',
  );
  if (prev.schema !== 3) {
    delete prev.until;
    delete prev.resume;
    delete prev.started;
  }
  const since = Math.max(Date.parse(`${period}-01T00:00:00Z`), (prev.until ?? 0) - 21600000);
  let next: string | null =
    `${endpoint}?${new URLSearchParams({ created_after: new Date(since).toISOString().split('.')[0] + 'Z', created_before: new Date(now).toISOString().split('.')[0] + 'Z' })}`;
  const started = prev.resume && prev.started ? prev.started : now;
  if (prev.resume) next = prev.resume;
  const records = new Map(Object.entries(prev.records));
  const capturedIds = new Set<string>();
  if (kv.list) {
    const prefix = 'capture:' + period + ':';
    let cursor: string | undefined;
    do {
      const batch = await kv.list({ prefix, cursor });
      for (const { name, metadata } of batch.keys) {
        if (!metadata || metadata.createdAt >= now || metadata.createdAt < Date.parse(period + '-01T00:00:00Z')) continue;
        const id = name.slice(prefix.length);
        if (!/^[a-z0-9_-]{6,100}$/i.test(id)) continue;
        const old = records.get(id);
        const facts = metadata.facts;
        if (!facts || !slug.test(facts.model) || (old && old.model !== facts.model)) continue;
        records.set(id, { ...old, ...facts, measures: { ...old?.measures, ...facts.measures } });
        capturedIds.add(id);
      }
      if (batch.list_complete) break;
      if (!batch.cursor || batch.cursor === cursor) throw Error('Unexpected pagination');
      cursor = batch.cursor;
    } while (cursor);
  }
  const archived: Record<string, number> = JSON.parse((await kv.get('archived-flux:' + period)) ?? '{}');
  for (let page = 0; next && page < 12; page++) {
    const url: URL = new URL(next, endpoint);
    if (url.pathname === '/v1/predictions/') url.pathname = '/v1/predictions';
    if (url.origin + url.pathname !== endpoint || url.username || url.password) throw Error('Unexpected pagination');
    const list = (url: string) => get(url, { redirect: 'manual', signal: AbortSignal.timeout(10000), headers: { authorization: `Bearer ${token}` } });
    let res: Response = await list(url.href);
    if (page === 0 && [400, 422].includes(res.status)) res = await list(endpoint);
    if (!res.ok) throw Error('Prediction list unavailable ' + res.status);
    const data = await res.json();
    if (!Array.isArray(data.results)) throw Error('Missing prediction list');
    for (const row of data.results) {
      const at = Date.parse(row.created_at);
      if (!Number.isFinite(at) || at < since || at >= now || typeof row.id !== 'string' || !/^[a-z0-9_-]{6,100}$/i.test(row.id)) continue;
      const value = usage(row, records.get(row.id), proof.records[row.id]);
      if (value?.model === 'black-forest-labs/flux-schnell' && value.images === undefined && Object.hasOwn(archived, row.id) && count(archived[row.id]))
        value.images = archived[row.id];
      if (value) records.set(row.id, value);
    }
    next = data.results.length && data.results.every((row: { created_at: string }) => Date.parse(row.created_at) < since) ? null : (data.next ?? null);
  }
  if (next) {
    const cursor = new URL(next, endpoint);
    if (cursor.origin + cursor.pathname.replace(/\/$/, '') !== endpoint || cursor.username || cursor.password) throw Error('Unexpected pagination');
    for (const k of cursor.searchParams.keys())
      if (!['created_after', 'created_before', 'cursor', 'page', 'limit', 'offset'].includes(k)) throw Error('Unexpected pagination');
    next = cursor.href;
  }
  const webhookRows = new Set<Usage>();
  const groups = new Map<string, Usage[]>();
  for (const [id, row] of records) {
    if (capturedIds.has(id)) webhookRows.add(row);
    if (!groups.has(row.model)) groups.set(row.model, []);
    groups.get(row.model)?.push(row);
  }
  const ttl = { expirationTtl: 45 * 86400 };
  await kv.put(
    key,
    JSON.stringify({
      schema: 3,
      records: Object.fromEntries(records),
      until: next ? prev.until : started,
      resume: next || undefined,
      started: next ? started : undefined,
    }),
    ttl,
  );
  const results = [];
  let failures = 0,
    requests = 0;
  for (const [model, rows] of groups) {
    let prices: Tier[] = [];
    const cache = rateKey(model);
    try {
      const cached = await kv.get(cache);
      if (cached) prices = JSON.parse(cached);
      else if (requests < 32) {
        requests++;
        const resp = await get(`https://replicate.com/${model}`, { redirect: 'manual', signal: AbortSignal.timeout(6500) });
        if (!resp.ok && resp.status !== 404) throw Error();
        prices = resp.ok ? tiers(await resp.text(), model) : [];
        await kv.put(cache, JSON.stringify(prices), { expirationTtl: 21600 });
      }
    } catch {
      failures++;
    }
    let ranged = 0,
      lowNanoUSD = 0,
      highNanoUSD = 0;
    let webhookPriced = 0,
      webhookRuns = 0;
    let priced = 0,
      estimatedNanoUSD = 0;
    for (const row of rows) {
      if (webhookRows.has(row)) webhookRuns++;
      const amount = estimateNano(row, prices);
      if (amount === null) {
        const range = tierRange(row, prices);
        if (range && Number.isSafeInteger(highNanoUSD + range.high)) {
          lowNanoUSD += range.low;
          highNanoUSD += range.high;
          ranged++;
        }
        continue;
      }
      if (!Number.isSafeInteger(amount + estimatedNanoUSD)) continue;
      if (webhookRows.has(row)) webhookPriced++;
      estimatedNanoUSD += amount;
      priced++;
    }
    results.push({
      model,
      runs: rows.length,
      webhookPriced,
      webhookRuns,
      priced,
      ranged,
      lowNanoUSD,
      highNanoUSD,
      estimatedNanoUSD: priced ? estimatedNanoUSD : null,
    });
  }
  const stats = {
    checkedAt: now,
    models: results.length,
    predictions: records.size,
    captured: capturedIds.size,
    capturedPriced: results.reduce((s, r) => s + r.webhookPriced, 0),
    priced: results.reduce((s, r) => s + r.priced, 0),
    ranged: results.reduce((s, r) => s + r.ranged, 0),
    truncated: Boolean(next),
    failures,
  };
  await kv.put(`estimates:${period}`, JSON.stringify({ ...stats, results }), { expirationTtl: 365 * 86400 });
  return stats;
}
