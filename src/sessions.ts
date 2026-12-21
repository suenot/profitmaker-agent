/** Agent sessions: one CLI in a pseudo-terminal each, with its screen kept for a page that comes back. */
import type { Subprocess } from 'bun';
import { CLOSE, type PresetId, type ServerFrame, type SessionView } from './contract.ts';
import { randomToken } from './guards.ts';

/** How much of the terminal's output a returning page gets back. */
const REPLAY_BYTES = 512 * 1024;
const BATCH_MS = 16;
const MAX_VIEWER_BUFFER = 4 * 1024 * 1024;
const TICKET_MS = 30_000;

export interface Viewer {
  send(data: string | Uint8Array): void;
  close(code: number, reason: string): void;
  getBufferedAmount(): number;
}

/** Everything a session needs to run, made by the launcher. */
export interface Launch {
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  access: 'read' | 'write';
  accounts: boolean;
  token_expires_ts_us: number;
  /** Whether the terminal server still takes the session's token. */
  connected(): Promise<boolean | null>;
  /** Runs once after the CLI ends: revokes the token, removes the files. */
  cleanup(): Promise<void>;
}

interface Terminal {
  write(data: string | Uint8Array): number;
  resize(cols: number, rows: number): void;
  close(): void;
}

export class Session {
  readonly created_ts_us = Date.now() * 1000;
  alive = true;
  private exitCode: number | null = null;
  private readonly exited: Promise<void>;
  private replay: Uint8Array[] = [];
  private replaySize = 0;
  private pending: Uint8Array[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private killTimer: ReturnType<typeof setTimeout> | null = null;
  private viewer: Viewer | null = null;
  private readonly proc: Subprocess;
  private readonly term: Terminal;
  private cols = 100;
  private rows = 30;
  private repaint = false;

  constructor(
    readonly id: string,
    readonly preset: PresetId,
    private readonly launch: Launch,
  ) {
    this.proc = Bun.spawn(launch.argv, {
      cwd: launch.cwd,
      env: launch.env,
      terminal: { cols: this.cols, rows: this.rows, data: (_t: unknown, bytes: Uint8Array) => this.output(bytes) },
    } as Parameters<typeof Bun.spawn>[1]);
    this.term = (this.proc as unknown as { terminal: Terminal }).terminal;
    this.exited = this.proc.exited.then(async (code) => {
      this.alive = false;
      this.exitCode = code;
      if (this.killTimer) clearTimeout(this.killTimer);
      this.flush();
      this.frame({ op: 'exit', code });
      try {
        this.term.close();
      } catch {
        // Closed with its process.
      }
      await launch.cleanup().catch(() => undefined);
    });
  }

  async view(): Promise<SessionView> {
    const { access, accounts, token_expires_ts_us } = this.launch;
    const connected = this.alive ? await this.launch.connected() : null;
    return { id: this.id, preset: this.preset, created_ts_us: this.created_ts_us, alive: this.alive, exit_code: this.exitCode, viewers: this.viewer ? 1 : 0, access, accounts, token_expires_ts_us, connected };
  }

  private frame(f: ServerFrame): void {
    this.viewer?.send(JSON.stringify(f));
  }

  private output(bytes: Uint8Array): void {
    const copy = bytes.slice();
    this.replay.push(copy);
    this.replaySize += copy.length;
    while (this.replaySize > REPLAY_BYTES && this.replay.length > 1) this.replaySize -= this.replay.shift()!.length;
    if (!this.viewer) return;
    this.pending.push(copy);
    this.timer ??= setTimeout(() => this.flush(), BATCH_MS);
  }

  private flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const out = this.pending;
    this.pending = [];
    if (!this.viewer || out.length === 0) return;
    if (this.viewer.getBufferedAmount() > MAX_VIEWER_BUFFER) {
      // A page that cannot keep up reconnects and gets the replay.
      this.drop(CLOSE.SLOW, 'too slow');
      return;
    }
    this.viewer.send(Buffer.concat(out));
  }

  private drop(code: number, reason: string): void {
    const v = this.viewer;
    this.viewer = null;
    this.pending = [];
    v?.close(code, reason);
  }

  /** The newest page wins; the one before it is told why it was closed. */
  attach(v: Viewer): void {
    this.drop(CLOSE.REPLACED, 'opened in another window');
    this.viewer = v;
    this.repaint = true;
    v.send(Buffer.concat(this.replay));
    this.frame({ op: 'ready', session_id: this.id, preset: this.preset, alive: this.alive, exit_code: this.exitCode });
  }

  detach(v: Viewer): void {
    if (this.viewer !== v) return;
    this.viewer = null;
    this.pending = [];
  }

  write(data: string | Uint8Array): void {
    if (this.alive) this.term.write(data);
  }

  resize(cols: number, rows: number): void {
    if (!this.alive || !Number.isFinite(cols) || !Number.isFinite(rows)) return;
    const c = Math.max(2, Math.min(500, Math.floor(cols)));
    const r = Math.max(2, Math.min(500, Math.floor(rows)));
    const same = c === this.cols && r === this.rows;
    if (same && !this.repaint) return;
    // The same size after a page came back: change it for a moment so the CLI paints its screen again.
    if (same) this.term.resize(c, r > 2 ? r - 1 : r + 1);
    this.repaint = false;
    this.cols = c;
    this.rows = r;
    this.term.resize(c, r);
  }

  /** SIGHUP, as when a terminal window closes; SIGKILL after 3 seconds. */
  end(): Promise<void> {
    this.drop(CLOSE.GONE, 'session ended');
    if (this.alive) {
      this.proc.kill('SIGHUP');
      this.killTimer ??= setTimeout(() => this.proc.kill('SIGKILL'), 3000);
    }
    return this.exited;
  }
}

export class SessionLimitError extends Error {}
export class ShuttingDownError extends Error {}

export class SessionManager {
  private sessions = new Map<string, Session>();
  private tickets = new Map<string, { sessionId: string; until: number }>();
  /** Sessions being started: they count against the limit. */
  private starting = 0;
  private ensuring = new Map<PresetId, Promise<Session>>();
  private closed = false;

  constructor(readonly max: number) {}

  list(): Session[] {
    return [...this.sessions.values()];
  }

  live(preset?: PresetId): Session[] {
    return this.list().filter((s) => s.alive && (!preset || s.preset === preset));
  }

  get(id: string): Session | undefined {
    return this.sessions.get(id);
  }

  async create(preset: PresetId, launch: (id: string) => Promise<Launch>): Promise<Session> {
    // Finished sessions stay for their last screen until a new one needs the place.
    for (const s of this.list()) if (!s.alive && this.sessions.size + this.starting >= this.max) this.sessions.delete(s.id);
    if (this.sessions.size + this.starting >= this.max) throw new SessionLimitError(`at most ${this.max} sessions`);
    this.starting++;
    try {
      const id = randomToken(9);
      const l = await launch(id);
      try {
        if (this.closed) throw new ShuttingDownError('the host is stopping');
        const s = new Session(id, preset, l);
        this.sessions.set(id, s);
        return s;
      } catch (e) {
        await l.cleanup().catch(() => undefined);
        throw e;
      }
    } finally {
      this.starting--;
    }
  }

  /** The newest live session of the preset, or a new one. Pages asking at the same time share it. */
  async ensure(preset: PresetId, launch: (id: string) => Promise<Launch>): Promise<{ session: Session; created: boolean }> {
    const pending = this.ensuring.get(preset);
    if (pending) return { session: await pending, created: false };
    const live = this.live(preset).at(-1);
    if (live) return { session: live, created: false };
    const starting = this.create(preset, launch).finally(() => this.ensuring.delete(preset));
    this.ensuring.set(preset, starting);
    return { session: await starting, created: true };
  }

  async remove(id: string): Promise<boolean> {
    const s = this.sessions.get(id);
    if (!s) return false;
    this.sessions.delete(id);
    await s.end();
    return true;
  }

  /** Opens one WebSocket, once, within 30 seconds. */
  ticket(sessionId: string, nowMs = Date.now()): { ticket: string; expires_ts_us: number } {
    for (const [t, v] of this.tickets) if (v.until <= nowMs) this.tickets.delete(t);
    const ticket = randomToken();
    const until = nowMs + TICKET_MS;
    this.tickets.set(ticket, { sessionId, until });
    return { ticket, expires_ts_us: until * 1000 };
  }

  redeem(ticket: string, nowMs = Date.now()): Session | null {
    const v = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    return v && v.until > nowMs ? (this.sessions.get(v.sessionId) ?? null) : null;
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    await Promise.all(this.list().map((s) => this.remove(s.id)));
  }
}
