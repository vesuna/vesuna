const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export function invoiceIds(anchor: URL, links: string[]) {
  const folder = new URL('.', anchor);
  if (folder.origin !== 'https://replicate.com' || !/^\/users\/[\w-]+\/invoices\/$/.test(folder.pathname)) throw Error('Invalid account');
  const ids = new Set<string>();
  for (const href of links) {
    if (!href.startsWith(folder.href)) continue;
    const id = href.slice(folder.href.length).split(/[?#]/)[0]?.replace(/\/$/, '');
    if (id && idPattern.test(id)) ids.add(id);
  }
  return Array.from(ids);
}

function amount(value: unknown) {
  if (typeof value !== 'string' || !/^-?\d{1,12}(\.\d{1,6})?$/.test(value)) throw Error('Invalid amount');
  const [whole, fraction = ''] = value.replace('-', '').split('.');
  return BigInt(whole + fraction.padEnd(6, '0')) * (value.startsWith('-') ? -1n : 1n);
}

export function monthly(raw: string, id: string, now: number) {
  const { invoice: i } = JSON.parse(raw);
  if (!idPattern.test(id) || i?.id !== id || i.type !== 'monthly-usage' || !Array.isArray(i.items)) throw Error('Unexpected invoice');
  const start = i.started_on;
  if (
    typeof start !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(start) ||
    new Date(start).toISOString().slice(0, 10) !== start ||
    Date.parse(start) > now + 86400000
  )
    throw Error('Invalid start date');
  if (!['DRAFT', 'PAID', 'FINALIZED'].includes(i.status)) throw Error('Unexpected invoice state');
  const sum = i.items.reduce((s: bigint, row: { cost: unknown }) => s + amount(row.cost), 0n);
  if (sum !== amount(i.total_cost_before_adjustments) || sum + amount(i.total_adjustments) !== amount(i.total_cost)) throw Error('Inconsistent invoice totals');
  return { start, final: i.status !== 'DRAFT', checkedAt: now };
}

export function byModel(raw: string, id: string, checkedAt: number) {
  const meta = monthly(raw, id, checkedAt);
  const { invoice } = JSON.parse(raw);
  const sums = new Map<string, bigint>();
  for (const item of invoice.items) {
    const model = typeof item.model === 'string' && item.model.length ? item.model : 'unassigned';
    sums.set(model, (sums.get(model) ?? 0n) + amount(item.cost));
  }
  return {
    ...meta,
    source: 'monthly-usage',
    beforeAdjustmentsMicros: String(amount(invoice.total_cost_before_adjustments)),
    models: [...sums].map(([model, micros]) => ({ model, costMicros: String(micros) })),
  };
}

export function withChanges(current: ReturnType<typeof byModel>, previousRaw: string | null) {
  if (!previousRaw) return current;
  try {
    const previous = JSON.parse(previousRaw) as ReturnType<typeof byModel>;
    if (
      previous.start !== current.start ||
      previous.source !== current.source ||
      previous.final ||
      !(previous.checkedAt < current.checkedAt) ||
      !Number.isSafeInteger(previous.checkedAt)
    )
      return current;
    const old = new Map(previous.models.map((r) => [r.model, BigInt(r.costMicros)]));
    if (old.size !== previous.models.length || [...old.values()].reduce((a, b) => a + b, 0n) !== BigInt(previous.beforeAdjustmentsMicros)) return current;
    const changes = current.models.map((row) => {
      const delta = BigInt(row.costMicros) - (old.get(row.model) ?? 0n);
      old.delete(row.model);
      return { model: row.model, deltaMicros: String(delta) };
    });
    for (const [model, cost] of old) changes.push({ model, deltaMicros: String(-cost) });
    return { ...current, comparedAt: previous.checkedAt, changes: changes.filter((r) => r.deltaMicros !== '0') };
  } catch {
    return current;
  }
}
