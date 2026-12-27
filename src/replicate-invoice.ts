import { createHash } from 'node:crypto';

function micros(value: unknown) {
  if (typeof value !== 'string' || !/^\d+(\.\d{1,6})?$/.test(value)) throw Error('Invalid invoice amount');
  const [whole, frac = ''] = value.split('.');
  const n = Number(whole + frac.padEnd(6, '0'));
  if (!Number.isSafeInteger(n)) throw Error('Invoice amount out of range');
  return n;
}

export function reduceInvoice(raw: string, downloadedAt: number) {
  const { invoice } = JSON.parse(raw);
  if (
    invoice?.type !== 'monthly-usage' ||
    invoice.started_on !== '2026-12-02' ||
    typeof invoice.id !== 'string' ||
    createHash('sha256').update(invoice.id).digest('hex') !== '18b2f28c94276f4e9956cba71fea9bba94cb2ad9dbbe272d92530a8c214f6f1a'
  )
    throw Error('Unexpected invoice or period');
  if (!['DRAFT', 'PAID', 'FINALIZED'].includes(invoice.status)) throw Error('Unrecognized invoice state');
  const lines = invoice.items.filter((item: { model: string }) => item.model === 'black-forest-labs/flux-schnell');
  const [line] = lines;
  if (
    lines.length !== 1 ||
    line.type !== 'image_output_count' ||
    line.unit !== 'image' ||
    line.mode !== 'predict' ||
    typeof line.quantity !== 'string' ||
    !/^\d+$/.test(line.quantity)
  )
    throw Error('Ambiguous model charge');
  const count = Number(line.quantity);
  const unit = micros(line.unit_cost);
  if (!Number.isSafeInteger(count) || count < 3 || unit <= 0 || count * unit !== micros(line.cost)) throw Error('Inconsistent totals');
  if (!Number.isSafeInteger(downloadedAt) || downloadedAt < Date.parse('2026-12-27T14:05Z') || downloadedAt > Date.now() + 60000)
    throw Error('Invalid export time');
  return { unit, downloadedAt, draft: invoice.status === 'DRAFT' };
}
