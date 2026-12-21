/** Makes a real session: a token of the terminal server, private files, the CLI's command line and environment. */
import type { Config } from './config.ts';
import type { PresetId } from './contract.ts';
import type { Detector } from './detect.ts';
import type { PolicyStore } from './policy.ts';
import { claudeArgs, CODEX_TOKEN_ENV, codexArgs, codexServers } from './presets.ts';
import { sandboxed } from './sandbox.ts';
import { hasClaudeHistory, removeSessionFiles, workDir, writeSessionFiles } from './session-files.ts';
import type { Launch } from './sessions.ts';
import type { LoginEnv } from './shell-env.ts';
import { quietTools, type TerminalServer } from './terminal.ts';

export class PresetUnavailableError extends Error {}
/** The owner switched this agent off in the policy. */
export class PresetDisabledError extends Error {}

const CHECK_MS = 10_000;

/** Asks the server about a token at most once in ten seconds. */
function connection(server: TerminalServer, token: string): () => Promise<boolean | null> {
  let last: { at: number; answer: Promise<boolean | null> } = { at: Date.now(), answer: Promise.resolve(true) };
  return () => {
    if (Date.now() - last.at > CHECK_MS) last = { at: Date.now(), answer: server.takes(token) };
    return last.answer;
  };
}

export type Launcher = (preset: PresetId, opts: { resume: boolean }) => (id: string) => Promise<Launch>;

export function createLauncher(cfg: Config, deps: { detector: Pick<Detector, 'presets'>; login: Pick<LoginEnv, 'for'>; policy: PolicyStore; server: TerminalServer }): Launcher {
  const { detector, login, policy, server } = deps;
  return (preset, { resume }) =>
    async function start(id: string): Promise<Launch> {
      const rules = policy.get();
      if (!rules.presets[preset]) throw new PresetDisabledError(`${preset} is switched off in the policy`);
      const bin = (await detector.presets())[preset];
      if (!bin) throw new PresetUnavailableError(`${preset} is not installed`);
      const { token, expires_ts_us } = await server.createToken(rules);
      const cleanup = async () => {
        await Promise.all([server.revokeToken(token), removeSessionFiles(cfg, id)]);
      };
      try {
        const env = await login.for(preset);
        const cwd = workDir(cfg);
        let args: string[];
        if (preset === 'claude') {
          const files = await writeSessionFiles(cfg, id, token);
          const quiet = quietTools(await server.commands(token), rules.access);
          args = claudeArgs(files, quiet, resume && (await hasClaudeHistory(cwd, env.CLAUDE_CONFIG_DIR)));
        } else {
          args = codexArgs(cfg.serverUrl, await codexServers(bin, env, cwd));
          env[CODEX_TOKEN_ENV] = token;
        }
        // The owner changed the rules while this session was starting: start over under the new ones.
        if (JSON.stringify(policy.get()) !== JSON.stringify(rules)) {
          await cleanup();
          return await start(id);
        }
        return { argv: sandboxed(cfg, id, [bin, ...args]), cwd, env, access: rules.access, accounts: rules.accounts, token_expires_ts_us: expires_ts_us, connected: connection(server, token), cleanup };
      } catch (e) {
        await cleanup();
        throw e;
      }
    };
}
