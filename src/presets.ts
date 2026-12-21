/** Command lines of the agent CLIs. No secret ever goes on one: any local process can read them. */
import { RULES } from './rules.ts';
import { MCP_SERVER, type SessionFiles } from './session-files.ts';

/** What Claude Code keeps of its own: files of the working folder, web search, questions to the owner. No shell, subagents, publishing or messages. */
const CLAUDE_TOOLS = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'WebSearch', 'AskUserQuestion', 'ToolSearch'];

/**
 * Claude Code. --restricted keeps file tools inside the working folder and
 * skips the owner's own settings; --strict-mcp-config leaves the terminal as
 * the only MCP server; the default permission mode asks the owner before
 * anything outside --allowedTools.
 */
export function claudeArgs(files: SessionFiles, quietTools: string[], resume: boolean): string[] {
  return [
    '--restricted',
    '--tools', CLAUDE_TOOLS.join(','),
    '--permission-mode', 'default',
    '--strict-mcp-config',
    '--mcp-config', files.mcpConfig,
    '--settings', files.settings,
    '--append-system-prompt', RULES,
    ...(quietTools.length ? ['--allowedTools', quietTools.map((t) => `mcp__${MCP_SERVER}__${t}`).join(',')] : []),
    ...(resume ? ['--continue'] : []),
  ];
}

export const CODEX_TOKEN_ENV = 'PROFITMAKER_AGENT_TOKEN';

/** Features of Codex that run commands, drive a browser or the desktop, or bring other tools in. */
const CODEX_OFF = ['shell_tool', 'unified_exec', 'plugins', 'apps', 'browser_use', 'computer_use', 'in_app_browser'];

/** Codex has no single restricted mode: its tools and the owner's other MCP servers go one by one. */
export function codexArgs(serverUrl: string, otherServers: string[]): string[] {
  const bad = otherServers.find((name) => !/^[A-Za-z0-9_-]+$/.test(name));
  if (bad !== undefined) throw new Error('Codex has an MCP server whose name cannot be switched off safely');
  return [
    '--no-daemon',
    '--sandbox', 'read-only',
    '--ask-for-approval', 'on-request',
    ...CODEX_OFF.flatMap((f) => ['--disable', f]),
    ...otherServers.filter((n) => n !== MCP_SERVER).flatMap((n) => ['-c', `mcp_servers.${n}.enabled=false`]),
    '-c', `mcp_servers.${MCP_SERVER}.url=${JSON.stringify(`${serverUrl}/mcp`)}`,
    '-c', `mcp_servers.${MCP_SERVER}.bearer_token_env_var=${JSON.stringify(CODEX_TOKEN_ENV)}`,
  ];
}

/** Names of the MCP servers in the owner's Codex setup. Only names leave this function. */
export async function codexServers(bin: string, env: Record<string, string>, cwd: string): Promise<string[]> {
  const proc = Bun.spawn([bin, 'mcp', 'list', '--json'], { env, cwd, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' });
  const timer = setTimeout(() => proc.kill('SIGKILL'), 10_000);
  const text = await new Response(proc.stdout).text();
  clearTimeout(timer);
  let list: unknown;
  try {
    if ((await proc.exited) === 0) list = JSON.parse(text);
  } catch {
    // Reported below without the text: it can hold addresses and headers.
  }
  if (!Array.isArray(list)) throw new Error('codex mcp list did not answer, so its other MCP servers cannot be switched off');
  return list.map((s) => String((s as { name?: unknown }).name));
}
