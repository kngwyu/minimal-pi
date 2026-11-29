# Changelog

## 0.3.0 - 2026-11-29

- Stopped forcing `ConnectTimeout`. The hard-coded 10 seconds overrode per-host values, so hosts reached through a `ProxyCommand` failed with "connection timed out during banner exchange". The effective value now only sizes the extension's own watchdog.
- Added ssh-agent handling before connecting: reuse a loaded agent, otherwise `ssh-add` the host's keys, otherwise start a private agent for the session.
- Added a masked passphrase dialog. Prompts no longer reach the terminal, so they cannot collide with pi's TUI; `ssh` and `ssh-add` are spawned without a controlling terminal and secrets travel through a one-shot askpass helper.
- Added `/ssh agent` to show the agent socket, reachability, and loaded identities.
- Connection failures now appear in a panel below the editor that stays until the next successful connection or `/ssh off`, with hints for banner timeouts, `Permission denied`, unresolved hostnames, and untrusted host keys.
- Filtered OpenSSH warning chatter out of reported errors.
- Fixed cancellation being unresponsive in SSH mode. Aborted commands now settle immediately and kill the whole ssh process group, instead of waiting for stdio pipes held open by a `ProxyCommand` helper.
- Added per-host notes with `/ssh memo`, `/ssh memo show`, `/ssh memo clear`, and `/ssh memo <host>`. The note for the active host is appended to the system prompt as a single `<remote-notes>` block, and nothing is added when no note exists.
- Detects hosts whose config breaks non-interactive use (`ForwardX11`, `LocalForward`, `RequestTTY`, `RemoteCommand`, `SessionType`) and offers to create a batch-safe `<name>-batch` entry, switch to another host, or continue anyway.

## 0.2.0 - 2026-11-29

- Added discovery of hosts declared in `~/.ssh/config`, including globbed `Include` files. Config hosts appear in the `/ssh` picker, in argument completion, in `/ssh list`, and work with `/ssh <host>` and `--ssh <host>`.
- Added multiplexing negotiation: the extension reads the effective config with `ssh -G`, uses existing ControlMaster settings as-is, and asks before appending a ControlMaster block to `~/.ssh/config` when a config host does not enable multiplexing.
- Added `/ssh status` detail showing whether multiplexing comes from the ssh config or from command-line options.
- The status line now shows the resolved `user@hostname:port` when it differs from the configured host name.

## 0.1.0 - 2026-11-29

- Added the `/ssh` command to connect pi's tools to a remote SSH server.
- Routed the built-in `read`, `write`, `edit`, and `bash` tools over SSH while a remote is active.
- Added named remote configuration at `<agent-dir>/pi-minimal-ssh.json`, with `/ssh list`, `/ssh add`, and `/ssh remove`.
- Added the `--ssh <name|user@host[:path]>` flag for launch-time activation.
- Routed user `!command` bash execution over SSH.
- Added remote path mapping, including remote working-directory discovery with `pwd`.
- Rewrote the system prompt's working directory to describe the remote host and directory.
- Added SSH ControlMaster connection reuse with a per-host control socket.
