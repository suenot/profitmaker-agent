/** The owner's rules for agent sessions, kept in agent/policy.json (mode 600). */
import { chmod, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { policySchema, type Policy } from './contract.ts';

/**
 * A fresh install: agents see the market and the terminal and may propose
 * orders. Accounts stay closed until the owner opens them, because what an
 * agent reads goes to its model provider. Codex has no single switch that takes
 * its shell away, so the owner turns it on after reading the README.
 */
export const DEFAULT_POLICY: Policy = { presets: { claude: true, codex: false }, access: 'write', accounts: false, ttl_s: 12 * 3600 };

export class PolicyStore {
  private current: Policy = structuredClone(DEFAULT_POLICY);
  readonly file: string;

  constructor(home: string) {
    this.file = join(home, 'policy.json');
  }

  /**
   * Reads the file at start. No file: the defaults. A file that does not parse
   * is the owner's broken edit: no agent starts until it is fixed or saved again.
   */
  async load(): Promise<{ ok: boolean }> {
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (e) {
      if ((e as { code?: string }).code === 'ENOENT') return { ok: true };
      return this.closed();
    }
    try {
      this.current = policySchema.parse(JSON.parse(text));
      return { ok: true };
    } catch {
      return this.closed();
    }
  }

  private closed(): { ok: false } {
    this.current = { presets: { claude: false, codex: false }, access: 'read', accounts: false, ttl_s: 3600 };
    return { ok: false };
  }

  get(): Policy {
    return structuredClone(this.current);
  }

  async set(p: Policy): Promise<void> {
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(p, null, 2) + '\n', { mode: 0o600 });
    await chmod(tmp, 0o600);
    await rename(tmp, this.file);
    this.current = structuredClone(p);
  }
}
