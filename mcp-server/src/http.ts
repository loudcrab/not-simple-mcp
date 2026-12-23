import type http from 'node:http';
import { NsmError } from '../../protocol/errors.ts';

const MAX_BODY_BYTES = 25 * 1024 * 1024;
const DRAIN_MS = 10_000;

export function isValidLocalHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return true;
  const names = ['127.0.0.1', 'localhost', '[::1]'];
  return names.some((name) => [name, `${name}:${port}`].includes(hostHeader.toLowerCase().trim()));
}

/** Agents and the CLI send no Origin. Pages never get in, the extension may only read the status. */
export const isAllowedHttpOrigin = (origin: string | undefined, pathname: string) =>
  !origin || (pathname === '/api/status' && origin.startsWith('chrome-extension://'));

/** Reads an oversized body to its end without keeping it: a client that is still sending would miss the answer. */
export function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let drain: ReturnType<typeof setTimeout> | undefined;
    const tooLarge = () => reject(new NsmError('TOO_LARGE', `Request body exceeds ${MAX_BODY_BYTES} bytes`));
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total <= MAX_BODY_BYTES) chunks.push(chunk);
      else {
        chunks.length = 0;
        drain ??= setTimeout(tooLarge, DRAIN_MS);
      }
    });
    req.on('end', () => {
      clearTimeout(drain);
      if (total > MAX_BODY_BYTES) tooLarge();
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      clearTimeout(drain);
      reject(err);
    });
  });
}

export function sendJson(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json', ...(status === 413 ? { Connection: 'close' } : {}), ...headers });
  res.end(JSON.stringify(body));
}
