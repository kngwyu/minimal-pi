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

## Run the extension locally

```bash
pi -e ./pi-minimal-submodel
```

Starts pi with the package loaded from this checkout, without installing it. `/reload` picks up later changes.
