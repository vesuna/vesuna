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
  const match = typeof value === 'string' ? /^(-?)(\d{1,12})(?:\.(\d{1,24}))?(?:[Ee]([+-]?\d{1,2}))?$/.exec(value) : null;
  if (!match) throw Error('Invalid amount');
  const [, sign, whole, fraction = '', exponent = '0'] = match;
  const coefficient = BigInt(String(whole) + fraction) * (sign === '-' ? -1n : 1n);
  const shift = 9 + Number(exponent) - fraction.length;
  if (shift > 9) throw Error('Invalid amount');
  if (shift >= 0) return coefficient * 10n ** BigInt(shift);
  const divisor = 10n ** BigInt(-shift);
  if (coefficient % divisor !== 0n) throw Error('Excess precision');
  return coefficient / divisor;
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
    beforeAdjustmentsNanoUSD: String(amount(invoice.total_cost_before_adjustments)),
    models: [...sums].map(([model, micros]) => ({ model, costNanoUSD: String(micros) })),
  };
}

type LegacyReport = { beforeAdjustmentsMicros: string; models: { model: string; costMicros: string }[] };
export function invoiceAmounts(report: ReturnType<typeof byModel> | LegacyReport) {
  if ('beforeAdjustmentsNanoUSD' in report) return report;
  return {
    beforeAdjustmentsNanoUSD: String(BigInt(report.beforeAdjustmentsMicros) * 1000n),
    models: report.models.map((r) => ({ model: r.model, costNanoUSD: String(BigInt(r.costMicros) * 1000n) })),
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
    const normalized = invoiceAmounts(previous);
    const old = new Map(normalized.models.map((r) => [r.model, BigInt(r.costNanoUSD)]));
    if (old.size !== previous.models.length || [...old.values()].reduce((a, b) => a + b, 0n) !== BigInt(normalized.beforeAdjustmentsNanoUSD)) return current;
    const changes = current.models.map((row) => {
      const delta = BigInt(row.costNanoUSD) - (old.get(row.model) ?? 0n);
      old.delete(row.model);
      return { model: row.model, deltaNanoUSD: String(delta) };
    });
    for (const [model, cost] of old) changes.push({ model, deltaNanoUSD: String(-cost) });
    return { ...current, comparedAt: previous.checkedAt, changes: changes.filter((r) => r.deltaNanoUSD !== '0') };
  } catch {
    return current;
  }
}

export const grok = 'xai/grok-imagine-video';
export const luna = 'openai/gpt-5.6-luna';
export function meters(raw: string, id: string, checkedAt: number) {
  const meta = monthly(raw, id, checkedAt);
  const { invoice } = JSON.parse(raw);
  const lines: { model: string; metric: string; quantity: number; unitNano: string; costNano: string }[] = [];
  const unsupported = new Set<string>();
  for (const row of invoice.items) {
    if (row.model !== grok && row.model !== luna) continue;
    const video = row.model === grok;
    const resolution = typeof row.label === 'string' ? /grok-imagine-video-(480p|720p)$/i.exec(row.label)?.[1]?.toLowerCase() : undefined;
    const metric = video ? resolution : row.type;
    if (
      row.mode !== 'predict' ||
      row.instance_tenancy !== 'shared' ||
      (video
        ? row.unit !== 'second' || row.type !== 'video_output_duration_seconds' || !resolution
        : row.unit !== 'token' || !['token_input_count', 'token_output_count'].includes(metric)) ||
      typeof row.quantity !== 'string' ||
      !/^\d+(?:\.0+)?$/.test(row.quantity) ||
      !Number.isSafeInteger(Number(row.quantity))
    ) {
      unsupported.add(row.model);
      continue;
    }
    try {
      const unit = amount(row.unit_cost),
        cost = amount(row.cost);
      if (unit <= 0n || BigInt(Number(row.quantity)) * unit !== cost) throw Error('Inconsistent usage');
      lines.push({ model: row.model, metric, quantity: Number(row.quantity), unitNano: String(unit), costNano: String(cost) });
    } catch {
      unsupported.add(row.model);
    }
  }
  return { ...meta, invoiceId: id, lines, unsupported: [...unsupported] };
}
