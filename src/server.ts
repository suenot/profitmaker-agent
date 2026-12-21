/** The host's HTTP and WebSocket API for the terminal page. */
import type { Server, ServerWebSocket } from 'bun';
import type { Config } from './config.ts';
import { clientFrameSchema, CLOSE, policySchema, type ErrorCode, type PresetId, startSessionSchema, type Status } from './contract.ts';
import { PRESETS } from './detect.ts';
import { bearer, corsHeaders, dockTokenValid, hostIsLoopback, originAllowed } from './guards.ts';
import { type Launcher, PresetDisabledError, PresetUnavailableError } from './launcher.ts';
import type { PolicyStore } from './policy.ts';
import { type Session, SessionLimitError, SessionManager, type Viewer } from './sessions.ts';
import { TerminalError } from './terminal.ts';
import { VERSION } from './version.ts';

export interface Deps {
  cfg: Config;
  /** This run's key: the terminal server signs dock tokens with it. */
  key: string;
  policy: PolicyStore;
  launcher: Launcher;
  presets(): Promise<Record<PresetId, string | null>>;
}

export interface WsData {
  session: Session | null;
  viewer: Viewer | null;
  authTimer: ReturnType<typeof setTimeout> | null;
}

const MAX_BODY = 64 * 1024;
const AUTH_MS = 2000;

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

function errorOf(e: unknown): HttpError {
  if (e instanceof HttpError) return e;
  const message = e instanceof Error ? e.message : String(e);
  if (e instanceof SessionLimitError) return new HttpError(429, 'TOO_MANY_SESSIONS', message);
  if (e instanceof PresetUnavailableError) return new HttpError(409, 'PRESET_UNAVAILABLE', message);
  if (e instanceof PresetDisabledError) return new HttpError(403, 'PRESET_DISABLED', message);
  if (e instanceof TerminalError) return new HttpError(502, 'TERMINAL_UNREACHABLE', message);
  return new HttpError(500, 'INTERNAL', 'the agent host failed; see its log');
}

async function readBody(req: Request): Promise<unknown> {
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) throw new HttpError(413, 'TOO_LARGE', 'the body is too large');
  const text = await req.text();
  if (text.length > MAX_BODY) throw new HttpError(413, 'TOO_LARGE', 'the body is too large');
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new HttpError(400, 'BAD_INPUT', 'the body is not JSON');
  }
}

export function createServer({ cfg, key, policy, launcher, presets }: Deps) {
  const sessions = new SessionManager(cfg.maxSessions);

  async function parse<T>(req: Request, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } }): Promise<T> {
    const out = schema.safeParse(await readBody(req));
    if (out.success) return out.data;
    const issue = out.error.issues[0]!;
    throw new HttpError(400, 'BAD_INPUT', `${issue.path.map(String).join('.') || 'body'}: ${issue.message}`);
  }

  const sessionOf = (id: string): Session => {
    const s = sessions.get(id);
    if (!s) throw new HttpError(404, 'NOT_FOUND', 'no such session');
    return s;
  };

  async function status(): Promise<Status> {
    const found = await presets();
    const rules = policy.get();
    return {
      version: VERSION,
      presets: PRESETS.map((p) => ({ ...p, available: !!found[p.id], enabled: rules.presets[p.id] })),
      policy: rules,
      max_sessions: sessions.max,
      sessions: await Promise.all(sessions.list().map((s) => s.view())),
    };
  }

  /** A second session next to a live one starts a conversation of its own. */
  const launch = (preset: PresetId) => launcher(preset, { resume: sessions.live(preset).length === 0 });

  async function route(method: string, path: string, req: Request): Promise<{ status: number; body?: unknown }> {
    const at = `${method} ${path}`;
    if (at === 'GET /api/v1/status') return { status: 200, body: await status() };
    if (at === 'GET /api/v1/policy') return { status: 200, body: policy.get() };
    if (at === 'PUT /api/v1/policy') {
      const next = await parse(req, policySchema);
      const before = policy.get();
      await policy.set(next);
      // A session keeps the rights it started with: end the ones the new rules no longer allow.
      const rights = before.access !== next.access || before.accounts !== next.accounts;
      await Promise.all(sessions.live().filter((s) => rights || !next.presets[s.preset]).map((s) => sessions.remove(s.id)));
      return { status: 200, body: policy.get() };
    }
    if (at === 'POST /api/v1/sessions') {
      const { preset } = await parse(req, startSessionSchema);
      const s = await sessions.create(preset, launch(preset));
      return { status: 201, body: { session: await s.view(), created: true } };
    }
    if (at === 'POST /api/v1/sessions/ensure') {
      const { preset } = await parse(req, startSessionSchema);
      const { session, created } = await sessions.ensure(preset, launch(preset));
      return { status: created ? 201 : 200, body: { session: await session.view(), created } };
    }
    const one = /^\/api\/v1\/sessions\/([A-Za-z0-9_-]{1,64})(\/tickets)?$/.exec(path);
    if (one && method === 'DELETE' && !one[2]) {
      await sessions.remove(sessionOf(one[1]!).id);
      return { status: 204 };
    }
    if (one && method === 'POST' && one[2]) return { status: 201, body: sessions.ticket(sessionOf(one[1]!).id) };
    throw new HttpError(404, 'NOT_FOUND', 'no such route');
  }

  async function fetch(req: Request, server: Server<WsData>): Promise<Response | undefined> {
    const path = new URL(req.url).pathname;
    const origin = req.headers.get('origin');
    let cors: Record<string, string> = {};
    const reply = (code: number, body?: unknown) =>
      new Response(body === undefined ? null : JSON.stringify(body), {
        status: code,
        headers: { ...cors, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      });
    try {
      if (!hostIsLoopback(req.headers.get('host'), server.port ?? cfg.port)) throw new HttpError(403, 'BAD_HOST', 'loopback only');
      if (path === '/healthz' && req.method === 'GET') return reply(200, { status: 'ok', version: VERSION, sessions: sessions.live().length });
      if (!originAllowed(origin, cfg.origins)) throw new HttpError(403, 'BAD_ORIGIN', "only the terminal's own page may use the agent host");
      cors = corsHeaders(origin);
      if (path === '/api/v1/terminal') {
        // Browsers cannot send a header here: the first frame carries a ticket instead.
        if (server.upgrade(req, { data: { session: null, viewer: null, authTimer: null } })) return undefined;
        throw new HttpError(400, 'BAD_INPUT', 'a WebSocket is expected here');
      }
      if (req.method === 'OPTIONS') return reply(204);
      if (!dockTokenValid(bearer(req), key)) throw new HttpError(401, 'UNAUTHORIZED', 'ask the terminal server for a new dock token');
      const out = await route(req.method, path, req);
      return reply(out.status, out.body);
    } catch (e) {
      const err = errorOf(e);
      if (err.status >= 500) console.error(`[profitmaker-agent] ${req.method} ${path}: ${e instanceof Error ? e.message : e}`);
      return reply(err.status, { error: { code: err.code, message: err.message } });
    }
  }

  const websocket = {
    maxPayloadLength: 1024 * 1024,
    open(ws: ServerWebSocket<WsData>) {
      ws.data.authTimer = setTimeout(() => ws.close(CLOSE.AUTH, 'no ticket'), AUTH_MS);
    },
    message(ws: ServerWebSocket<WsData>, msg: string | Buffer) {
      const d = ws.data;
      if (typeof msg !== 'string') {
        if (d.session) d.session.write(new Uint8Array(msg));
        else ws.close(CLOSE.AUTH, 'a ticket comes first');
        return;
      }
      let json: unknown;
      try {
        json = JSON.parse(msg);
      } catch {
        json = null;
      }
      const frame = clientFrameSchema.safeParse(json).data;
      if (d.session) {
        if (frame?.op === 'resize') d.session.resize(frame.cols, frame.rows);
        else if (frame?.op === 'input') d.session.write(frame.data);
        return;
      }
      const session = frame?.op === 'auth' ? sessions.redeem(frame.ticket) : null;
      if (!session) return ws.close(CLOSE.AUTH, 'the ticket is used or too old');
      if (d.authTimer) clearTimeout(d.authTimer);
      d.session = session;
      d.viewer = {
        send: (data) => void ws.send(data),
        close: (code, reason) => ws.close(code, reason),
        getBufferedAmount: () => ws.getBufferedAmount(),
      };
      session.attach(d.viewer);
    },
    close(ws: ServerWebSocket<WsData>) {
      const d = ws.data;
      if (d.authTimer) clearTimeout(d.authTimer);
      if (d.session && d.viewer) d.session.detach(d.viewer);
    },
  };

  return { fetch, websocket, sessions };
}
