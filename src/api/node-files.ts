import { existsSync, readFileSync } from 'node:fs';
import type { Files } from './static.ts';

const WEB = new URL('../../web/', import.meta.url);

/** Pages and assets from the web folder, read per request so an edit shows up without a restart. */
export const webFiles: Files = { read: async (name) => readFileSync(new URL(name, WEB)) };

/** Reads the evidence file on every call, so a new run shows up without a restart and a deleted file stops showing. */
export function evidenceFile(path: string | undefined): () => Promise<string | null> {
  return async () => {
    if (!path || !existsSync(path)) return null;
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return '';
    }
  };
}
