import type { InvoiceRate } from './provider-costs.ts';

export const draftKey = 'flux-schnell-2026-12';
export const finalKey = 'flux-schnell-2026-12-final';

export function selectInvoice(draft: InvoiceRate | null, final: InvoiceRate | null) {
  if (final !== null) {
    if (final.draft !== false || !Number.isSafeInteger(final.unit) || final.unit <= 0 || !Number.isSafeInteger(final.downloadedAt)) return;
    return final;
  }
  return draft?.draft === true ? draft : undefined;
}
