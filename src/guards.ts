/** Request guards. The threat is another page in the owner's browser, or another local process. */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Host must name loopback and this port (blocks DNS rebinding). */
export function hostIsLoopback(host: string | null, port: number): boolean {
  const m = host ? /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(host.trim().toLowerCase()) : null;
  return m !== null && LOOPBACK.has(m[1]!) && Number(m[2]) === port;
}

/** Exact match only; a missing or "null" Origin is refused. */
export function originAllowed(origin: string | null, origins: readonly string[]): origin is string {
  return !!origin && origin !== 'null' && origins.includes(origin);
}

export function bearer(req: Request): string | null {
  return /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization')?.trim() ?? '')?.[1] ?? null;
}

export function corsHeaders(origin: string): Record<string, string> {
  return {
    'access-control-allow-origin': origin,
    vary: 'Origin',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, PUT, DELETE',
    'access-control-max-age': '600',
  };
}

const digest = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();
/** Compares secrets in constant time. */
export const sameSecret = (a: string, b: string): boolean => timingSafeEqual(digest(a), digest(b));

export const randomToken = (bytes = 32): string => randomBytes(bytes).toString('base64url');

/**
 * A dock token of the terminal server: `<expires_ts_us>.<HMAC-SHA256("dock:<expires_ts_us>", host key)>`.
 * The server makes one for the local install's own page (POST /api/v2/agent/dock);
 * it lives 15 minutes and opens only this run of the host.
 */
export function dockTokenValid(token: string | null, key: string, nowUs = Date.now() * 1000): boolean {
  const m = token ? /^(\d{1,16})\.([A-Za-z0-9_-]{43})$/.exec(token) : null;
  if (!m || Number(m[1]) <= nowUs) return false;
  return sameSecret(m[2]!, createHmac('sha256', key).update(`dock:${m[1]}`).digest('base64url'));
}
