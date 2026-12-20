export type ErrorKind = 'validation' | 'conflict' | 'not_found' | 'forbidden';

export class LedgerError extends Error {
  readonly kind: ErrorKind;
  readonly reason: string;

  constructor(kind: ErrorKind, reason: string, message?: string) {
    super(message ?? reason);
    this.name = 'LedgerError';
    this.kind = kind;
    this.reason = reason;
  }
}

export const invalid = (reason: string, message?: string) => new LedgerError('validation', reason, message);
export const conflict = (reason: string, message?: string) => new LedgerError('conflict', reason, message);
export const notFound = (reason: string) => new LedgerError('not_found', reason);
export const forbidden = (reason: string) => new LedgerError('forbidden', reason);
