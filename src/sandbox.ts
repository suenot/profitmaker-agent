/** macOS: closes the terminal's own folder to the agent and to everything it starts, below any rule of the CLI itself. */
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './config.ts';

const PROFILE = `(version 1)
(allow default)
(deny file-read* file-write* (subpath (param "ROOT")))
(allow file-read-metadata (subpath (param "ROOT")))
(allow file-read* (subpath (param "HOST")) (subpath (param "SESSION")))
(allow file-read* file-write* (subpath (param "WORK")))`;

/**
 * The command under a Seatbelt profile. Under PROFITMAKER_HOME the agent reads
 * its own session files and the host's code, and writes only the working
 * folder: keys, tokens, the database and other sessions stay closed even to a
 * command the owner types after "!" in the CLI. The rest of the disk is not
 * covered. Elsewhere than macOS the command comes back unchanged.
 */
export function sandboxed(cfg: Pick<Config, 'root' | 'home'>, id: string, argv: string[], platform: string = process.platform): string[] {
  if (platform !== 'darwin') return argv;
  // Seatbelt compares real paths (/tmp is /private/tmp).
  const root = realpathSync(cfg.root);
  const home = realpathSync(cfg.home);
  const params = { ROOT: root, HOST: join(home, 'app'), SESSION: join(home, 'sessions', id), WORK: join(home, 'work') };
  return ['/usr/bin/sandbox-exec', ...Object.entries(params).flatMap(([k, v]) => ['-D', `${k}=${v}`]), '-p', PROFILE, ...argv];
}
