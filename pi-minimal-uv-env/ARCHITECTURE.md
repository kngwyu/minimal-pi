# Architecture

`pi-minimal-uv-env` keeps one uv virtual environment that pi reuses for Python work, so scripts and local packages accumulate in a predictable place instead of being scattered across project directories.

The extension never routes tools. It only prepares the environment, exposes `/uv-env`, and injects a short `<uv_env>` section into the system prompt while the environment is ready.

## Directory layout

The default root is `<config-dir>/pi-minimal-uv-env-dir`, which is normally:

```text
~/.pi/pi-minimal-uv-env-dir/
├── .git/             # repository initialized by /uv-env
├── .venv/            # created by `uv venv`
├── .gitignore        # ignores .venv/, __pycache__/, *.pyc, artifacts/
├── CONTENTS.md       # one line per script or library
├── artifacts/        # images and other generated output, gitignored
├── libs/             # importable packages, one directory per package
│   └── <name>/
│       └── pyproject.toml
└── scripts/          # standalone scripts
```

`libs/` and `scripts/` are equal citizens: scripts are expected to be the common case, and libraries exist for code that several scripts should import. A library is anything under `libs/<name>/` with a `pyproject.toml`; `/uv-env sync` installs each of them editable into `.venv`.

The root is derived from `getAgentDir()` rather than hard-coded, so it follows `PI_CODING_AGENT_DIR` and rebranded config directories.

## Files

- `src/index.ts`: command, session state, status line, prompt injection.
- `src/config.ts`: `<agent-dir>/pi-minimal-uv-env.json` and path normalization.
- `src/env.ts`: layout detection, scaffold (`scripts/`, `libs/`, `artifacts/`, `.gitignore`, `CONTENTS.md`), `uv` execution, git initialization, venv creation, library sync, prompt text.

## Configuration

```text
<agent-dir>/pi-minimal-uv-env.json
{
  "dir": "/home/user/.pi/pi-minimal-uv-env-dir"
}
```

`dir` is optional; without it the default root is used. The file is written when the user runs `/uv-env` or `/uv-env set`. A leading `~` is expanded on read and write.

## First run

The environment is not created implicitly.

`session_start` only reads the config, checks whether the directory and `.venv`'s interpreter exist, and sets the footer status:

- ready: `uv-env` in the accent color, prompt injection on.
- directory exists without an interpreter (for example a clone, since `.venv/` is gitignored): `uv-env: not initialized` in the warning color, plus a notification telling the user to run `/uv-env load`, and noting the clone case when `.git` is present. Prompt injection stays off.
- no directory: the same warning status, plus a notification asking the user to run `/uv-env`.

`/uv-env` (or `/uv-env init`) then checks `uv --version`, creates `scripts/`, `libs/`, `artifacts/`, `.gitignore`, and a seed `CONTENTS.md`, runs `uv venv`, initializes a git repository when one is missing, and persists the resolved root. Running it on an existing environment is a no-op apart from adding missing scaffold files, ignore entries, and the repository.

The `.gitignore` updater only appends the entries it owns (`.venv/`, `__pycache__/`, `*.pyc`, `artifacts/`); lines the user added are kept as they are. If `git init` fails, initialization still finishes and the notification reports that the repository is missing.

When no directory is configured yet, initialization confirms the default root before creating it and offers an input dialog for another path if the user declines. Cancelling that dialog aborts without creating anything. Non-interactive sessions use the default root without asking.

## Loading an existing directory

`/uv-env load [path]` adopts a directory that already exists, most often a manually cloned `pi-minimal-uv-env-dir`. It never asks where to put the environment and never runs `git init`: the path argument, the configured root, or the default is used as is, and the directory must exist.

Loading adds only what is missing (the scaffold directories, ignore entries, and the `CONTENTS.md` header), recreates `.venv` with `uv venv` because the interpreter cannot be cloned, and persists the root. Files already in the directory are kept untouched. When the directory carries none of the expected markers (`scripts/`, `libs/`, `CONTENTS.md`, `.git`, `.gitignore`), an interactive session confirms the adoption first. Libraries that were cloned are not installed automatically; the notification points at `/uv-env sync`.

## Git repository and contents index

Initialization runs `git init -b main` at the root when `.git` is missing, so the environment has its own history independent of any project repository.

The extension seeds `CONTENTS.md` with a header but does not maintain it. The injected prompt asks the model to keep one line per script or package and to commit every change under the root with a short message. Commits are model-driven; the extension never commits on its own.

Generated output goes to `artifacts/`, which is listed in `.gitignore` so images and intermediate files never enter the history. Experiments that should be kept are moved into `scripts/` or `libs/` and committed.

## Commands

- `/uv-env`, `/uv-env init`: create the environment if missing. On the first run, confirms the default root or asks for another path.
- `/uv-env load [path]`: adopt an existing directory such as a fresh clone, add missing scaffold files, recreate `.venv`, and persist the root.
- `/uv-env status`: directory, interpreter, uv version, script names, library names.
- `/uv-env set <path>`: change the root and persist it, without creating anything. The next `/uv-env` creates the environment there.
- `/uv-env sync`: `uv pip install -e` for every `libs/*/pyproject.toml`.

## Prompt injection

While the environment is ready, `before_agent_start` sets one structured section:

```text
<uv_env>
Python work uses the uv environment at <root>. ...
</uv_env>
```

The section names the root, the script, library, and artifact directories, the interpreter to run, the `uv pip install` forms for dependencies and local packages, and the `CONTENTS.md` plus git-commit rule. It is removed when the environment is not ready. Nothing is injected on first run before the user creates the environment.

Using `systemPromptOptions.sections` rather than replacing the whole prompt lets pi patch only the changed section.

## Non-goals

- Installing uv itself.
- Creating the environment without an explicit `/uv-env` or `/uv-env load`.
- Project-local environments or one environment per script.
- Scaffolding library templates.
- Committing on the model's behalf. The prompt asks the model to commit; the extension only initializes the repository.
- Overriding pi tools or intercepting Python commands.
- Editing the human-maintained `README.md`.
