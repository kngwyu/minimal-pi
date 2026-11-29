# Project Rules

Rules for AI agents working in this repository.

## 1. Human and AI content stay separate

- Every `README.md` is written by the human maintainer. Never create, edit, overwrite, or delete a `README.md`. This applies to package READMEs too.
- If documentation is needed, put it in another file (`AGENTS.md`, `CHANGELOG.md`, `docs/`, source comments) or ask the maintainer to update the README.
- Human-written prose must not be rewritten or reformatted by an agent.
- Other files may be edited or generated normally.

## 2. Repository layout

- Every pi package lives directly under the repository root (for example `pi-minimal-foo/`), not nested inside `packages/`.
- Package directory names must start with `pi-minimal-`, and the `name` in `package.json` must match.
- Each package uses the standard pi extension layout:

  ```text
  pi-minimal-foo/
  ├── README.md        # human-written, do not edit
  ├── package.json
  └── src/
      └── ...
  ```

- Declare extension entry points through the `pi` key in `package.json` (for example `"pi": { "extensions": ["./src/index.ts"] }`).
- Packages are independent. Do not rely on another package resolving this package's undeclared dependencies.

## 3. Working log

Keep the working log in each package up to date as part of every change:

- `ARCHITECTURE.md`: update whenever structure, design, responsibilities, or data flow change.
- `CHANGELOG.md`: add an entry for every user-visible change, under the package version heading.

Both files are maintained by agents. Do not treat them as read-only.

## 4. Coding standards

Generally follow the pi repository standards (`https://github.com/earendil-works/pi/blob/main/AGENTS.md`), including:

- TypeScript ESM (`"type": "module"`), tabs for indentation, double quotes, semicolons, trailing commas.
- No `any` unless unavoidable. Prefer tagged unions and explicit types.
- Top-level imports only; no dynamic `await import()` or inline dynamic type imports.
- Use erasable TypeScript syntax only (no `enum`, `namespace`, parameter properties, or `import =`).
- Pi host packages (`@earendil-works/pi-ai`, `@earendil-works/pi-agent-core`, `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, `typebox`) belong in `peerDependencies` with `"*"`, never in `dependencies`.
- Pin direct dependency versions exactly.
- Keep packages small and single-purpose, in line with this repository's minimalist style.
- After code changes, run the package's `check` / type-check / test scripts if they exist and fix all errors and warnings.

## 5. Dependencies

- Keep external dependencies to a minimum. Prefer Node.js built-ins and the pi host packages already supplied at runtime.
- Ask the maintainer before installing any external dependency, including runtime dependencies, dev dependencies, and command-line tools.
- Do not add a dependency just because it is convenient; explain why the built-in or existing option is insufficient.

## 6. Package author and license

- Use `Yuji Kanagawa` as the author in every package's `package.json`.
- Use the Apache 2.0 license (`Apache-2.0`) by default for every package.
- Add the same author and license metadata when creating a new package.

## 7. Simple prompts

Prompts an extension injects for the model must stay as short as they can be. Injected text is paid for on every turn it remains in context, and it competes with the user's own content.

- Say each instruction once. Do not restate the same requirement in a preamble, the system prompt, and a tool description.
- Include the task, the constraints that are not obvious, and the expected result. Leave out role-play framing, motivational prose, and examples that the tool schema already conveys.
- Prefer one sentence or a short tagged block over multi-paragraph scaffolding.
- Keep rarely needed detail in a tool description or a skill that loads on demand, not in text pushed every turn.
- When a prompt grows, cut it back instead of adding another layer.

## Git

- Never commit unless the maintainer asks.
- Stage explicit paths only (`git add <path>`), never `git add -A` or `git add .`.
- Never use destructive commands such as `git reset --hard`, `git checkout .`, `git clean -fd`, or `git stash` in this repository.
