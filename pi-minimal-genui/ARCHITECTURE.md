# Architecture

`pi-minimal-genui` renders a small JSON tree as a terminal form and returns the user's answers to the model. Interactive fields are flat: top-level display parts and single-line interactive fields appear in one scrollable column, followed by a Submit field. Display-only `box` parts can nest display parts.

## Data flow

1. The model calls the `genui` tool with `{ title?, scroll?, parts[] }`, or the user runs `/genui` for a fixed demo tree.
2. `validateRoot` walks the tree recursively. It rejects empty `parts`, duplicate interactive `id`s, empty display values, empty field labels, invalid chart data, interactive fields inside a box, and box nesting deeper than 8 levels.
3. `openGenUi` guards `ctx.mode === "tui"` and opens `ctx.ui.custom()`.
4. The custom component builds a `VStack`, wraps it in a `ScrollView` subclass, and owns keyboard focus while the form is visible.
5. Submit collects `Record<string, string | boolean>`. Required inputs are checked first; an invalid submit shows a warning and keeps the form open.
6. The tool result returns `key: value` lines to the model and the same values in `details`.

## Parts

| Part | Props | pi-tui component |
|---|---|---|
| `text` | `value`, `tone?`, `bold?` | `Text` styled through the theme |
| `markdown` | `value` | `Markdown` with `getMarkdownTheme()` |
| `code` | `value`, `language?` | `highlightCode()` lines in `Text` |
| `divider` | `label?` | themed `─` rule with a centered label |
| `spacer` | `lines?` | `Spacer` |
| `chart` | `kind: "bar"`, `items[{ label, value, tone? }]`, `title?`, `max?` | custom `BarChart` with partial-block horizontal bars |
| `box` | `title?`, `tone?`, `parts[]` of display parts | custom `BorderedBox` drawing a rounded border around child components |
| `input` | `id`, `label`, `placeholder?`, `required?`, `defaultValue?` | `Input` |
| `confirm` | `id`, `label`, `message?`, `defaultValue?` | inline yes/no `ConfirmField` |

Interactive values are only `string` and `boolean`. Display parts contribute no values.

## Display boxes and charts

`box` is display-only nesting: its `parts` use the display-part union and may contain another `box`, but never `input` or `confirm`. `BorderedBox` recursively builds child components and renders them at `width - 4` (two border columns plus one padding column on each side), wrapping each line with rounded corners and theme-colored border characters. It is an ordinary `Component` using `render(width)`, so it does not need layout nodes or nested scrolling.

`chart` currently supports only `kind: "bar"`, rendered as horizontal bars in a label/bar/value layout. Bars scale to `max` or to the largest item value, use eighth-block partial glyphs, and are colored by the item `tone`. The chart is a display-only `Component` and truncates to the available width.

## Focus and navigation

The form has one focus index: each interactive field in tree order, then the Submit pseudo-field.

- `tab` and `shift+tab` cycle through fields and Submit.
- `escape` cancels the form.
- `Input` uses its own `onSubmit` callback to advance focus.
- `ConfirmField` toggles with `space`, `left`, or `right`; `enter` advances.
- On Submit, `enter` or the injected `tui.select.confirm` binding submits.
- The wrapper sets `focused` on the active `Input` for IME cursor placement, and highlights the active confirm/submit row.

Scrolling keys are handled before field input, so they do not leak into text entry.

## Scrolling

The whole form is one `GenUiScrollView`, a subclass of `ScrollView`. When the host applies it as a scroll layout node (`viewportHeight > 0`), `ScrollView` owns clipping and the scrollbar.

The current custom-dialog host mounts the component inside a plain editor container, which renders children directly and does not apply nested layout nodes. The subclass detects `viewportHeight === 0` and uses a manual viewport instead:

- The viewport height is `terminal.rows - 4`, leaving room for the footer and status rows.
- Content is sliced from a local scroll offset. Changing focus reveals the active field, or Submit together with its warning and help lines.
- `scroll.scrollbar` is painted by the subclass as `"hidden"`, `"auto"`, or `"always"`; the default is `"auto"`.
- `pgup` / `pgdn` scroll by one viewport, keeping one line of context.
- `up` / `down` scroll by one line.
- The component sets `capturesViewportInput`, so viewport keys reach the form instead of the transcript.

Both fullscreen and regular TUI use the same fallback whenever the host does not apply the layout node.

## Mode behavior

`ctx.ui.custom()` is terminal-only. Outside `"tui"` mode the tool returns an `isError` result and the `/genui` command reports that interactive mode is required. No fallback rendering is attempted.

## Files

- `src/schema.ts`: tagged unions, recursive TypeBox schemas, validation.
- `src/ui.ts`: display components, field wrappers, form navigation, scrolling, result formatting.
- `src/index.ts`: tool registration, renderers, and the `/genui` demo command.

## Non-goals

- `select`, `multiselect`, embedded `editor` / `textarea`, `image`, interactive nesting inside boxes, nested scroll, explicit `button`, and non-bar charts.
- RPC, JSON, and print fallback rendering.
- External runtime dependencies beyond the pi host packages and `typebox`.
