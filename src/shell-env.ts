/**
 * The environment of an agent CLI. The owner's login shell gives PATH, proxies
 * and the CLI's own settings; everything else its rc files export (tokens of
 * other services, exchange keys) stays out of the agent process.
 */
import { homedir, tmpdir, userInfo } from 'node:os';
import type { PresetId } from './contract.ts';

const COMMON = /^(HOME|USER|LOGNAME|SHELL|PATH|LANG|LC_[A-Z]+|TMPDIR|TZ|(HTTPS?|ALL|NO)_PROXY|(https?|all|no)_proxy|SSL_CERT_(FILE|DIR)|NODE_EXTRA_CA_CERTS)$/;
/** What each CLI reads for itself: its login, its config folder, its model. */
const OWN: Record<PresetId, RegExp> = { claude: /^(ANTHROPIC|CLAUDE)_[A-Z0-9_]+$/, codex: /^(OPENAI|CODEX)_[A-Z0-9_]+$/ };

export type Env = Record<string, string>;

/** Keeps the variables an agent CLI may see. */
export function pickEnv(all: Record<string, string | undefined>, preset?: PresetId): Env {
  const out: Env = {};
  for (const [k, v] of Object.entries(all)) if (v && (COMMON.test(k) || (preset ? OWN[preset].test(k) : Object.values(OWN).some((re) => re.test(k))))) out[k] = v;
  return out;
}

/** What the login shell itself starts from: nothing of this process beyond the basics. */
function plainEnv(shell: string): Env {
  const user = userInfo().username;
  return { HOME: homedir(), USER: user, LOGNAME: user, SHELL: shell, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: process.env.LANG || 'en_US.UTF-8', TMPDIR: process.env.TMPDIR || tmpdir() };
}

const MARK = '--profitmaker-agent-env--';

/** Runs the login shell once and reads the allowed variables back over a pipe; its values are never logged. */
export async function readLoginEnv(shell: string, runtime: string, timeoutMs = 10_000): Promise<Env> {
  const base = plainEnv(shell);
  try {
    // The names are filtered inside the shell's child, so the rest never reaches this process either.
    const script = `const f=${JSON.stringify([COMMON.source, OWN.claude.source, OWN.codex.source])}.map(s=>new RegExp(s));console.log(${JSON.stringify(MARK)}+JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([k])=>f.some(r=>r.test(k))))))`;
    const proc = Bun.spawn([shell, '-l', '-i', '-c', 'exec "$0" -e "$1"', runtime, script], {
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
      env: base,
      cwd: homedir(),
      // Its own session: an interactive shell would otherwise take over the terminal this host runs in.
      detached: true,
    });
    const timer = setTimeout(() => proc.kill('SIGKILL'), timeoutMs);
    const line = (await new Response(proc.stdout).text()).split('\n').findLast((l) => l.includes(MARK));
    clearTimeout(timer);
    if (line) return { ...base, ...pickEnv(JSON.parse(line.slice(line.indexOf(MARK) + MARK.length)) as Env) };
  } catch {
    // A shell that cannot start leaves the plain environment.
  }
  return base;
}

/** The login environment, read again after five minutes so a changed rc file is picked up. */
export class LoginEnv {
  private cache: { at: number; env: Promise<Env> } | null = null;
  constructor(private read: () => Promise<Env>) {}

  get(): Promise<Env> {
    if (!this.cache || Date.now() - this.cache.at > 5 * 60_000) this.cache = { at: Date.now(), env: this.read() };
    return this.cache.env;
  }

  async for(preset: PresetId): Promise<Env> {
    return { ...pickEnv(await this.get(), preset), TERM: 'xterm-256color', COLORTERM: 'truecolor' };
  }
}
