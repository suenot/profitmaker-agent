# profitmaker-agent

Runs your own Claude Code or Codex next to a local [Profitmaker](https://github.com/suenot/profitmaker) terminal. The agent sees what is on your screen, reads the market, arranges the terminal and proposes orders. It cannot place one: you confirm each proposal in the terminal.

It is a small server on 127.0.0.1. It finds the CLIs you already have and starts them in a terminal, on your own subscription. Nothing here calls a model or needs a model API key.

The agent column in the terminal page is being built in [suenot/profitmaker#310](https://github.com/suenot/profitmaker/issues/310). Until it ships, the host runs, but the page has nowhere to show a session.

## What an agent can do

| | |
|---|---|
| Read prices, candles, order books, trades, futures figures | yes |
| See the active dashboard, widget and instrument | yes |
| Change dashboards, widgets and groups | yes, unless access is `read` |
| Propose an order | yes, unless access is `read` |
| Read your exchange accounts: balances, orders, positions | only if you allow it |
| Place, change or cancel an order, move funds, set leverage | no |
| See exchange keys | no tool gives them, see [Limits](#limits) |

## Install

You need macOS, [Bun](https://bun.sh) 1.3.5 or newer, Claude Code or Codex already signed in, and Profitmaker 3.60.0 or newer [installed on this computer](https://github.com/suenot/profitmaker/blob/master/deploy/local/README.md).

```bash
git clone https://github.com/suenot/profitmaker-agent.git
cd profitmaker-agent
bash deploy/local/install.sh
```

The installer copies the committed code to `~/.profitmaker/agent/app` and starts the launchd agent `com.suenot.profitmaker-agent`. To update, run `git pull` and the installer again. Options and removal are in [deploy/local](deploy/local/README.md).

The first Claude Code session asks whether you trust its folder, `~/.profitmaker/agent/work`. The folder holds only `AGENTS.md`, which this host writes, and what the agent saves there. Choose yes to go on; the default answer ends the session.

## Your rules

`~/.profitmaker/agent/policy.json`, also `GET` and `PUT /api/v1/policy`:

```json
{ "presets": { "claude": true, "codex": false }, "access": "write", "accounts": false, "ttl_s": 43200 }
```

- `presets`: which agents may start.
- `access`: `read` looks at the market and the terminal; `write` also changes the terminal and proposes orders.
- `accounts`: whether agents read your local exchange accounts. What an agent reads goes to its model provider, so this starts as `false`.
- `ttl_s`: how long a session's token lives, from an hour to a week. After that, start a new session.

Changing `access` or `accounts` through the API ends the running sessions, and switching an agent off ends its sessions. A file edited by hand is read at the next start. If it is not valid, no agent starts until it is fixed.

## How a session is limited

- **Its own token.** The terminal server issues one token per session. It works for commands and `/mcp` only, never trades, and ends with the session.
- **Its own tools.** Claude Code starts with `--restricted`, a short list of tools (files of the working folder, web search, questions to you) and the terminal as its only configured MCP server. It has no shell, subagents, or tools that publish or send messages. Market reads, ordinary changes of the terminal and order proposals go without a question; it asks before it deletes something in the terminal or writes a file.
- **Closed files.** On macOS the CLI runs under a Seatbelt profile. In `~/.profitmaker` it reads only the host's code, its own session's files and the working folder, and writes only the working folder.
- **A clean environment.** The CLI gets `PATH`, locale, proxy settings and its own variables (`ANTHROPIC_*` and `CLAUDE_*`, or `OPENAI_*` and `CODEX_*`). Whatever else your shell exports stays out.
- **The page only.** The host listens on 127.0.0.1, checks `Host` and the exact `Origin`, and takes 15-minute tokens that the terminal server signs for the page. A terminal connection opens with a ticket that works once, for 30 seconds.

### Limits

- **`!command` in Claude Code runs a shell as you.** The agent cannot type it, you can. On macOS that shell cannot open `~/.profitmaker` either, but it reaches the rest of your disk and your keychain, and its output goes into the conversation.
- **The Seatbelt profile covers `~/.profitmaker` only.** Outside it, Claude Code's own rules keep the file tools in the working folder.
- **On Linux there is no such profile,** only the CLI's own rules.
- **Plugins you installed in Claude Code stay on.** Their tools ask you first.
- **Codex has not been tried live yet.** It has no single switch that removes its shell, so the host turns its features off one by one. It is off until you allow it in the policy.

## API

Requests need `Authorization: Bearer <dock token>`, which the page gets from the terminal server (`POST /api/v2/agent/dock`), and the page's `Origin`. JSON Schemas are in [docs/contracts/v1](docs/contracts/v1). Times are integer microseconds.

| Request | What it does |
|---|---|
| `GET /healthz` | Version and the number of live sessions; needs no token |
| `GET /api/v1/status` | Agents found, rules, sessions |
| `GET`, `PUT /api/v1/policy` | Your rules |
| `POST /api/v1/sessions` | Start a session: `{"preset": "claude"}` |
| `POST /api/v1/sessions/ensure` | The live session of that agent, or a new one |
| `DELETE /api/v1/sessions/:id` | End a session |
| `POST /api/v1/sessions/:id/tickets` | A ticket for the terminal WebSocket |
| `WS /api/v1/terminal` | First frame `{"op":"auth","ticket":"…"}`; then terminal bytes as binary frames both ways, and `resize` and `input` as text frames |

WebSocket close codes: 4401 no valid ticket, 4404 the session ended, 4408 the page reads too slowly, 4409 the session was opened in another page.

## Settings

| Variable | Default | |
|---|---|---|
| `PROFITMAKER_HOME` | `~/.profitmaker` | The terminal's folder; the host uses `agent/` in it |
| `PROFITMAKER_AGENT_PORT` | `8772` | The host's port |
| `PROFITMAKER_URL` | the installed terminal | `http` on this computer only |
| `PROFITMAKER_AGENT_ORIGINS` | the terminal's address | Exact page origins, separated by commas |

## Development

```bash
bun install
bun test
bun run typecheck
bun run contracts   # after a change in src/contract.ts
bun start           # needs a running local terminal
```

The tests use a stand-in CLI and a stand-in terminal server; they call no model and need no account.

## License

[MIT with Commons Clause](LICENSE), as Profitmaker itself.
