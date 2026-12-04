# Changelog

## 0.2.0

- The environment root is now a uv project: `/uv-env` seeds `pyproject.toml` and creates `.venv` with `uv sync` instead of `uv venv`.
- The injected `<uv_env>` prompt asks the model to declare dependencies in `pyproject.toml` with `uv add <pkg>` and local libraries with `uv add --editable libs/<name>`, and not to install into `.venv` directly.
- `/uv-env sync` now runs `uv sync` at the root, making `.venv` match `pyproject.toml`, including removing undeclared packages, instead of installing each `libs/*` directory.
- `/uv-env status` reports the project file, and an existing `pyproject.toml` is never overwritten.
- The injected `<uv_env>` prompt now also asks for reusable scripts: inputs as parameters or argparse options, logic in a function, and default outputs under `artifacts/`.

## 0.1.0 - 2026-11-30

- Added `pi-minimal-uv-env`, which manages one shared uv virtual environment for Python scripts and local packages.
- Added the `/uv-env` command to create the environment, with `/uv-env status`, `/uv-env set <path>`, and `/uv-env sync`.
- The first `/uv-env` confirms the default directory before creating it, and offers an input dialog when the default is declined. Non-interactive sessions use the default without asking.
- Added `<config-dir>/pi-minimal-uv-env-dir` as the default root with `scripts/`, `libs/`, `artifacts/`, `CONTENTS.md`, and a generated `.gitignore`.
- `/uv-env` initializes the root as a git repository with `git init -b main` when one is missing, and appends missing ignore entries without rewriting user lines.
- Added `artifacts/` for images and other generated output, gitignored.
- Seeds `CONTENTS.md` for one line per script or library; the injected prompt asks the model to keep it current and commit every change under the root.
- Injects a short `<uv_env>` system-prompt section while the environment is ready, naming the root, interpreter, `uv pip install` forms, artifact directory, and the `CONTENTS.md`/commit rule.
- The environment is not created implicitly. When it is missing, the session warns once and points at `/uv-env` instead of prompting.
- Added `/uv-env load [path]` to adopt an existing environment directory, such as a manually cloned `pi-minimal-uv-env-dir`. It adds only missing scaffold files, recreates the gitignored `.venv`, and persists the root; existing content is left untouched.
- When the root directory exists but has no virtual environment, the session warning now says so and points at `/uv-env load`; `/uv-env status` and `/uv-env set` give the same hint.
