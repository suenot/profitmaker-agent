/** The agent's folder: private files of each session, and the working folder all sessions share. */
import { chmod, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Config } from './config.ts';
import { RULES } from './rules.ts';

/** session.json (mode 600), read by the hook. */
export interface SessionSecrets {
  server_url: string;
  token: string;
}

export interface SessionFiles {
  dir: string;
  mcpConfig: string;
  settings: string;
}

export const MCP_SERVER = 'profitmaker';
export const workDir = (cfg: Config): string => join(cfg.home, 'work');
const sessionsDir = (cfg: Config): string => join(cfg.home, 'sessions');

async function privateDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  await chmod(path, 0o700);
}

/** Run once at start. Sessions never outlive the host, so files left by a crash go. */
export async function prepareHome(cfg: Config): Promise<void> {
  await privateDir(cfg.root);
  await privateDir(cfg.home);
  await rm(sessionsDir(cfg), { recursive: true, force: true });
  await privateDir(sessionsDir(cfg));
  await privateDir(workDir(cfg));
  await writeFile(join(workDir(cfg), 'AGENTS.md'), `# Profitmaker agent\n\n${RULES}\n`);
}

const shellQuote = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`;

/** Files of the terminal the agent's file tools must never open, whatever its working folder is. */
function closedPaths(cfg: Config): string[] {
  const closed = ['state/**', 'data/**', 'config/**', 'logs/**', 'agent/sessions/**', 'agent/host.json', 'agent/policy.json'];
  return closed.flatMap((p) => ['Read', 'Edit'].map((tool) => `${tool}(/${join(cfg.root, p)})`));
}

export async function writeSessionFiles(cfg: Config, id: string, token: string): Promise<SessionFiles> {
  const dir = join(sessionsDir(cfg), id);
  await privateDir(dir);
  const put = async (name: string, value: unknown): Promise<string> => {
    const path = join(dir, name);
    await writeFile(path, JSON.stringify(value, null, 2), { mode: 0o600 });
    return path;
  };
  await put('session.json', { server_url: cfg.serverUrl, token } satisfies SessionSecrets);
  const hook = [cfg.runtime, join(cfg.srcDir, 'hook.ts'), dir].map(shellQuote).join(' ');
  return {
    dir,
    mcpConfig: await put('mcp.json', { mcpServers: { [MCP_SERVER]: { type: 'http', url: `${cfg.serverUrl}/mcp`, headers: { Authorization: `Bearer ${token}` } } } }),
    settings: await put('settings.json', {
      permissions: { deny: closedPaths(cfg) },
      hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: hook, timeout: 5 }] }] },
    }),
  };
}

export async function removeSessionFiles(cfg: Config, id: string): Promise<void> {
  await rm(join(sessionsDir(cfg), id), { recursive: true, force: true });
}

/** Claude Code keeps conversations by working folder: true when there is one to continue. */
export async function hasClaudeHistory(dir: string, configDir = join(homedir(), '.claude')): Promise<boolean> {
  const files = await readdir(join(configDir, 'projects', dir.replace(/[^a-zA-Z0-9]/g, '-'))).catch(() => []);
  return files.some((f) => f.endsWith('.jsonl'));
}
