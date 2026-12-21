# Install on your Mac

```bash
bash deploy/local/install.sh
```

Install the terminal first: [Profitmaker, local install](https://github.com/suenot/profitmaker/blob/master/deploy/local/README.md). The host uses the same home folder.

- `--dry-run` shows the steps without changing anything.
- `--no-launchd` installs without starting the service; start it with `run-agent.sh`.
- `--port N` picks the port (default 8772).
- `PROFITMAKER_HOME=/path` picks another home, the same one the terminal uses.

What it leaves in `~/.profitmaker`:

- `agent/app`: a copy of the committed checkout (`git archive HEAD`) with its dependencies, so editing the checkout never changes the running host;
- `agent/policy.json`: your rules, written when you change them;
- `agent/work`: the working folder of every session;
- `agent/sessions` and `agent/host.json`: files of the running host, removed when it stops;
- `logs/agent.log`.

Check it:

```bash
curl http://127.0.0.1:8772/healthz
```

Stop and remove it:

```bash
launchctl bootout gui/$(id -u)/com.suenot.profitmaker-agent
rm ~/Library/LaunchAgents/com.suenot.profitmaker-agent.plist
rm -r ~/.profitmaker/agent/app
```

On Linux the installer skips launchd: start `deploy/local/run-agent.sh` with your own service manager.
