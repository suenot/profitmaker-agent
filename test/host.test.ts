/** The whole host against a stand-in terminal server, with a shell script in place of the CLI. */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { errorSchema, serverFrameSchema, startedSessionSchema, statusSchema, ticketSchema, type Policy } from '../src/contract.ts';
import { createLauncher } from '../src/launcher.ts';
import { DEFAULT_POLICY, PolicyStore } from '../src/policy.ts';
import { createServer } from '../src/server.ts';
import { prepareHome } from '../src/session-files.ts';
import { TerminalServer } from '../src/terminal.ts';

const KEY = 'k'.repeat(43);
const ORIGIN = 'http://127.0.0.1:8770';
const root = mkdtempSync(join(tmpdir(), 'pm-agent-host-'));

/** The terminal server: tokens, the command list, the screen. */
const minted: { token: string; body: unknown }[] = [];
const live = new Set<string>();
let mintDelay = 0;
let mintStatus = 201;
const terminal = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(req) {
    const { pathname } = new URL(req.url);
    const token = req.headers.get('authorization')?.slice(7) ?? '';
    if (pathname === '/api/v2/agent/tokens' && req.method === 'POST') {
      if (token !== KEY) return Response.json({}, { status: 403 });
      await Bun.sleep(mintDelay);
      if (mintStatus !== 201) return Response.json({}, { status: mintStatus });
      const made = `pma_test${minted.length}`;
      minted.push({ token: made, body: await req.json() });
      live.add(made);
      return Response.json({ token: made, expires_ts_us: (Date.now() + 3_600_000) * 1000 });
    }
    if (!live.has(token)) return Response.json({}, { status: 403 });
    if (pathname === '/api/v2/agent/tokens/self') return Response.json({ revoked: live.delete(token) });
    if (pathname === '/api/v2/commands') return Response.json({ commands: [{ name: 'market.candles', access: 'read' }, { name: 'orders.propose', access: 'write' }, { name: 'orders.place', access: 'trade', destructive: true }] });
    if (pathname === '/api/v2/commands/ui.getFocus') return Response.json({ ok: true, data: { dashboard: { id: 'd1', title: 'Main' }, widget: null, group: null, chart: null } });
    return Response.json({}, { status: 404 });
  },
});

/** The CLI: writes down how it was started, then echoes. It lives outside the terminal's folder, which is closed to it. */
const outside = mkdtempSync(join(tmpdir(), 'pm-agent-cli-'));
const cli = join(outside, 'fake-claude');
const seen = join(outside, 'seen');
writeFileSync(cli, `#!/bin/sh\nprintf '%s\\n' "$@" > ${seen}.args\nenv > ${seen}.env\npwd > ${seen}.cwd\nprintf 'ready\\n'\nexec cat\n`);
chmodSync(cli, 0o755);

const cfg = loadConfig({ PROFITMAKER_HOME: root, PROFITMAKER_URL: `http://127.0.0.1:${terminal.port}`, PROFITMAKER_AGENT_ORIGINS: ORIGIN });
const policy = new PolicyStore(cfg.home);
const presets = async () => ({ claude: cli, codex: null });
const app = createServer({
  cfg,
  key: KEY,
  policy,
  presets,
  launcher: createLauncher(cfg, {
    policy,
    detector: { presets },
    login: { for: async () => ({ PATH: '/usr/bin:/bin', HOME: outside, TERM: 'xterm-256color', CLAUDE_CONFIG_DIR: join(outside, 'claude') }) },
    server: new TerminalServer(cfg.serverUrl, KEY),
  }),
});
let host: ReturnType<typeof Bun.serve>;
let base = '';

const dock = (expires = (Date.now() + 60_000) * 1000) => `${expires}.${createHmac('sha256', KEY).update(`dock:${expires}`).digest('base64url')}`;
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(base + path, { method, headers: { origin: ORIGIN, authorization: `Bearer ${dock()}`, ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) errorSchema.parse(json);
  return { status: res.status, body: json, headers: res.headers };
};
const until = async (check: () => boolean) => {
  for (let i = 0; i < 150 && !check(); i++) await Bun.sleep(20);
  expect(check()).toBe(true);
};
const ensure = async () => startedSessionSchema.parse((await call('POST', '/api/v1/sessions/ensure', {})).body);

interface Page {
  ws: WebSocket;
  text(): string;
  frames: unknown[];
  code: number | null;
}
async function open(first: string | Uint8Array | null, origin = ORIGIN): Promise<Page> {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/api/v1/terminal`, { headers: { origin } } as unknown as string[]);
  ws.binaryType = 'arraybuffer';
  let out = '';
  const page: Page = { ws, text: () => out, frames: [], code: null };
  ws.onmessage = (e) => {
    if (typeof e.data === 'string') page.frames.push(serverFrameSchema.parse(JSON.parse(e.data)));
    else out += new TextDecoder().decode(e.data as ArrayBuffer);
  };
  ws.onclose = (e) => (page.code = e.code);
  await new Promise((done) => {
    ws.onopen = done;
    ws.onerror = done;
  });
  if (first !== null && ws.readyState === WebSocket.OPEN) ws.send(first);
  return page;
}
const ticketFor = async (id: string) => ticketSchema.parse((await call('POST', `/api/v1/sessions/${id}/tickets`)).body).ticket;
const attach = async (id: string) => open(JSON.stringify({ op: 'auth', ticket: await ticketFor(id) }));

beforeAll(async () => {
  await prepareHome(cfg);
  host = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch, websocket: app.websocket });
  base = `http://127.0.0.1:${host.port}`;
});
beforeEach(async () => {
  await Promise.all(app.sessions.list().map((s) => app.sessions.remove(s.id)));
  await policy.set(DEFAULT_POLICY);
  mintDelay = 0;
  mintStatus = 201;
});
afterAll(async () => {
  await app.sessions.shutdown();
  void host.stop(true);
  void terminal.stop(true);
});

describe('who may ask', () => {
  test("only the terminal's page with a fresh dock token", async () => {
    expect((await call('GET', '/api/v1/status')).status).toBe(200);
    expect((await call('GET', '/api/v1/status', undefined, { origin: 'http://evil.test' })).body.error.code).toBe('BAD_ORIGIN');
    expect((await call('GET', '/api/v1/status', undefined, { host: 'evil.test' })).body.error.code).toBe('BAD_HOST');
    for (const token of [KEY, 'nope', dock((Date.now() - 1) * 1000)]) expect((await call('GET', '/api/v1/status', undefined, { authorization: `Bearer ${token}` })).status).toBe(401);
    const noOrigin = await fetch(`${base}/api/v1/status`, { headers: { authorization: `Bearer ${dock()}` } });
    expect(noOrigin.status).toBe(403);
  });
  test('answers preflight for that page only', async () => {
    const ok = await call('OPTIONS', '/api/v1/policy', undefined, { authorization: '' });
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    const bad = await fetch(`${base}/api/v1/policy`, { method: 'OPTIONS', headers: { origin: 'http://evil.test' } });
    expect(bad.status).toBe(403);
    expect(bad.headers.get('access-control-allow-origin')).toBeNull();
  });
  test('health needs nothing and tells little', async () => {
    expect(Object.keys((await (await fetch(`${base}/healthz`)).json()) as object)).toEqual(['status', 'version', 'sessions']);
  });
  test('refuses bad input by name', async () => {
    expect((await call('POST', '/api/v1/sessions', { preset: 'bash' })).body.error).toMatchObject({ code: 'BAD_INPUT', message: expect.stringContaining('preset') });
    expect((await call('PUT', '/api/v1/policy', { ...DEFAULT_POLICY, access: 'trade' })).status).toBe(400);
    expect((await call('POST', '/api/v1/sessions', { preset: 'claude', argv: ['sh'] })).status).toBe(400);
    expect((await call('POST', '/api/v1/sessions', 'x'.repeat(70_000))).status).toBe(413);
    expect((await call('GET', '/api/v1/nothing')).status).toBe(404);
  });
});

describe('a session', () => {
  test('starts the CLI with its token in private files only', async () => {
    const { session, created } = await ensure();
    expect(created).toBe(true);
    expect(session).toMatchObject({ preset: 'claude', alive: true, access: 'write', accounts: false, connected: true });
    await until(() => existsSync(`${seen}.cwd`) && readFileSync(`${seen}.cwd`, 'utf8').length > 0);
    const { token, body } = minted.at(-1)!;
    expect(body).toEqual({ access: 'write', accounts: false, ttl_s: DEFAULT_POLICY.ttl_s });
    const args = readFileSync(`${seen}.args`, 'utf8');
    expect(args).toContain('--restricted\n');
    expect(args).toContain('mcp__profitmaker__market_candles,mcp__profitmaker__orders_propose\n');
    expect(args + readFileSync(`${seen}.env`, 'utf8')).not.toContain(token);
    expect(args + readFileSync(`${seen}.env`, 'utf8')).not.toContain(KEY);
    expect(readFileSync(`${seen}.cwd`, 'utf8').trim()).toEndWith('/agent/work');

    const dir = join(cfg.home, 'sessions', session.id);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    for (const f of readdirSync(dir)) expect(statSync(join(dir, f)).mode & 0o777).toBe(0o600);
    const settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
    expect(settings.permissions.deny).toContain(`Read(/${root}/state/**)`);

    // The hook as the CLI would run it.
    const hook = Bun.spawn(['/bin/sh', '-c', settings.hooks.UserPromptSubmit[0].hooks[0].command], { stdin: new TextEncoder().encode('{"prompt":"hi"}'), stdout: 'pipe' });
    expect(await new Response(hook.stdout).text()).toBe('[Profitmaker screen] dashboard "Main" (d1).\n');
    expect(await hook.exited).toBe(0);

    expect((await call('DELETE', `/api/v1/sessions/${session.id}`)).status).toBe(204);
    expect(live.has(token)).toBe(false);
    expect(existsSync(dir)).toBe(false);
    expect((await call('DELETE', `/api/v1/sessions/${session.id}`)).status).toBe(404);
  });

  test('the hook stays silent when the terminal is away', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pm-agent-hook-'));
    const run = () => Bun.spawnSync([process.execPath, join(import.meta.dir, '../src/hook.ts'), dir]);
    expect(run()).toMatchObject({ exitCode: 0 });
    writeFileSync(join(dir, 'session.json'), JSON.stringify({ server_url: 'http://127.0.0.1:1', token: 'x' }));
    const away = run();
    expect(away.exitCode).toBe(0);
    expect(away.stdout.toString() + away.stderr.toString()).toBe('');
  });

  test('ensure reuses it, also when two pages ask at once', async () => {
    mintDelay = 50;
    const [a, b] = await Promise.all([ensure(), ensure()]);
    expect(a.session.id).toBe(b.session.id);
    expect([a.created, b.created].filter(Boolean)).toHaveLength(1);
    expect((await ensure()).created).toBe(false);
  });

  test('at most four, also when started at once; a finished one gives its place', async () => {
    mintDelay = 50;
    const made = await Promise.all(Array.from({ length: 6 }, () => call('POST', '/api/v1/sessions', { preset: 'claude' })));
    expect(made.map((r) => r.status).sort()).toEqual([201, 201, 201, 201, 429, 429]);
    const first = made.find((r) => r.status === 201)!.body.session.id as string;
    const page = await attach(first);
    page.ws.send(new Uint8Array([4])); // Ctrl+D ends cat.
    await until(() => page.frames.some((f) => (f as { op: string }).op === 'exit'));
    const status = statusSchema.parse((await call('GET', '/api/v1/status')).body);
    expect(status.sessions.find((s) => s.id === first)).toMatchObject({ alive: false, exit_code: 0, connected: null });
    expect((await call('POST', '/api/v1/sessions', { preset: 'claude' })).status).toBe(201);
    expect((await call('GET', '/api/v1/status')).body.sessions).toHaveLength(4);
  });

  test('refuses what cannot start, and leaves no token behind', async () => {
    expect((await call('POST', '/api/v1/sessions', { preset: 'codex' })).body.error.code).toBe('PRESET_DISABLED');
    await policy.set({ ...DEFAULT_POLICY, presets: { claude: true, codex: true } });
    expect((await call('POST', '/api/v1/sessions', { preset: 'codex' })).body.error.code).toBe('PRESET_UNAVAILABLE');
    mintStatus = 503;
    const refused = await call('POST', '/api/v1/sessions', { preset: 'claude' });
    expect([refused.status, refused.body.error.code]).toEqual([502, 'TERMINAL_UNREACHABLE']);
    expect(live.size).toBe(0);
    expect(readdirSync(join(cfg.home, 'sessions'))).toEqual([]);
  });
});

describe('the terminal socket', () => {
  test('shows the screen, takes keys and a new size, comes back after a reload', async () => {
    const { session } = await ensure();
    const page = await attach(session.id);
    await until(() => page.text().includes('ready'));
    expect(page.frames[0]).toMatchObject({ op: 'ready', session_id: session.id, alive: true });
    page.ws.send(JSON.stringify({ op: 'resize', cols: 90, rows: 20 }));
    page.ws.send(new TextEncoder().encode('привет\n'));
    page.ws.send(JSON.stringify({ op: 'input', data: 'second\n' }));
    await until(() => page.text().includes('привет') && page.text().includes('second'));

    const reloaded = await attach(session.id);
    await until(() => page.code === 4409);
    expect(reloaded.text()).toContain('second');
    await call('DELETE', `/api/v1/sessions/${session.id}`);
    await until(() => reloaded.code === 4404);
  });

  test('a ticket works once; anything else is closed', async () => {
    const { session } = await ensure();
    const ticket = await ticketFor(session.id);
    const auth = JSON.stringify({ op: 'auth', ticket });
    const page = await open(auth);
    await until(() => page.frames.length === 1);
    for (const first of [auth, '{"op":"auth"}', 'nonsense', JSON.stringify({ op: 'input', data: 'x' }), new Uint8Array([1])]) {
      const refused = await open(first);
      await until(() => refused.code === 4401);
      expect(refused.text()).toBe('');
    }
    const silent = await open(null);
    await until(() => silent.code === 4401);
    expect((await open(auth, 'http://evil.test')).ws.readyState).not.toBe(WebSocket.OPEN);
  });

  test('a ticket is too old after 30 seconds', async () => {
    const { session } = await ensure();
    const { ticket } = app.sessions.ticket(session.id, Date.now() - 30_001);
    expect(app.sessions.redeem(ticket)).toBeNull();
  });
});

describe('the policy', () => {
  const put = (p: Partial<Policy>) => call('PUT', '/api/v1/policy', { ...DEFAULT_POLICY, ...p });
  test('new rights end the sessions that had the old ones', async () => {
    await ensure();
    expect((await put({ ttl_s: 7200 })).status).toBe(200);
    expect(app.sessions.live()).toHaveLength(1);
    await put({ access: 'read', accounts: true, ttl_s: 7200 });
    expect(app.sessions.list()).toHaveLength(0);
    const { session } = await ensure();
    expect(session).toMatchObject({ access: 'read', accounts: true });
    expect(minted.at(-1)!.body).toEqual({ access: 'read', accounts: true, ttl_s: 7200 });
    await until(() => readFileSync(`${seen}.args`, 'utf8').includes('mcp__profitmaker__market_candles\n'));
    await put({ presets: { claude: false, codex: false } });
    expect(app.sessions.list()).toHaveLength(0);
    expect((await call('POST', '/api/v1/sessions/ensure', {})).body.error.code).toBe('PRESET_DISABLED');
  });

  test('a session that was starting gets the new rights', async () => {
    mintDelay = 100;
    const starting = ensure();
    await Bun.sleep(30);
    await put({ access: 'read' });
    const { session } = await starting;
    expect(session.access).toBe('read');
    expect(live.size).toBe(1);
  });
});
