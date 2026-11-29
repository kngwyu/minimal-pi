import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey, type Component } from "@earendil-works/pi-tui";

/**
 * Ask for a secret without echoing it.
 *
 * `ctx.ui.input()` echoes keystrokes, so TUI sessions get a dedicated masked
 * dialog. Other modes fall back to the host input dialog.
 */
export async function promptSecret(
	ctx: ExtensionContext,
	title: string,
	hint: string,
): Promise<string | undefined> {
	if (ctx.mode !== "tui") {
		return ctx.ui.input(title, hint);
	}

	return ctx.ui.custom<string | undefined>((tui, theme, _keybindings, done) => {
		let value = "";
		let error: string | undefined;

		const component: Component & { dispose?(): void } = {
			render(_width: number): readonly string[] {
				const lines = [
					theme.fg("accent", theme.bold(title)),
					theme.fg("dim", hint),
					"",
					`> ${"*".repeat(value.length)}`,
					"",
					error ? theme.fg("warning", error) : theme.fg("dim", "Enter to confirm, Esc to cancel"),
				];
				return lines;
			},
			invalidate(): void {
				// Nothing cached.
			},
			handleInput(data: string): void {
				if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c"))) {
					done(undefined);
					return;
				}

				if (matchesKey(data, Key.enter)) {
					if (value.length === 0) {
						error = "Enter a passphrase.";
						tui.requestRender();
						return;
					}
					done(value);
					return;
				}

				if (matchesKey(data, Key.backspace)) {
					value = value.slice(0, -1);
					error = undefined;
					tui.requestRender();
					return;
				}

				const printable = data.replace(/[\u0000-\u001f\u007f]/g, "");
				if (!printable) return;
				value += printable;
				error = undefined;
				tui.requestRender();
			},
		};

		return component;
	});
}
