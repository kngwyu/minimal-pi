# Development Commands

## Install

```bash
npm install
```

Installs the workspace, the root dev dependencies, and the `@earendil-works/*` peer dependencies needed by `tsc`. Run it at the repository root.

## Type-check

```bash
npm run check
```

Runs `check` (TypeScript type-check) in every package that defines it.

## Test

```bash
npm test
```

Runs `test` in every package that defines it. Prints `No package defines "test".` when there are none.

## Type-check one package

```bash
npm run check --workspace pi-minimal-submodel
```

Runs the package's `check` script only. Use the package name, not the directory.

## Install the packages for your user

```bash
npm run pi:install
```

Installs every package in this checkout into your personal settings (`~/.pi/agent/settings.json`) with `pi install`, so they load in every project on this machine. Packages are installed by absolute path and loaded in place, so later edits take effect after a pi restart or `/reload`. The command is idempotent.

Install only some packages, preview the commands, or install into the current project instead:

```bash
npm run pi:install -- pi-minimal-ssh
npm run pi:install -- --dry-run
npm run pi:install -- --local
```

`--local` writes to `.pi/settings.json`, which pi only reads after project trust is granted.

## Run the extension locally

```bash
pi -e ./pi-minimal-submodel
```

Starts pi with the package loaded from this checkout, without installing it. `/reload` picks up later changes.
