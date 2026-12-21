import { Buffer } from 'node:buffer';
import type { IncomingMessage, ServerResponse } from 'node:http';

type NodeHandler = (req: IncomingMessage, res: ServerResponse) => void;

/**
 * Runs the application's request handler on a web Request. The handler reads the method, path, headers, body and
 * peer address, and answers with one writeHead and one end, so only those are provided.
 */
export function respond(handler: NodeHandler, request: Request, peer: string): Promise<Response> {
  const url = new URL(request.url);
  const headers: Record<string, string> = {};
  request.headers.forEach((value, name) => {
    headers[name] = value;
  });
  const req = {
    method: request.method,
    url: url.pathname + url.search,
    headers,
    socket: { remoteAddress: peer },
    async *[Symbol.asyncIterator]() {
      if (!request.body) return;
      const reader = request.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        yield Buffer.from(value);
      }
    },
  };

  return new Promise((resolve) => {
    let status = 200;
    const out = new Headers();
    const res = {
      writeHead(code: number, fields: Record<string, string | string[]>) {
        status = code;
        for (const [name, value] of Object.entries(fields)) {
          // Hop-by-hop: meaningful to a socket server, not to the platform that owns the connection here.
          if (name === 'connection') continue;
          for (const item of Array.isArray(value) ? value : [value]) out.append(name, item);
        }
      },
      end(body: string | Uint8Array) {
        const empty = request.method === 'HEAD' || status === 204 || status === 304;
        resolve(new Response(empty ? null : (body as BodyInit), { status, headers: out }));
      },
    };
    handler(req as unknown as IncomingMessage, res as unknown as ServerResponse);
  });
}
