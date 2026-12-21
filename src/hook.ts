#!/usr/bin/env bun
/**
 * Claude Code UserPromptSubmit hook: prints what the owner has on screen.
 * It never fails or delays a prompt: on any problem it prints nothing.
 * Usage: bun src/hook.ts <session folder>
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SessionSecrets } from './session-files.ts';
import { screenLine } from './screen.ts';

if (import.meta.main) {
  try {
    const { server_url, token } = JSON.parse(readFileSync(join(process.argv[2]!, 'session.json'), 'utf8')) as SessionSecrets;
    const res = await fetch(`${server_url}/api/v2/commands/ui.getFocus`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(1500),
    });
    const line = res.ok ? screenLine(((await res.json()) as { data?: Parameters<typeof screenLine>[0] }).data) : null;
    if (line) console.log(line);
  } catch {
    // No page open, or the server is away: the agent can still ask with ui_get_focus.
  }
  process.exit(0);
}
