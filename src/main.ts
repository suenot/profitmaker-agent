#!/usr/bin/env bun
/** profitmaker-agent: runs the owner's Claude Code or Codex next to a local Profitmaker terminal. */
import { loadConfig } from './config.ts';
import { Detector } from './detect.ts';
import { randomToken } from './guards.ts';
import { announceHost, withdrawHost } from './host-file.ts';
import { createLauncher } from './launcher.ts';
import { PolicyStore } from './policy.ts';
import { createServer } from './server.ts';
import { prepareHome } from './session-files.ts';
import { LoginEnv, readLoginEnv } from './shell-env.ts';
import { TerminalServer } from './terminal.ts';
import { VERSION } from './version.ts';

if (process.argv.includes('--version')) {
  console.log(VERSION);
  process.exit(0);
}

const cfg = loadConfig();
const key = randomToken();
const login = new LoginEnv(() => readLoginEnv(cfg.shell, cfg.runtime));
const detector = new Detector(() => login.get().then((env) => env.PATH));
const policy = new PolicyStore(cfg.home);
const app = createServer({
  cfg,
  key,
  policy,
  launcher: createLauncher(cfg, { detector, login, policy, server: new TerminalServer(cfg.serverUrl, key) }),
  presets: () => detector.presets(),
});

// The port comes first: a second host must stop here, before it touches the first one's files.
const server = Bun.serve({ hostname: cfg.host, port: cfg.port, fetch: app.fetch, websocket: app.websocket, idleTimeout: 60 });
await prepareHome(cfg);
if (!(await policy.load()).ok) console.error(`[profitmaker-agent] ${policy.file} is not a valid policy: every agent is off until it is fixed or saved again from the terminal`);
announceHost(cfg.home, { port: cfg.port, key });

const found = await detector.presets();
console.log(`[profitmaker-agent] v${VERSION} on http://${cfg.host}:${cfg.port}, terminal ${cfg.serverUrl}, claude ${found.claude ? 'found' : 'not found'}, codex ${found.codex ? 'found' : 'not found'}`);

let stopping = false;
async function stop(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`[profitmaker-agent] ${signal}: ending sessions`);
  // Tokens are revoked with the host's key file still in place; the server drops the rest when it goes.
  await Promise.race([app.sessions.shutdown(), Bun.sleep(5000)]);
  withdrawHost(cfg.home, key);
  // Not awaited: in Bun 1.3 this promise never settles once the server itself has closed a WebSocket.
  void server.stop(true);
  process.exit(0);
}
process.on('SIGTERM', () => void stop('SIGTERM'));
process.on('SIGINT', () => void stop('SIGINT'));
