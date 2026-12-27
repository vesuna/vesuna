import type { StatementExport } from './core/export.ts';

export const interval = 15 * 60_000;
const model = 'black-forest-labs/flux-schnell';
// Only team-owned requests may use the deployment's credentials.
export const runs = new Map([
  ['f565d22303f54c35abd86636f90d5582', ['01a2b7c9-349d-70e4-9911-b28511c960f8', 'pjvwygtah1rzw0d2pz4snak2jm', 'gg088bsyedrzw0d2pz8rw6rpar']],
  ['0fabaf4370ce4346a8b2b759b29b1af1', ['01a2b7bd-4535-7557-b1f9-d312940aecba']],
  ['f3537dacd2214b26a97d9bf0f32b1d5d', ['k54j9zy7h9rzw0d2py3b03c1y4']],
]);
// One output each, captured from successful API responses before Replicate purged the files.
const archivedImages = new Map([
  ['pjvwygtah1rzw0d2pz4snak2jm', 1],
  ['gg088bsyedrzw0d2pz8rw6rpar', 1],
  ['k54j9zy7h9rzw0d2py3b03c1y4', 1],
]);
export interface Access {
  DG_USAGE?: string;
  DG_PROJECT?: string;
  REPLICATE_READ?: string;
}

export interface InvoiceRate {
  unit: number;
  downloadedAt: number;
  draft: boolean;
}
export interface Snapshot {
  invoice?: InvoiceRate;
  checkedAt: number;
  scheduledAt?: number;
  voiceRate?: number | null;
  unitMicros: number | null;
  records: Record<string, { cost: number | null; createdAt?: number; characters?: number; images: number | null; archived: boolean }>;
}

function scaled(value: unknown, digits: number) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const raw = String(value);
  if (!/^\d+(\.\d+)?$/.test(raw)) return null;
  const [whole, part = ''] = raw.split('.');
  if (part.length > digits && /[1-9]/.test(part.slice(digits))) return null;
  const amount = Number(whole + part.slice(0, digits).padEnd(digits, '0'));
  return Number.isSafeInteger(amount) ? amount : null;
}

export function readPrice(html: string) {
  for (const [, body] of html.matchAll(/<script[^>]+type="application\/json"[^>]*>([^<]+)<\/script>/g)) {
    if (!body?.includes(model)) continue;
    const config = JSON.parse(body);
    if (config.modelName !== model) continue;
    const tiers = config.billingConfig?.current_tiers;
    const price = tiers?.[0]?.prices?.[0];
    if (
      tiers?.length === 1 &&
      tiers[0].criteria?.length === 0 &&
      tiers[0].prices.length === 1 &&
      price?.metric === 'image_output_count' &&
      price.type === 'per-unit' &&
      price.title === 'per thousand output images' &&
      price.price?.startsWith('$')
    )
      return scaled(price.price.slice(1), 3);
  }
  return null;
}

export function voicePrice(html: string) {
  for (const row of html.split('</tr>')) {
    const text = row
      .slice(row.lastIndexOf('<tr'))
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const match = /^Aura-2 \$([0-9.]+) \/1k characters(?: |$)/.exec(text);
    if (match) return scaled(match[1], 3);
  }
  return null;
}

export async function refresh(access: Access, previous?: Snapshot, get: typeof fetch = fetch): Promise<Snapshot> {
  const checkedAt = Date.now();
  const records: Snapshot['records'] = {};
  async function request(url: string, authorization?: string) {
    const response = await get(url, { redirect: 'manual', signal: AbortSignal.timeout(6000), headers: authorization ? { authorization } : {} });
    if (!response.ok) throw new Error('Unavailable');
    return response;
  }
  const voice = request('https://deepgram.com/pricing')
    .then((r) => r.text())
    .then(voicePrice)
    .catch(() => null);
  const rate = request('https://replicate.com/' + model)
    .then((r) => r.text())
    .then(readPrice)
    .catch(() => null);
  await Promise.all(
    [...runs.values()].flat().map(async (id) => {
      const item: Snapshot['records'][string] = { cost: null, images: null, archived: false };
      records[id] = item;
      try {
        if (id.includes('-')) {
          if (!access.DG_USAGE || !access.DG_PROJECT) return;
          const response = await request(
            'https://api.deepgram.com/v1/projects/' + encodeURIComponent(access.DG_PROJECT) + '/requests/' + id,
            'Token ' + access.DG_USAGE,
          );
          const row = await response.json();
          if (row.request_id === id && row.project_uuid === access.DG_PROJECT && row.path?.startsWith('/v1/speak?') && row.response?.code === 200) {
            const usd = row.response.details?.usd;
            if (usd != null) item.cost = scaled(usd, 6);
            else if (new URL(row.path, 'https://api.deepgram.com').searchParams.get('model') === 'aura-2-thalia-en') {
              const parts = row.response.tts_details?.speech_segments;
              if (Array.isArray(parts) && parts.length && parts.every((p) => Number.isSafeInteger(p?.characters) && p.characters > 0)) {
                const count = parts.reduce((sum, p) => sum + p.characters, 0);
                if (Number.isSafeInteger(count)) item.characters = count;
              }
            }
          }
        } else if (access.REPLICATE_READ) {
          const response = await request('https://api.replicate.com/v1/predictions/' + id, 'Bearer ' + access.REPLICATE_READ);
          const row = await response.json();
          if (row.id !== id || row.status !== 'succeeded' || row.model !== model) return;
          const createdAt = Date.parse(row.created_at);
          if (Number.isFinite(createdAt)) item.createdAt = createdAt;
          if (Array.isArray(row.output) && row.output.length && row.output.every((v: unknown) => typeof v === 'string' && v.startsWith('https://')))
            item.images = row.output.length;
          else if (row.data_removed === true) {
            item.images = previous?.records[id]?.images ?? archivedImages.get(id) ?? null;
            item.archived = item.images !== null;
          }
        }
      } catch {
        return;
      }
    }),
  );
  const [unitMicros, voiceRate] = await Promise.all([rate, voice]);
  for (const item of Object.values(records)) {
    if (item.characters && voiceRate && Number.isSafeInteger(item.characters * voiceRate)) item.cost = item.characters * voiceRate;
    if (item.images && unitMicros && Number.isSafeInteger(item.images * unitMicros)) item.cost = item.images * unitMicros;
  }
  return { checkedAt, unitMicros, voiceRate, records };
}

export function compare(publicId: string, job: StatementExport, snapshot: Snapshot | undefined, now: number) {
  const ids = runs.get(publicId);
  if (!ids || job.mode !== 'live' || job.currency !== 'USD') return;
  const calls = job.operations.filter((op) => op.state !== 'denied' || op.dispatches !== 0 || op.confirmedMicros !== null);
  const rows = calls.map((op) => {
    const id = op.providerRequestId;
    const item = id && ids.includes(id) && (id.includes('-') ? 'deepgram' : 'replicate') === op.provider ? snapshot?.records[id] : null;
    const invoice = snapshot?.invoice;
    const applies =
      invoice &&
      item?.images &&
      item.createdAt &&
      item.createdAt >= Date.parse('2026-12-02T00:00:00Z') &&
      item.createdAt < Date.parse('2027-01-01T00:00:00Z') &&
      item.createdAt <= invoice.downloadedAt &&
      invoice.downloadedAt <= now &&
      (!invoice.draft || now - invoice.downloadedAt <= 2 * 3600000) &&
      Number.isSafeInteger(invoice.downloadedAt) &&
      typeof invoice.draft === 'boolean' &&
      Number.isSafeInteger(invoice.unit) &&
      invoice.unit > 0 &&
      Number.isSafeInteger(invoice.unit * item.images);
    const amount = applies ? invoice.unit * item.images! : (item?.cost ?? null);
    const source = amount === null ? 'unavailable' : applies ? 'invoice_rate' : item?.images || item?.characters ? 'public_rate' : 'request_log';
    return {
      id,
      provider: op.provider,
      reportedMicros: op.confirmedMicros,
      priorLog:
        id === '01a2b7c9-349d-70e4-9911-b28511c960f8' && op.provider === 'deepgram' && amount === null ? { date: '2026-12-27', micros: 3000 } : undefined,
      costMicros: amount,
      source,
      invoice: applies ? { draft: invoice.draft, unitMicros: invoice.unit, exportedAt: new Date(invoice.downloadedAt).toISOString() } : undefined,
      characters: item?.characters ?? null,
      images: item?.images ?? null,
      archived: item?.archived ?? false,
      state: amount === null ? 'unavailable' : BigInt(amount) === op.confirmedMicros ? 'match' : 'different',
    };
  });
  const stale = !snapshot || now - snapshot.checkedAt > interval * 2 || now < snapshot.checkedAt;
  const complete =
    calls.length === ids.length &&
    ids.every((id) => calls.some((op) => op.providerRequestId === id && op.state === 'settled' && op.dispatches === 1)) &&
    job.totals.heldMicros === 0n &&
    calls.reduce((sum, op) => sum + (op.confirmedMicros ?? 0n), 0n) === job.totals.confirmedMicros;
  const images = rows.filter((row) => row.provider === 'replicate');
  const count = images.reduce((sum, row) => sum + (row.images ?? 0), 0);
  const rate = snapshot?.unitMicros;
  const estimate =
    complete &&
    images.length &&
    images.every((row) => Number.isSafeInteger(row.images) && Number(row.images) > 0) &&
    rate &&
    rate > 0 &&
    Number.isSafeInteger(rate) &&
    Number.isSafeInteger(rate * count)
      ? {
          model,
          images: count,
          archivedImages: images.reduce((sum, row) => sum + (row.archived ? (row.images ?? 0) : 0), 0),
          unitMicros: rate,
          estimatedMicros: rate * count,
          source: 'public_rate',
          invoiceComparison: images.every((row) => row.invoice)
            ? images.every((row) => row.invoice?.unitMicros === rate)
              ? 'same'
              : 'different'
            : 'unavailable',
        }
      : undefined;
  const status = stale
    ? 'stale'
    : rows.some((row) => row.state === 'different')
      ? 'different'
      : !complete || rows.some((row) => row.state !== 'match')
        ? 'incomplete'
        : 'match';
  return {
    status,
    checkedAt: snapshot ? new Date(snapshot.checkedAt).toISOString() : null,
    unitMicros: snapshot?.unitMicros ?? null,
    rows,
    replicateEstimate: estimate,
    collector: snapshot?.scheduledAt ? 'cloudflare' : 'local',
    characterMicros: snapshot?.voiceRate ?? null,
    basis:
      'Deepgram reports request costs when available. Replicate groups charges by model. Each image allocation uses the imported invoice rate when available. The separate model estimate uses current public pricing and observed output counts.',
  };
}
