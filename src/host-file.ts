/** agent/host.json (mode 600): how the host tells the terminal server where it is and what its key is. */
import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { VERSION } from './version.ts';

const pathOf = (home: string) => join(home, 'host.json');

export function announceHost(home: string, host: { port: number; key: string }): void {
  const tmp = `${pathOf(home)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ url: `http://127.0.0.1:${host.port}`, key: host.key, version: VERSION, started_ts_us: Date.now() * 1000 }) + '\n', { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, pathOf(home));
}

/** Removes the file at stop, unless a newer host has written its own. */
export function withdrawHost(home: string, key: string): void {
  try {
    if ((JSON.parse(readFileSync(pathOf(home), 'utf8')) as { key?: unknown }).key === key) rmSync(pathOf(home));
  } catch {
    // Already gone.
  }
}
