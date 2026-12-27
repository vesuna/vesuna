import { type ModelStore, type Usage, usage } from './model-usage.ts';
import { grok, luna, type meters } from './monthly-invoices.ts';

type Snapshot = ReturnType<typeof meters> & { source?: 'billing-export' | 'invoice-mail' };
export type Capture = { facts: Usage; createdAt: number; receivedAt: number; estimatedNanoUSD: number | null };
type Prediction = { model: string; id: string; status: string; created_at: string; completed_at: string; facts?: Usage };

function totals(s: Snapshot, model: string) {
  const result = new Map<string, { quantity: number; unit: bigint }>();
  for (const line of s.lines) {
    if (line.model !== model) continue;
    const unit = BigInt(line.unitNano);
    const previous = result.get(line.metric);
    if (
      !Number.isSafeInteger(line.quantity) ||
      line.quantity < 0 ||
      unit <= 0n ||
      unit * BigInt(line.quantity) !== BigInt(line.costNano) ||
      (previous && previous.unit !== unit)
    )
      return;
    const quantity = (previous?.quantity ?? 0) + line.quantity;
    if (!Number.isSafeInteger(quantity)) return;
    result.set(line.metric, { quantity, unit });
  }
  return result;
}

export function reconcileMeters(a: Snapshot, b: Snapshot, id: string, c: Capture, rows: Prediction[]) {
  const model = c.facts.model;
  if (
    (model !== grok && model !== luna) ||
    a.final ||
    a.invoiceId !== b.invoiceId ||
    a.start !== b.start ||
    a.unsupported.includes(model) ||
    b.unsupported.includes(model)
  )
    return;
  if (!(a.checkedAt < c.createdAt && c.createdAt <= c.receivedAt && c.receivedAt <= b.checkedAt)) return;
  const matches = rows.filter((r) => r.model === model);
  const [p] = matches;
  if (
    matches.length !== 1 ||
    !p ||
    p.id !== id ||
    p.status !== 'succeeded' ||
    Date.parse(p.created_at) !== c.createdAt ||
    !(Date.parse(p.completed_at) >= c.createdAt && Date.parse(p.completed_at) <= b.checkedAt)
  )
    return;
  const live = p.facts;
  if (live && live.model !== model) return;
  const duration = live?.measures?.video_output_duration_seconds;
  if (
    model === grok &&
    ((duration !== undefined && duration !== c.facts.measures?.video_output_duration_seconds) ||
      (live?.resolution !== undefined && live.resolution !== c.facts.resolution))
  )
    return;
  const before = totals(a, model),
    after = totals(b, model);
  if (!before || !after) return;
  const items = [];
  let cost = 0n;
  for (const [metric, value] of after) {
    const prev = before.get(metric);
    if (prev && prev.unit !== value.unit) return;
    before.delete(metric);
    const quantity = value.quantity - (prev?.quantity ?? 0);
    if (quantity < 0) return;
    if (quantity === 0) continue;
    if (model === grok) {
      const seconds = c.facts.measures?.video_output_duration_seconds;
      if (metric !== c.facts.resolution || !seconds || quantity !== Math.ceil(seconds)) return;
    } else {
      if (!['token_input_count', 'token_output_count'].includes(metric)) return;
      const observed = metric === 'token_input_count' ? c.facts.input : c.facts.output;
      const apiCount = metric === 'token_input_count' ? live?.input : live?.output;
      if ((observed !== undefined && observed !== quantity) || (apiCount !== undefined && apiCount !== quantity)) return;
    }
    const subtotal = BigInt(quantity) * value.unit;
    items.push({ metric, quantity, unitNano: String(value.unit), costNano: String(subtotal) });
    cost += subtotal;
  }
  if (before.size || cost <= 0n || items.length !== (model === luna ? 2 : 1)) return;
  return {
    model,
    start: a.start,
    from: a.checkedAt,
    to: b.checkedAt,
    final: b.final,
    items,
    costNano: String(cost),
    estimatedNano: c.estimatedNanoUSD,
    source: 'isolated-model-delta',
    apiMeasuresMatched: model === grok ? duration !== undefined && live?.resolution !== undefined : live?.input !== undefined && live.output !== undefined,
  };
}

type Result = NonNullable<ReturnType<typeof reconcileMeters>>;
export type Match = {
  id: string;
  invoiceAt?: number;
  repeatedAt?: number;
  apiAt?: number;
  source?: 'billing-export' | 'invoice-mail';
  evidence?: Result;
  status: 'awaiting-invoice' | 'review' | 'draft' | 'final';
  reason?: string;
};
const endpoint = 'https://api.replicate.com/v1/predictions';

async function predictions(token: string, from: number, to: number, get: typeof fetch) {
  const params = new URLSearchParams({
    created_after: new Date(from - 3600000).toISOString().slice(0, 19) + 'Z',
    created_before: new Date(to + 1000).toISOString().slice(0, 19) + 'Z',
  });
  let next: string | null = endpoint + '?' + params;
  const rows: Prediction[] = [];
  for (let page = 0; next && page < 8; page++) {
    const url: URL = new URL(next, endpoint);
    if (url.origin + url.pathname !== endpoint || url.username || url.password) throw Error('Unexpected pagination');
    const response: Response = await get(url.href, { redirect: 'manual', headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw Error('Cannot verify usage interval');
    const data = await response.json();
    if (!Array.isArray(data.results)) throw Error('Missing prediction list');
    for (const row of data.results) {
      if (row.model !== grok && row.model !== luna) continue;
      const created = Date.parse(row.created_at);
      if (!Number.isFinite(created)) throw Error('Invalid timestamp');
      if (created > to || Date.parse(row.completed_at) <= from - 60000) continue;
      const { id, model, status, created_at, completed_at } = row;
      const facts = usage({ model, status, metrics: row.metrics });
      rows.push({ id, model, status, created_at, completed_at, facts });
    }
    next = data.next ?? null;
  }
  if (next) throw Error('Incomplete interval');
  return rows;
}
async function keys(kv: ModelStore, prefix: string) {
  const out = [];
  let cursor: string | undefined;
  if (!kv.list) return [];
  do {
    const page = await kv.list({ prefix, cursor });
    out.push(...page.keys);
    if (page.list_complete) break;
    if (!page.cursor || cursor === page.cursor) throw Error('Unexpected pagination');
    cursor = page.cursor;
  } while (cursor);
  return out;
}
function sameTotals(a: Snapshot, b: Snapshot, evidence: Result) {
  const { model, items } = evidence;
  if (b.unsupported.includes(model) || a.invoiceId !== b.invoiceId || a.start !== b.start) return false;
  const l = totals(a, model),
    r = totals(b, model);
  if (!l || !r || (model !== grok && l.size !== r.size)) return false;
  for (const [metric, x] of l) {
    const y = r.get(metric);
    if (!y || x.unit !== y.unit || y.quantity < x.quantity) return false;
    if (x.quantity !== y.quantity && (model !== grok || items.some((item) => item.metric === metric))) return false;
  }
  return true;
}

export async function reconcileCaptures(kv: ModelStore, token: string, now: number, get: typeof fetch = fetch) {
  if (!kv.list) return;
  const captures = (await keys(kv, 'capture:')).filter((k) => k.metadata?.facts?.model === grok || k.metadata?.facts?.model === luna);

  const indexes = (await keys(kv, 'meters:'))
    .map(({ name }) => ({ name, time: Number(name.split(':')[2]) }))
    .filter((x) => Number.isSafeInteger(x.time) && x.time <= now)
    .sort((a, b) => a.time - b.time);
  const cache = new Map<string, Snapshot>();
  const read = async (index: (typeof indexes)[number]) => {
    const previous = cache.get(index.name);
    if (previous) return previous;
    const raw = await kv.get(index.name);
    if (!raw) throw Error('Invoice snapshot unavailable');
    const parsed = JSON.parse(raw) as Snapshot;
    if (parsed.checkedAt !== index.time || index.name !== 'meters:' + parsed.start + ':' + parsed.checkedAt) throw Error('Wrong snapshot');
    cache.set(index.name, parsed);
    return parsed;
  };
  const intervals = new Map<string, { rows: Prediction[]; at: number }>();
  const results: Match[] = [];
  for (const key of captures) {
    const id = key.name.split(':')[2];
    if (!id || !/^[a-z0-9_-]{6,100}$/i.test(id) || !key.metadata) continue;
    const at = key.metadata.createdAt;
    const prev = indexes.findLast((i) => i.time < at && Date.parse(i.name.split(':')[1]!) <= at);
    const after = prev ? indexes.find((i) => i.time >= at && i.name.split(':')[1] === prev.name.split(':')[1]) : undefined;
    if (!prev || !after) {
      results.push({ id, status: 'awaiting-invoice' });
      continue;
    }
    const a = await read(prev),
      b = await read(after);
    if (a.final || b.checkedAt - a.checkedAt > 6 * 3600000 || a.start !== b.start) {
      results.push({ id, status: 'review', reason: 'unreliable interval' });
      continue;
    }
    const latest = indexes.findLast((i) => i.name.startsWith('meters:' + a.start + ':'));
    const recent = latest ? await read(latest) : b;
    const mailed = JSON.parse((await kv.get('mail-final:' + a.start)) ?? 'null') as Snapshot | null;
    const last =
      mailed?.final && mailed.source === 'invoice-mail' && mailed.checkedAt >= b.checkedAt && mailed.checkedAt <= now && !recent.final ? mailed : recent;
    const raw = await kv.get(key.name);
    if (!raw) throw Error('Capture unavailable');
    const capture = JSON.parse(raw) as Capture;
    if (capture.createdAt !== at || capture.facts.model !== key.metadata.facts.model) throw Error('Inconsistent capture');
    const proofKey = 'interval-v2:' + a.checkedAt + ':' + b.checkedAt;
    let interval = intervals.get(proofKey);
    if (!interval) {
      const cacheEntry = await kv.get(proofKey);
      const saved = cacheEntry ? JSON.parse(cacheEntry) : null;
      if (saved && Array.isArray(saved.rows) && saved.at >= b.checkedAt && saved.at <= now && now - saved.at < 3600000) {
        interval = { rows: saved.rows, at: saved.at };
      } else {
        const rows = await predictions(token, a.checkedAt, b.checkedAt, get);
        interval = { rows, at: now };
        await kv.put(proofKey, JSON.stringify(interval), { expirationTtl: 3600 });
      }
      intervals.set(proofKey, interval);
    }
    const audit = { id, invoiceAt: last.checkedAt, apiAt: interval.at, source: last.source ?? ('billing-export' as const) };
    const evidence = reconcileMeters(a, b, id, capture, interval.rows);
    if (!evidence) results.push({ ...audit, status: 'review', reason: 'no unique matching invoice change' });
    else if (!sameTotals(b, last, evidence)) results.push({ ...audit, status: 'review', evidence, reason: 'meter changed after allocation' });
    else {
      const repetition = last.checkedAt > b.checkedAt ? { repeatedAt: last.checkedAt } : {};
      if (!last.final && now - last.checkedAt > 2 * 3600000)
        results.push({ ...audit, ...repetition, status: 'awaiting-invoice', evidence, reason: 'last billing evidence is older than two hours' });
      else results.push({ ...audit, ...repetition, status: last.final ? 'final' : 'draft', evidence });
    }
  }
  await kv.put('reconciliation', JSON.stringify({ checkedAt: now, results }), { expirationTtl: 45 * 86400 });
}
