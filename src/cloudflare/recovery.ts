// Point-in-time recovery of the Durable Object's database, for the operator of a deployment.
// It exists only while the RECOVERY_KEY secret is set. Without it these paths answer 404 like any unknown path.
// The platform keeps 30 days of history and restores the same object in place. Local development has no history.

const PREFIX = '/_recovery/';
const MIN_KEY_LENGTH = 32;

export interface RecoveryStorage {
  getCurrentBookmark(): Promise<string>;
  getBookmarkForTime(time: number | Date): Promise<string>;
  onNextSessionRestoreBookmark(bookmark: string): Promise<string>;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

async function digest(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Answers a recovery request, or returns null when the request is for the application. `restart` ends the running
 * object so the platform starts it again on the restored database, which is what completes a restore.
 */
export async function recovery(request: Request, storage: RecoveryStorage, restart: () => void, key: string | undefined): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(PREFIX)) return null;
  if (!key || key.length < MIN_KEY_LENGTH) return json(404, { error: 'not_found' });
  const given = request.headers.get('authorization') ?? '';
  // Both sides are hashed first, so the comparison takes the same time whatever was sent.
  if ((await digest(given)) !== (await digest(`Bearer ${key}`))) return json(401, { error: 'unauthorized' });

  if (request.method === 'GET' && url.pathname === `${PREFIX}bookmark`) {
    const at = url.searchParams.get('at');
    if (at === null) return json(200, { bookmark: await storage.getCurrentBookmark(), at: new Date().toISOString() });
    const time = new Date(at);
    if (Number.isNaN(time.getTime())) return json(400, { error: 'field_invalid', message: 'at must be a time such as 2026-12-25T04:00:00Z.' });
    try {
      return json(200, { bookmark: await storage.getBookmarkForTime(time), at: time.toISOString() });
    } catch {
      // The platform throws for a time before the object existed or outside its history.
      return json(422, { error: 'bookmark_unavailable', message: 'The platform has no recovery point for that time.' });
    }
  }

  if (request.method === 'POST' && url.pathname === `${PREFIX}restore`) {
    let bookmark: unknown;
    try {
      bookmark = ((await request.json()) as { bookmark?: unknown })?.bookmark;
    } catch {}
    if (typeof bookmark !== 'string' || bookmark.length === 0) return json(400, { error: 'field_invalid', message: 'bookmark is required.' });
    // The platform returns a bookmark for the moment just before the restore. Restoring to it undoes this one.
    let undoBookmark: string;
    try {
      undoBookmark = await storage.onNextSessionRestoreBookmark(bookmark);
    } catch {
      return json(422, { error: 'bookmark_unavailable', message: 'The platform refused that bookmark.' });
    }
    console.log(JSON.stringify({ recovery: 'restore_requested', at: new Date().toISOString() }));
    // The answer has to leave before the object ends.
    setTimeout(restart, 100);
    return json(202, { restoring: true, undoBookmark });
  }

  return json(404, { error: 'not_found' });
}
