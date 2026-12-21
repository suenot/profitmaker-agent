import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export interface Config {
  /** Always loopback: whoever reaches the host types into the owner's agent. */
  host: '127.0.0.1';
  port: number;
  /** Exact origins of the terminal page that may use the host. */
  origins: string[];
  /** The local terminal server, without a trailing slash. */
  serverUrl: string;
  /** PROFITMAKER_HOME: the terminal's own folder. */
  root: string;
  /** <root>/agent: host.json, policy.json, sessions/ and work/. */
  home: string;
  /** The Bun binary that runs this process; the hook and the environment reader use it too. */
  runtime: string;
  /** This repository's src folder. */
  srcDir: string;
  shell: string;
  maxSessions: number;
}

export const DEFAULT_PORT = 8772;
const DEFAULT_SERVER_PORT = 8770;

const isPort = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 65536;

/** The server's port as `profitmaker setup` wrote it. No secrets live in that file. */
function installedServerPort(root: string): number {
  try {
    const { port } = JSON.parse(readFileSync(join(root, 'config', 'config.json'), 'utf8')) as { port?: unknown };
    return isPort(port) ? port : DEFAULT_SERVER_PORT;
  } catch {
    return DEFAULT_SERVER_PORT;
  }
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const port = Number(env.PROFITMAKER_AGENT_PORT?.trim() || DEFAULT_PORT);
  if (!isPort(port)) throw new Error(`PROFITMAKER_AGENT_PORT must be a port number, got ${JSON.stringify(env.PROFITMAKER_AGENT_PORT)}`);
  const root = env.PROFITMAKER_HOME?.trim() ? resolve(env.PROFITMAKER_HOME.trim()) : join(homedir(), '.profitmaker');
  const serverUrl = new URL(env.PROFITMAKER_URL?.trim() || `http://127.0.0.1:${installedServerPort(root)}`);
  // The session's token and the owner's agent go there: only a server of this computer.
  if (serverUrl.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(serverUrl.hostname)) {
    throw new Error('PROFITMAKER_URL must be an http address on this computer (127.0.0.1)');
  }
  const origins = env.PROFITMAKER_AGENT_ORIGINS?.split(',').map((s) => s.trim()).filter(Boolean);
  return {
    host: '127.0.0.1',
    port,
    origins: origins?.length ? origins : [`http://127.0.0.1:${serverUrl.port || 80}`, `http://localhost:${serverUrl.port || 80}`],
    serverUrl: serverUrl.origin,
    root,
    home: join(root, 'agent'),
    runtime: process.execPath,
    srcDir: import.meta.dir,
    shell: env.SHELL?.startsWith('/') ? env.SHELL : process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash',
    maxSessions: 4,
  };
}
