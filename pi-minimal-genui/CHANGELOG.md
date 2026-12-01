# Changelog

## 0.1.0 - 2026-12-01

- Added `pi-minimal-genui`, a minimal generative-UI extension that renders a flat JSON tree as a terminal form.
- Added the `genui` tool with `text`, `markdown`, `code`, `divider`, `spacer`, `input`, and `confirm` parts.
- Added focus navigation with tab/shift+tab, input advance on enter, inline yes/no toggles, required-field validation, and escape to cancel.
- Added root-level scrolling with an optional scrollbar setting and PgUp/PgDn and arrow-key scrolling.
- Added the `/genui` command, which opens a demo form that exercises every part and a long scrolling layout.
- The tool returns submitted values as `key: value` lines and reports a clear error outside interactive TUI mode.
