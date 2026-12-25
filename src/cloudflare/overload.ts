// Cloudflare refuses a request it could not hand to the Durable Object in time. The request never ran, so the caller
// is told to wait and send it again, instead of getting the platform's bare error page.
export const OVERLOAD_RETRY_SECONDS = 2;

export function isOverloaded(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { overloaded, message } = error as { overloaded?: unknown; message?: unknown };
  return overloaded === true || (typeof message === 'string' && message.startsWith('Durable Object is overloaded'));
}

export async function forward(send: () => Promise<Response>): Promise<Response> {
  try {
    return await send();
  } catch (error) {
    if (!isOverloaded(error)) throw error;
    return Response.json(
      {
        error: {
          code: 'overloaded',
          message:
            'The service is busy and did not process this request. Wait and send it again; a request with an Idempotency-Key is safe to repeat with the same key.',
        },
      },
      { status: 503, headers: { 'retry-after': String(OVERLOAD_RETRY_SECONDS), 'cache-control': 'no-store' } },
    );
  }
}
