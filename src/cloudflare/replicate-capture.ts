import { estimateNano, type ModelStore, rateKey, tiers, type Usage, usage } from '../model-usage.ts';

interface Env {
  VESUNA_MODEL_USAGE: ModelStore;
  REPLICATE_SIGNING_KEY: string;
}
const encoder = new TextEncoder();
const limit = 8 * 1024 * 1024;
const reply = (status: number) => new Response(null, { status, headers: { 'cache-control': 'no-store' } });
function decode(s: string) {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
async function verify(secret: string, header: string, id: string, time: string, body: Uint8Array) {
  const key = await crypto.subtle.importKey('raw', decode(secret.slice(6)), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const prefix = encoder.encode(id + '.' + time + '.');
  const signed = new Uint8Array(prefix.length + body.length);
  signed.set(prefix);
  signed.set(body, prefix.length);
  for (const item of header.split(' ').slice(0, 8)) {
    if (!/^v1,[A-Za-z0-9+/]{43}=$/.test(item)) continue;
    if (await crypto.subtle.verify('HMAC', key, decode(item.slice(3)), signed)) return true;
  }
  return false;
}
async function price(store: ModelStore, facts: Usage) {
  try {
    const cached = await store.get(rateKey(facts.model));
    if (cached) return estimateNano(facts, JSON.parse(cached));
    const response = await fetch('https://replicate.com/' + facts.model, { redirect: 'manual', signal: AbortSignal.timeout(1200) });
    if (response.ok) return estimateNano(facts, tiers(await response.text(), facts.model));
  } catch {
    return null;
  }
  return null;
}
async function receive(req: Request, env: Env) {
  if (new URL(req.url).pathname !== '/replicate') return reply(404);
  if (req.method !== 'POST') return reply(405);
  const id = req.headers.get('webhook-id') ?? '';
  const time = req.headers.get('webhook-timestamp') ?? '';
  const sig = req.headers.get('webhook-signature') ?? '';
  const now = Date.now();
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(id) || !/^\d{10}$/.test(time) || Math.abs(now - Number(time) * 1000) > 300000 || !sig || sig.length > 1024)
    return reply(401);
  if (!env.REPLICATE_SIGNING_KEY?.startsWith('whsec_')) return reply(503);
  if (Number(req.headers.get('content-length')) > limit) return reply(413);
  if (!req.body) return reply(400);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return reply(413);
    }
    chunks.push(part.value);
  }
  const raw = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    raw.set(chunk, offset);
    offset += chunk.length;
  }
  if (!(await verify(env.REPLICATE_SIGNING_KEY, sig, id, time, raw))) return reply(401);
  let row: Record<string, unknown>;
  try {
    row = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch {
    return reply(400);
  }
  if (typeof row?.id !== 'string' || !/^[a-z0-9_-]{6,100}$/i.test(row.id)) return reply(400);
  if (row.status !== 'succeeded') return reply(204);
  const at = typeof row.created_at === 'string' ? Date.parse(row.created_at) : NaN;
  const facts = usage(row);
  if (!Number.isFinite(at) || at > now + 300000 || !facts || facts.model.length > 200) return reply(400);
  const period = new Date(at).toISOString().slice(0, 7);
  const key = 'capture:' + period + ':' + row.id;
  const store = env.VESUNA_MODEL_USAGE;
  if (await store.get(key)) return reply(204);
  const estimatedNanoUSD = await price(store, facts);
  const record = { facts, createdAt: at, receivedAt: now, estimatedNanoUSD };
  await store.put(key, JSON.stringify(record), { metadata: { facts, createdAt: at }, expirationTtl: 45 * 86400 });
  console.log(JSON.stringify({ event: 'replicate-captured', priced: estimatedNanoUSD !== null }));
  return reply(204);
}
export default {
  async fetch(request: Request, env: Env) {
    try {
      return await receive(request, env);
    } catch {
      console.error('Replicate capture failed');
      return reply(503);
    }
  },
};
