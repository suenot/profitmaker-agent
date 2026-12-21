import { z } from 'zod';

/**
 * The host's API, v1: what the terminal page sends and gets. JSON Schemas are
 * generated from here into docs/contracts/v1 (bun run contracts). Times are
 * integer microseconds.
 */
const tsUs = z.number().int().nonnegative();

export const PRESET_IDS = ['claude', 'codex'] as const;
export const presetIdSchema = z.enum(PRESET_IDS).describe('claude: Claude Code. codex: Codex CLI.');
export type PresetId = z.infer<typeof presetIdSchema>;

/** Longest life of a session's token on the terminal server: a week. */
export const MAX_TTL_S = 7 * 24 * 3600;

export const policySchema = z
  .strictObject({
    presets: z.strictObject({ claude: z.boolean(), codex: z.boolean() }).describe('Which agents may start a session.'),
    access: z.enum(['read', 'write']).describe('read: look at the market and the terminal. write: also change the terminal and propose orders. Neither places orders.'),
    accounts: z.boolean().describe('Also read the local exchange accounts: list, balances, orders, positions. Never their keys.'),
    ttl_s: z.number().int().min(3600).max(MAX_TTL_S).describe("Life of a session's token, in seconds."),
  })
  .meta({ id: 'AgentPolicy', description: "The owner's rules for agent sessions. GET and PUT /api/v1/policy; kept in agent/policy.json." });
export type Policy = z.infer<typeof policySchema>;

export const sessionSchema = z
  .object({
    id: z.string(),
    preset: presetIdSchema,
    created_ts_us: tsUs,
    alive: z.boolean().describe('The CLI still runs. A finished session keeps its screen until its place is needed.'),
    exit_code: z.number().int().nullable(),
    viewers: z.number().int().describe('1 while a page shows the session.'),
    access: z.enum(['read', 'write']),
    accounts: z.boolean(),
    token_expires_ts_us: tsUs,
    connected: z
      .boolean()
      .nullable()
      .describe("Whether the terminal server still takes the session's token. False after the server restarted or the token ended: start a new session. Null: finished, or the server does not answer."),
  })
  .meta({ id: 'AgentSession' });
export type SessionView = z.infer<typeof sessionSchema>;

export const statusSchema = z
  .object({
    version: z.string(),
    presets: z.array(z.object({ id: presetIdSchema, label: z.string(), available: z.boolean().describe('The CLI is installed.'), enabled: z.boolean().describe('The policy allows it.') })),
    policy: policySchema,
    max_sessions: z.number().int(),
    sessions: z.array(sessionSchema),
  })
  .meta({ id: 'AgentStatus', description: 'GET /api/v1/status.' });
export type Status = z.infer<typeof statusSchema>;

export const startSessionSchema = z
  .strictObject({ preset: presetIdSchema.default('claude') })
  .meta({ id: 'AgentSessionStart', description: 'Input of POST /api/v1/sessions and POST /api/v1/sessions/ensure.' });

export const startedSessionSchema = z
  .object({ session: sessionSchema, created: z.boolean().describe('False when ensure found a live session.') })
  .meta({ id: 'AgentSessionStarted' });

export const ticketSchema = z
  .object({ ticket: z.string(), expires_ts_us: tsUs })
  .meta({ id: 'AgentTicket', description: 'Answer of POST /api/v1/sessions/:id/tickets: opens the terminal WebSocket once, within 30 seconds.' });

/** Text frames of the terminal WebSocket; the terminal's own bytes are binary frames, both ways. */
export const clientFrameSchema = z
  .discriminatedUnion('op', [
    z.object({ op: z.literal('auth'), ticket: z.string() }).describe('First frame, within 2 seconds.'),
    z.object({ op: z.literal('resize'), cols: z.number(), rows: z.number() }),
    z.object({ op: z.literal('input'), data: z.string() }),
  ])
  .meta({ id: 'AgentTerminalClientFrame' });
export const serverFrameSchema = z
  .discriminatedUnion('op', [
    z.object({ op: z.literal('ready'), session_id: z.string(), preset: presetIdSchema, alive: z.boolean(), exit_code: z.number().int().nullable() }).describe('Sent after the replay of the screen.'),
    z.object({ op: z.literal('exit'), code: z.number().int() }),
  ])
  .meta({ id: 'AgentTerminalServerFrame' });
export type ServerFrame = z.infer<typeof serverFrameSchema>;

/** Close codes of the terminal WebSocket. */
export const CLOSE = { AUTH: 4401, GONE: 4404, SLOW: 4408, REPLACED: 4409 } as const;

export const ERROR_CODES = [
  'BAD_HOST', 'BAD_ORIGIN', 'UNAUTHORIZED', 'NOT_FOUND', 'BAD_INPUT', 'TOO_LARGE',
  'TOO_MANY_SESSIONS', 'PRESET_UNAVAILABLE', 'PRESET_DISABLED', 'TERMINAL_UNREACHABLE', 'LAUNCH_FAILED', 'INTERNAL',
] as const;
export const errorSchema = z
  .object({ error: z.object({ code: z.enum(ERROR_CODES), message: z.string() }) })
  .meta({ id: 'AgentError', description: 'Every refusal has this shape.' });
export type ErrorCode = (typeof ERROR_CODES)[number];

export const SCHEMAS = {
  policy: policySchema,
  status: statusSchema,
  'session-start': startSessionSchema,
  'session-started': startedSessionSchema,
  ticket: ticketSchema,
  'terminal-client-frame': clientFrameSchema,
  'terminal-server-frame': serverFrameSchema,
  error: errorSchema,
} as const;
