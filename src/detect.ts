/** Finds the owner's agent CLIs: common install paths first, then the login shell's PATH. */
import { access, constants } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { PresetId } from './contract.ts';

export const PRESETS: { id: PresetId; label: string }[] = [
  { id: 'claude', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
];

export async function executable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function findBinary(bin: string, path: () => Promise<string | undefined>, home = homedir()): Promise<string | null> {
  const usual = [join(home, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', join(home, '.bun/bin'), join(home, '.npm-global/bin')];
  for (const dir of usual) if (await executable(join(dir, bin))) return join(dir, bin);
  for (const dir of ((await path()) ?? '').split(delimiter)) if (dir.startsWith('/') && (await executable(join(dir, bin)))) return join(dir, bin);
  return null;
}

export class Detector {
  private cache: { at: number; found: Promise<Record<PresetId, string | null>> } | null = null;

  /** `path` gives the PATH of the owner's login shell; asked only when a CLI is not in a usual place. */
  constructor(private path: () => Promise<string | undefined>) {}

  presets(): Promise<Record<PresetId, string | null>> {
    if (!this.cache || Date.now() - this.cache.at > 5 * 60_000) {
      const found = Promise.all([findBinary('claude', this.path), findBinary('codex', this.path)]).then(([claude, codex]) => ({ claude, codex }));
      this.cache = { at: Date.now(), found };
    }
    return this.cache.found;
  }
}
