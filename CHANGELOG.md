# Changelog

All notable changes to this project are documented in this file.

The format follows Keep a Changelog and versions follow Semantic Versioning.

## [Unreleased]

## [0.2.0] - 2026-12-22

For the agent column of Profitmaker 3.62.0 (suenot/profitmaker#310).

### Added
- **The dates on the chart.** The line Claude Code gets with each prompt names the span of candles the owner sees (`chart 1h showing 2026-12-10 05:00 to 2026-12-18 12:00 UTC`), so "this drop" can be found without a question.

### Changed
- The README says where the session shows: the column in the terminal page, which needs Profitmaker 3.62.0.

## [0.1.0] - 2026-12-22

First version. Needs a local install of Profitmaker 3.60.0 or newer (suenot/profitmaker#309).

### Added
- **Agent sessions.** Runs the owner's own Claude Code or Codex in a terminal on this computer, up to four at once, on their own subscription. A session outlives the page: closing the tab leaves it running, and opening the page again shows the same screen.
- **An agent proposes, the owner places.** Each session gets its own token from the terminal server. It reads the market and the terminal, changes dashboards and widgets, and proposes orders; no agent token can place one.
- **What is on screen.** With each prompt Claude Code gets one line with the active dashboard, widget and instrument, so "this chart" means the chart the owner sees.
- **Owner's rules** in `agent/policy.json`: which agents may start, reading only or also proposing, exchange accounts visible or not, and how long a session's token lives. Exchange accounts are closed and Codex is off until the owner turns them on.
- **Closed files.** Claude Code runs without a shell, subagents or publishing tools. On macOS the agent process and everything it starts cannot read the terminal's keys, tokens, database or logs.
- An installer for macOS (`deploy/local/install.sh`) that runs the host as a launchd agent.
