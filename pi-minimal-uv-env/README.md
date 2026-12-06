# pi-minimal-uv-env-dir

Shared Python virtual env for pi managed by uv.

## Usage

### initialize

Run `/uv-env init`. It will create `~/.pi/pi-minimal-uv-env-dir`. That directory is used for Python scripting from the next time.

### load

On a new machine, git clone your `~/.pi/pi-minimal-uv-env-dir` repo first. Then `/uv-env load` to make uv-managed `.venv` there.
