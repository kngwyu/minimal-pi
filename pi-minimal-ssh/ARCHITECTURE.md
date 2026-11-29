# Architecture

`pi-minimal-ssh` lets a local pi session work on a remote machine over SSH. When a remote is active, the built-in `read`, `write`, `edit`, and `bash` tools, plus user `!command` bash, execute on the remote host. pi itself does not need to be installed there.

## Command instead of skill

A pi skill only adds instructions to the model's context. It cannot reroute tool execution. This extension therefore overrides the operations behind the built-in tools, following pi's SSH extension example. The model keeps using the normal tool names and schemas, so every file path and command is remote without prompt parsing.

## Files

- `src/index.ts`: `/ssh` command, `--ssh` flag, tool wrappers, events, and session state.
- `src/agent.ts`: ssh-agent inspection, private agent startup, and `ssh-add` with a private askpass helper.
- `src/prompt.ts`: masked passphrase dialog.
- `src/config.ts`: saved remotes and per-host notes at `<agent-dir>/pi-minimal-ssh.json`.
- `src/ssh-config.ts`: `~/.ssh/config` discovery, effective-config resolution, and control-settings prompts.
- `src/paths.ts`: local-to-remote path mapping.
- `src/ssh.ts`: SSH process execution and remote tool operations.

## Authentication

SSH children never prompt on the terminal. Every `ssh` and `ssh-add` process is spawned in its own session (`detached`), so it has no controlling terminal and cannot draw over pi's TUI, and `SSH_ASKPASS_REQUIRE=force` is set so prompts go through a helper instead.

Before each connection `/ssh` prepares the agent:

1. `ssh-add -l` reports an agent with identities: connect as-is.
2. Agent reachable but empty: for each identity file from `ssh -G`, first try `ssh-add` with a deny askpass. An unencrypted key is added silently. A key that needs unlocking produces a masked passphrase dialog (`src/prompt.ts`), and the passphrase reaches `ssh-add` through a one-shot `SSH_ASKPASS` script in a `0700` temp directory that is deleted immediately afterwards.
3. No agent: start a private `ssh-agent` under `<agent-dir>/ssh-agent/` for the session, then follow step 2. It is stopped on `session_shutdown`.

The one-shot askpass matters: on a wrong passphrase, `ssh-add` retries, and a helper that keeps returning the same wrong answer leaves it spinning indefinitely. Failing the second request makes it stop in about 150 ms instead of hanging.

`/ssh agent` prints the socket, whether an agent is reachable, the loaded identities, and whether the agent belongs to this session.

## Error reporting

Connection failures go through `showConnectionError`, which both notifies and writes a panel below the editor, because notifications are transient and the reason is easy to miss while the prompt redraws. The panel clears on the next successful connection and on `/ssh off`. Known failures get an added hint: banner-exchange timeouts point at `ConnectTimeout` and `ProxyCommand`, `Permission denied` points at `/ssh agent`, and host-key failures point at a one-off terminal connection.

OpenSSH stderr chatter (post-quantum warnings, missing xauth data) is filtered out so the reported line is the actual error.


## Tool routing

At registration time the extension builds the local tool definitions with `createReadTool`, `createWriteTool`, `createEditTool`, and `createBashTool`, then registers wrappers with the same names, descriptions, and schemas. Each wrapper checks the active remote:

- No remote: run a fresh local tool with the current session working directory.
- Active remote: build the same tool with remote operations and run it.

The bash wrapper routes model commands. The `user_bash` event routes commands typed by the user with `!` or `!!`.

## Notes per host

A memo is free-form text stored per machine, for things the model cannot guess: how containers are started on a supercomputer, which module has to be loaded, which queue to submit to. It is edited with `/ssh memo` (or `/ssh memo <host>` while disconnected) in pi's editor.

```text
<agent-dir>/pi-minimal-ssh.json
{
  "remotes": [],
  "memos": {
    "login.oist.jp": "Run containers with apptainer exec --nv image.sif <cmd>"
  }
}
```

Memos are keyed by the resolved host name from `ssh -G`, not by the alias, so `saion` and `saion-batch` share one note and so do `oist` and `oist-batch`. The key is stored on the active remote at connect time.

The note is appended to the system prompt only while that host is active:

```text
<remote-notes>
Run containers with apptainer exec --nv image.sif <cmd>
</remote-notes>
```

That is the whole injection: no preamble, no restated caveats, and nothing at all when the host has no note, in line with the repository's prompt-size rule.

## Saved remotes

Remote state is stored in:

```text
<agent-dir>/pi-minimal-ssh.json
```

```json
{
  "remotes": [
    {
      "name": "dev",
      "host": "user@example.com",
      "remoteCwd": "/srv/project"
    }
  ],
  "defaultRemote": "dev"
}
```

`remoteCwd` is optional. Without it, the extension asks the remote for `pwd` when connecting. `defaultRemote` only moves an entry to the front of the interactive picker; it never triggers an implicit connection. The explicit launch-time path is `--ssh <name|user@host[:path]>`.

## Path mapping

Tool operations receive absolute local paths. `createPathMapper(localCwd, remoteCwd)` normalizes both roots and maps a path exactly at or below `localCwd` to the same relative location under `remoteCwd`. Paths outside `localCwd` are treated as absolute remote paths and passed through. Prefix matching is directory-aware, so `/home/user/proj` does not corrupt `/home/user/proj2`.

## OpenSSH config hosts

Hosts declared in `~/.ssh/config` are first-class targets. `/ssh <host>`, `--ssh <host>`, the interactive picker, and `/ssh` argument completion all accept a `Host` alias, and OpenSSH resolves `HostName`, `User`, `Port`, `IdentityFile`, `ProxyJump`, and the rest itself because the extension always executes `ssh <host> <command>`.

`src/ssh-config.ts` parses the config for discovery:

- `Host` lines are collected across the main file and every `Include`, including globbed includes such as `Include config.d/*`. Relative includes resolve against `~/.ssh`, as OpenSSH does. Recursion is depth-limited and file-deduplicated.
- Only literal `Host` names are collected. Wildcard entries such as `Host *` or `Host *.example.com` and negated patterns (`!name`) are skipped: a wildcard names a set of servers, so it is neither offered as a pickable host nor treated as a declaration of one specific host.

Saved remotes keep precedence over config hosts with the same name, and a config host already saved as a named remote is not listed twice.

## Batch-safe access points

`ssh -G` also reports options that are harmless for an interactive login but hostile to repeated non-interactive calls. `describeBatchIssues` collects `ForwardX11`, `LocalForward`, `RequestTTY yes|force`, `RemoteCommand`, and a non-default `SessionType`. A `LocalForward` that cannot bind aborts a `ProxyCommand` hop, and X11 forwarding over `-W` has the same effect, which is why a host can work in a terminal and fail from here.

When the target is a named `~/.ssh/config` host with such options, `/ssh` asks once per session with three choices:

- **Create `<name>-batch` without them** — appends a new `Host` block built from the resolved settings (`HostName`, `User`, `Port`, `ProxyJump`/`ProxyCommand`, `ConnectTimeout`, existing `IdentityFile`s) plus `ControlMaster`, and connects through it. The name is de-duplicated against existing `Host` entries. `ProxyCommand` is copied verbatim; rewriting somebody's hop is not this extension's job.
- **Use another host** — asks for a different name, for people who already maintain a batch alias.
- **Connect anyway** — remembered for the session, so the prompt does not repeat.

No dialog appears without an interactive UI, for an ad-hoc host that is not declared in the config, or for a host with no issues.

## Multiplexing negotiation

The extension does not blindly inject ControlMaster options. Before connecting it runs `ssh -G <host>` without its own options, so the answer reflects the user's configuration:

- `controlmaster` set to something other than `false`/`no` **and** a usable `controlpath` (not `none`): multiplexing is already configured. `src/index.ts` uses it as-is and passes no ControlMaster options.
- Host not declared in `~/.ssh/config`: command-line multiplexing is used, as in 0.1.0. Random ad-hoc hosts are not given config entries.
- Host declared in `~/.ssh/config` without multiplexing: the user is asked, in an interactive session, whether to append a block to `~/.ssh/config`. Declining is remembered for the session and command-line multiplexing is used instead. There is no prompt when no dialog UI is available, for example in print mode.

On approval the extension appends, creates `~/.ssh` and `~/.ssh/cm` with mode `0700`, and writes with mode `0600` when the file does not exist:

```text
# Added by pi-minimal-ssh
Host <name>
    ControlMaster auto
    ControlPath ~/.ssh/cm/%C
    ControlPersist 120
```

`%C` is OpenSSH's short connection hash, so the path stays under the Unix socket length limit. The existing file is never rewritten or reordered; only an appended block is added. `ssh -G` is then re-read to confirm the setting took effect, because OpenSSH keeps the first value it sees and an earlier `ControlMaster no` would win. If multiplexing is still disabled, the extension falls back to command-line options and says so.

The directory of a resolved control path is created only when it lives under `~/.ssh`.

## SSH connections

Each tool call spawns an `ssh` process and waits for it. The extension does not keep a long-lived SSH child process; that would only add supervision and lifecycle complexity.

Instead, SSH connection multiplexing provides reuse. When the host does not manage it (see above), the extension passes:

```text
-o BatchMode=yes
-o ControlMaster=auto
-o ControlPath=<agent-dir>/ssh-control/<host-key>.sock
-o ControlPersist=120
```

`ConnectTimeout` is deliberately **not** passed. A command-line `ConnectTimeout` overrides a per-host value, and a hop through `ProxyCommand` needs the larger value the user configured; forcing a small one produces "connection timed out during banner exchange". The effective value from `ssh -G` is used only for the extension's own watchdog timers, with 15 seconds of slack and a 30-second floor.

The first call opens an authenticated connection. Later calls reuse it through the control socket for roughly two minutes after the last one, which keeps repeated small tool calls fast while the extension itself remains stateless. Socket names include a hash of the host to avoid collisions, and the directory is created with mode `0700`.

## Cancellation

Esc (`app.interrupt`) aborts the run, which aborts the tool signal. Two details matter:

- The ops settle **immediately** on abort or timeout. They do not wait for the child's `close` event, because `close` fires only when every stdio pipe is closed, and a `ProxyCommand` helper or a `ControlPersist` master can hold those pipes long after the ssh client exits. Waiting for it made cancellation feel dead: an aborted call took 20 seconds to report.
- Termination kills the child's **process group** (`process.kill(-pid)`, SIGKILL), not just the client. Spawning detached makes the child a session leader, so this also reaches the `ssh` helpers a `ProxyCommand` starts. On macOS the group is stopped first, as pi's own shell tooling does.

Normal completion waits on `exit` rather than `close`, then allows 200 ms of pipe idle for trailing output. The grace is armed only **after** exit: arming it on the first byte of output would cut a command short whenever ssh printed a warning early in the handshake.

## Events

- `session_start`: records the session working directory. A non-empty `--ssh` value connects automatically; it only skips dialogs when no interactive UI is available.
- `user_bash`: provides remote bash operations while a remote is active.
- `before_agent_start`: replaces the system prompt's working-directory text with the remote directory and host. If no known prompt shape matches, it appends an `<ssh>` note instead.
- `session_shutdown`: clears the status indicator and error panel, and stops an agent this session started. Control sockets are managed by SSH itself.

## Non-goals

- A long-lived, extension-managed SSH process.
- Password authentication to the server. `BatchMode=yes` is kept, so publickey and agent authentication are required.
- Password or passphrase prompts on the terminal. Secrets are collected by pi's UI and handed to `ssh-add` through askpass.
- Rewriting existing `~/.ssh/config` content. Only a new block is appended, and only after explicit confirmation.
- `host:port` specs. `:` separates the remote path, so use a `Host` alias or `Port` in the ssh config.
- Routing optional tools such as `ls`, `find`, and `grep`. Only pi's default `read`, `write`, `edit`, and `bash` tools are overridden.
- Port forwarding, SFTP, or file synchronization.
- Editing the human-maintained `README.md`.
