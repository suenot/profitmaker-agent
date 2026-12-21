/** The host's side of the terminal server's agent API: a token per session, the command catalog. */
import type { Policy } from './contract.ts';

export interface SessionToken {
  token: string;
  expires_ts_us: number;
}

export interface CommandInfo {
  name: string;
  access: 'read' | 'write' | 'trade';
  destructive?: boolean;
  operator?: boolean;
}

/** The terminal server is away, or refused what the host asked. */
export class TerminalError extends Error {}

const TIMEOUT_MS = 5000;

export class TerminalServer {
  constructor(
    readonly url: string,
    private hostKey: string,
  ) {}

  private async call(method: string, path: string, token: string, body?: unknown): Promise<Response> {
    try {
      return await fetch(this.url + path, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new TerminalError(`the terminal server at ${this.url} does not answer`);
    }
  }

  async createToken(rules: Pick<Policy, 'access' | 'accounts' | 'ttl_s'>): Promise<SessionToken> {
    const res = await this.call('POST', '/api/v2/agent/tokens', this.hostKey, { access: rules.access, accounts: rules.accounts, ttl_s: rules.ttl_s });
    if (!res.ok) throw new TerminalError(`the terminal server refused a session token (HTTP ${res.status}); it needs local mode, 3.60.0 or newer`);
    const { token, expires_ts_us } = (await res.json()) as SessionToken;
    if (typeof token !== 'string' || typeof expires_ts_us !== 'number') throw new TerminalError('the terminal server answered without a token');
    return { token, expires_ts_us };
  }

  /** Best effort: a token the server cannot be told about ends with this run of the host. */
  async revokeToken(token: string): Promise<void> {
    await this.call('DELETE', '/api/v2/agent/tokens/self', token).catch(() => undefined);
  }

  async commands(token: string): Promise<CommandInfo[]> {
    const res = await this.call('GET', '/api/v2/commands', token);
    if (!res.ok) throw new TerminalError(`the terminal server refused its command list (HTTP ${res.status})`);
    return ((await res.json()) as { commands: CommandInfo[] }).commands;
  }

  /** Whether the server still takes the token; null when it does not answer. */
  async takes(token: string): Promise<boolean | null> {
    try {
      const res = await this.call('GET', '/api/v2/commands', token);
      await res.body?.cancel();
      return res.ok ? true : res.status === 401 || res.status === 403 ? false : null;
    } catch {
      return null;
    }
  }
}

/** The MCP tool name of a command, as @profitmaker/types makes it: widgets.listTypes is widgets_list_types. */
export const toolNameOf = (command: string): string => command.replace(/\./g, '_').replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** Tools that run without asking the owner: everything the token may do, except what destroys something or needs the operator. */
export function quietTools(commands: CommandInfo[], access: Policy['access']): string[] {
  return commands.filter((c) => (c.access === 'read' || (access === 'write' && c.access === 'write')) && !c.destructive && !c.operator).map((c) => toolNameOf(c.name));
}
