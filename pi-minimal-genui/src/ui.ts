import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getMarkdownTheme, highlightCode, type Theme } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	type Focusable,
	Input,
	Key,
	Markdown,
	matchesKey,
	ScrollView,
	Spacer,
	Text,
	truncateToWidth,
	VStack,
	visibleWidth,
} from "@earendil-works/pi-tui";
import type {
	GenUiBoxPart,
	GenUiChartPart,
	GenUiCodePart,
	GenUiConfirmPart,
	GenUiDividerPart,
	GenUiInputPart,
	GenUiMarkdownPart,
	GenUiPart,
	GenUiResult,
	GenUiRoot,
	GenUiSpacerPart,
	GenUiTextPart,
	GenUiTone,
	GenUiValues,
} from "./schema.ts";

interface GenUiField {
	id: string;
	kind: "input" | "confirm";
	component: Component;
	getValue(): string | boolean;
	isFilled(): boolean;
	setFocused(focused: boolean): void;
	handleInput(data: string): boolean;
}

function createTextPart(part: GenUiTextPart, theme: Theme): Component {
	const text = theme.style(part.value, { fg: part.tone, bold: part.bold });
	return new Text(text, 0, 0);
}

function createMarkdownPart(part: GenUiMarkdownPart): Component {
	return new Markdown(part.value, 0, 0, getMarkdownTheme());
}

function createCodePart(part: GenUiCodePart): Component {
	return new Text(highlightCode(part.value, part.language).join("\n"), 0, 0);
}

class Divider implements Component {
	private readonly theme: Theme;
	private readonly label: string | undefined;

	constructor(part: GenUiDividerPart, theme: Theme) {
		this.theme = theme;
		this.label = part.label && part.label.trim().length > 0 ? part.label.trim() : undefined;
	}

	invalidate(): void {}

	render(width: number): string[] {
		const fullWidth = Math.max(1, width);
		if (!this.label) {
			return [this.theme.fg("borderMuted", "─".repeat(fullWidth))];
		}

		const label = ` ${this.label} `;
		const labelWidth = visibleWidth(label);
		if (labelWidth >= fullWidth) {
			return [this.theme.fg("accent", truncateToWidth(label, fullWidth))];
		}

		const left = Math.floor((fullWidth - labelWidth) / 2);
		const right = fullWidth - labelWidth - left;
		return [
			this.theme.fg("borderMuted", "─".repeat(left)) +
				this.theme.fg("accent", label) +
				this.theme.fg("borderMuted", "─".repeat(right)),
		];
	}
}

function createDividerPart(part: GenUiDividerPart, theme: Theme): Component {
	return new Divider(part, theme);
}

const PARTIAL_BLOCKS = ["▏", "▎", "▍", "▌", "▋", "▊", "▉"];

function formatChartValue(value: number): string {
	if (Number.isInteger(value)) {
		return String(value);
	}
	return Number(value.toFixed(2)).toString();
}

class BarChart implements Component {
	private readonly part: GenUiChartPart;
	private readonly theme: Theme;

	constructor(part: GenUiChartPart, theme: Theme) {
		this.part = part;
		this.theme = theme;
	}

	invalidate(): void {}

	render(width: number): string[] {
		const safeWidth = Math.max(1, Math.floor(width));
		const lines: string[] = [];
		const title = this.part.title?.trim();
		if (title) {
			lines.push(this.theme.fg("accent", this.theme.bold(truncateToWidth(title, safeWidth))));
		}

		const valueTexts = this.part.items.map((item) => formatChartValue(item.value));
		if (safeWidth < 6) {
			for (let index = 0; index < this.part.items.length; index++) {
				const item = this.part.items[index];
				lines.push(truncateToWidth(`${item.label} ${valueTexts[index]}`, safeWidth));
			}
			return lines;
		}

		const valueWidth = Math.max(1, ...valueTexts.map((text) => visibleWidth(text)));
		const maxLabelWidth = Math.max(...this.part.items.map((item) => visibleWidth(item.label)));
		const labelWidth = Math.min(maxLabelWidth, Math.max(0, safeWidth - valueWidth - 3));
		const barWidth = Math.max(1, safeWidth - labelWidth - valueWidth - 2);
		const maxValue = Math.max(...this.part.items.map((item) => item.value));
		const scale = this.part.max ?? maxValue;
		const divisor = scale > 0 ? scale : 1;

		for (let index = 0; index < this.part.items.length; index++) {
			const item = this.part.items[index];
			const tone: GenUiTone = item.tone ?? "accent";
			const label = labelWidth > 0 ? truncateToWidth(item.label, labelWidth) : "";
			const labelPadding = " ".repeat(Math.max(0, labelWidth - visibleWidth(label)));
			const ratio = Math.min(1, Math.max(0, item.value / divisor));
			const totalEighths = Math.min(barWidth * 8, Math.max(0, Math.round(ratio * barWidth * 8)));
			const fullBlocks = Math.floor(totalEighths / 8);
			const remainder = totalEighths % 8;
			const partial =
				remainder > 0 && fullBlocks < barWidth ? PARTIAL_BLOCKS[remainder - 1] : "";
			const filled = "█".repeat(fullBlocks) + partial;
			const empty = " ".repeat(Math.max(0, barWidth - fullBlocks - (partial ? 1 : 0)));
			const valueText = valueTexts[index].padStart(valueWidth);
			const line =
				label +
				labelPadding +
				" " +
				(filled.length > 0 ? this.theme.fg(tone, filled) : "") +
				empty +
				" " +
				this.theme.fg(tone, valueText);
			lines.push(truncateToWidth(line, safeWidth));
		}

		return lines;
	}
}

function createChartPart(part: GenUiChartPart, theme: Theme): Component {
	return new BarChart(part, theme);
}

class BorderedBox implements Component {
	private readonly part: GenUiBoxPart;
	private readonly children: Component[];
	private readonly theme: Theme;

	constructor(part: GenUiBoxPart, theme: Theme) {
		this.part = part;
		this.theme = theme;
		this.children = part.parts.map((child) => createDisplayPart(child, theme));
	}

	invalidate(): void {
		for (const child of this.children) {
			child.invalidate();
		}
	}

	render(width: number): string[] {
		const safeWidth = Math.max(1, Math.floor(width));
		if (safeWidth < 5) {
			const lines: string[] = [];
			for (const child of this.children) {
				for (const line of child.render(safeWidth)) {
					lines.push(truncateToWidth(line, safeWidth));
				}
			}
			return lines;
		}

		const borderTone: GenUiTone = this.part.tone ?? "border";
		const paintBorder = (text: string) => this.theme.fg(borderTone, text);
		const innerWidth = safeWidth - 4;
		const title = this.part.title?.trim();
		let top: string;
		if (title && safeWidth >= 6) {
			const titleText = truncateToWidth(title, safeWidth - 5);
			const fill = Math.max(0, safeWidth - 5 - visibleWidth(titleText));
			top =
				paintBorder("╭─ ") +
				this.theme.fg("accent", this.theme.bold(titleText)) +
				paintBorder(` ${"─".repeat(fill)}╮`);
		} else {
			top = paintBorder(`╭${"─".repeat(safeWidth - 2)}╮`);
		}

		const body: string[] = [];
		for (const child of this.children) {
			for (const line of child.render(innerWidth)) {
				const truncated = truncateToWidth(line, innerWidth);
				const padding = " ".repeat(Math.max(0, innerWidth - visibleWidth(truncated)));
				body.push(paintBorder("│") + " " + truncated + padding + " " + paintBorder("│"));
			}
		}

		const bottom = paintBorder(`╰${"─".repeat(safeWidth - 2)}╯`);
		return [top, ...body, bottom];
	}
}

function createBoxPart(part: GenUiBoxPart, theme: Theme): Component {
	return new BorderedBox(part, theme);
}

function createSpacerPart(part: GenUiSpacerPart): Component {
	return new Spacer(Math.max(0, Math.floor(part.lines ?? 1)));
}

class ConfirmField implements Component, Focusable {
	focused = false;
	private value: boolean;
	private readonly part: GenUiConfirmPart;
	private readonly theme: Theme;

	constructor(part: GenUiConfirmPart, theme: Theme) {
		this.part = part;
		this.theme = theme;
		this.value = part.defaultValue ?? false;
	}

	getValue(): boolean {
		return this.value;
	}

	handleInput(data: string): boolean {
		if (matchesKey(data, Key.space) || matchesKey(data, Key.left) || matchesKey(data, Key.right)) {
			this.value = !this.value;
			return true;
		}
		return false;
	}

	invalidate(): void {}

	render(width: number): string[] {
		const prefix = this.focused ? this.theme.fg("accent", "> ") : "  ";
		const label = this.theme.fg(this.focused ? "accent" : "text", `${this.part.label}:`);
		const yes = this.theme.fg(this.value ? "accent" : "muted", this.value ? "[✓] Yes" : "[ ] Yes");
		const no = this.theme.fg(this.value ? "muted" : "accent", this.value ? "[ ] No" : "[✓] No");
		const lines = [truncateToWidth(`${prefix}${label}  ${yes}  ${no}`, Math.max(1, width))];
		if (this.part.message) {
			lines.push(truncateToWidth(`  ${this.theme.fg("muted", this.part.message)}`, Math.max(1, width)));
		}
		return lines;
	}
}

class SubmitField implements Component, Focusable {
	focused = false;
	private readonly theme: Theme;

	constructor(theme: Theme) {
		this.theme = theme;
	}

	invalidate(): void {}

	render(_width: number): string[] {
		const text = "[ Submit ]";
		return [this.focused ? this.theme.fg("accent", this.theme.bold(text)) : this.theme.fg("muted", text)];
	}
}

function createInputField(part: GenUiInputPart, advance: () => void): GenUiField {
	const input = new Input({ prompt: `${part.label}: `, placeholder: part.placeholder });
	if (part.defaultValue !== undefined) {
		input.setValue(part.defaultValue);
	}
	input.onSubmit = () => advance();

	return {
		id: part.id,
		kind: "input",
		component: input,
		getValue: () => input.getValue(),
		isFilled: () => input.getValue().trim().length > 0,
		setFocused: (focused) => {
			input.focused = focused;
		},
		handleInput: (data) => {
			input.handleInput(data);
			return true;
		},
	};
}

function createConfirmField(part: GenUiConfirmPart, theme: Theme): GenUiField {
	const confirm = new ConfirmField(part, theme);

	return {
		id: part.id,
		kind: "confirm",
		component: confirm,
		getValue: () => confirm.getValue(),
		isFilled: () => true,
		setFocused: (focused) => {
			confirm.focused = focused;
		},
		handleInput: (data) => confirm.handleInput(data),
	};
}

function createDisplayPart(part: GenUiPart, theme: Theme): Component {
	switch (part.type) {
		case "text":
			return createTextPart(part, theme);
		case "markdown":
			return createMarkdownPart(part);
		case "code":
			return createCodePart(part);
		case "divider":
			return createDividerPart(part, theme);
		case "spacer":
			return createSpacerPart(part);
		case "chart":
			return createChartPart(part, theme);
		case "box":
			return createBoxPart(part, theme);
		case "input":
		case "confirm":
			throw new Error("Interactive parts are created as fields");
	}
}

export async function openGenUi(root: GenUiRoot, ctx: ExtensionContext): Promise<GenUiResult> {
	if (ctx.mode !== "tui") {
		throw new Error("genui requires interactive TUI mode");
	}

	return ctx.ui.custom<GenUiResult>((tui, theme, keybindings, done) => {
		const fields: GenUiField[] = [];
		const labels = new Map<string, string>();
		const required = new Set<string>();
		const children: Component[] = [];
		let focusIndex = 0;
		let revealFocus = true;
		let manualTop = 0;
		let manualViewportHeight = 0;
		let manualContentHeight = 0;

		function clamp(value: number, min: number, max: number): number {
			return Math.max(min, Math.min(max, value));
		}

		function moveFocus(step: number): void {
			const total = fields.length + 1;
			focusIndex = (focusIndex + step + total) % total;
			applyFocus();
		}

		function applyFocus(): void {
			for (let index = 0; index < fields.length; index++) {
				fields[index].setFocused(index === focusIndex);
			}
			submitField.focused = focusIndex === fields.length;
			revealFocus = true;
			tui.requestRender();
		}

		function advanceFocus(): void {
			moveFocus(1);
		}

		function cancelForm(): void {
			done({ cancelled: true, values: {} });
		}

		function setWarning(message: string): void {
			warning.setText(theme.fg("warning", message));
			tui.requestRender();
		}

		function submitForm(): void {
			const missing = fields.filter((field) => required.has(field.id) && !field.isFilled());
			if (missing.length > 0) {
				const names = missing.map((field) => labels.get(field.id) ?? field.id).join(", ");
				setWarning(`Required: ${names}`);
				return;
			}

			const values: GenUiValues = {};
			for (const field of fields) {
				values[field.id] = field.getValue();
			}
			done({ cancelled: false, values });
		}

		if (root.title && root.title.trim().length > 0) {
			children.push(new Text(theme.fg("accent", theme.bold(root.title)), 0, 0));
			children.push(new Spacer(1));
		}

		for (const part of root.parts) {
			if (part.type === "input") {
				fields.push(createInputField(part, advanceFocus));
				labels.set(part.id, part.label);
				if (part.required) required.add(part.id);
				children.push(fields[fields.length - 1].component);
				continue;
			}
			if (part.type === "confirm") {
				fields.push(createConfirmField(part, theme));
				labels.set(part.id, part.label);
				children.push(fields[fields.length - 1].component);
				continue;
			}
			children.push(createDisplayPart(part, theme));
		}

		const submitField = new SubmitField(theme);
		const warning = new Text("", 0, 0);
		const help = new Text(
			theme.fg("dim", "Tab/Shift+Tab move · Enter submit · Esc cancel · PgUp/PgDn scroll"),
			0,
			0,
		);
		children.push(new Spacer(1));
		children.push(submitField);
		children.push(warning);
		children.push(new Spacer(1));
		children.push(help);

		const content = new VStack(children);
		const fieldIndexByComponent = new Map<Component, number>();
		for (let index = 0; index < fields.length; index++) {
			fieldIndexByComponent.set(fields[index].component, index);
		}
		const scrollbarMode = root.scroll?.scrollbar ?? "auto";

		class GenUiScrollView extends ScrollView {
			readonly capturesViewportInput = true;

			scrollBy(lines: number): number {
				if (this.viewportHeight > 0) {
					return super.scrollBy(lines);
				}

				const requested = Number.isFinite(lines) ? Math.trunc(lines) : 0;
				if (requested === 0) {
					return 0;
				}

				const maxTop = Math.max(0, manualContentHeight - manualViewportHeight);
				const before = manualTop;
				manualTop = clamp(manualTop + requested, 0, maxTop);
				revealFocus = false;
				tui.requestRender();
				return manualTop - before;
			}

			render(width: number): readonly string[] {
				if (this.viewportHeight > 0) {
					return super.render(width);
				}

				const viewportHeight = Math.max(1, tui.terminal.rows - 4);
				let contentWidth = Math.max(1, width);
				let full = super.render(contentWidth);
				let showScrollbar =
					scrollbarMode === "always" || (scrollbarMode === "auto" && full.length > viewportHeight);

				if (showScrollbar && width > 1) {
					contentWidth = width - 1;
					full = super.render(scrollbarMode === "always" ? width : contentWidth);
				} else {
					showScrollbar = false;
				}

				const fieldTops: number[] = [];
				const fieldBottoms: number[] = [];
				let submitTop = 0;
				let helpBottom = 0;
				let offset = 0;
				for (const child of children) {
					const height = child.render(contentWidth).length;
					const fieldIndex = fieldIndexByComponent.get(child);
					if (fieldIndex !== undefined) {
						fieldTops[fieldIndex] = offset;
						fieldBottoms[fieldIndex] = offset + height;
					}
					if (child === submitField) {
						submitTop = offset;
					}
					if (child === help) {
						helpBottom = offset + height;
					}
					offset += height;
				}

				manualViewportHeight = viewportHeight;
				manualContentHeight = full.length;
				const maxTop = Math.max(0, manualContentHeight - manualViewportHeight);

				if (revealFocus) {
					revealFocus = false;
					const targetTop = focusIndex === fields.length ? submitTop : fieldTops[focusIndex];
					const targetBottom = focusIndex === fields.length ? helpBottom : fieldBottoms[focusIndex];
					if (targetTop !== undefined && targetBottom !== undefined) {
						if (targetTop < manualTop) {
							manualTop = targetTop;
						} else if (targetBottom > manualTop + manualViewportHeight) {
							manualTop = targetBottom - manualViewportHeight;
						}
					}
				}
				manualTop = clamp(manualTop, 0, maxTop);

				const visible = full.slice(manualTop, manualTop + manualViewportHeight);
				if (!showScrollbar) {
					return visible;
				}

				const trackHeight = visible.length;
				const thumbHeight = Math.max(
					1,
					Math.min(
						trackHeight,
						Math.round((trackHeight * trackHeight) / Math.max(1, manualContentHeight)),
					),
				);
				const thumbTop =
					maxTop === 0 ? 0 : Math.round((manualTop / maxTop) * Math.max(0, trackHeight - thumbHeight));
				return visible.map((line, index) => {
					const active = index >= thumbTop && index < thumbTop + thumbHeight;
					const bar = theme.fg(active ? "scrollbarThumb" : "scrollbarTrack", active ? "█" : "│");
					return truncateToWidth(line, Math.max(0, width - 1)) + bar;
				});
			}

			handleInput(data: string): void {
				const back = matchesKey(data, Key.shift("tab"));
				if (back || matchesKey(data, Key.tab)) {
					moveFocus(back ? -1 : 1);
					return;
				}

				if (matchesKey(data, Key.escape) || keybindings.matches(data, "tui.select.cancel")) {
					cancelForm();
					return;
				}

				const viewport = this.viewportHeight > 0 ? this.viewportHeight : manualViewportHeight;
				if (matchesKey(data, Key.pageUp)) {
					this.scrollBy(-Math.max(1, viewport - 1));
					tui.requestRender();
					return;
				}
				if (matchesKey(data, Key.pageDown)) {
					this.scrollBy(Math.max(1, viewport - 1));
					tui.requestRender();
					return;
				}
				if (matchesKey(data, Key.up)) {
					this.scrollBy(-1);
					tui.requestRender();
					return;
				}
				if (matchesKey(data, Key.down)) {
					this.scrollBy(1);
					tui.requestRender();
					return;
				}

				if (focusIndex === fields.length) {
					if (
						keybindings.matches(data, "tui.select.confirm") ||
						matchesKey(data, Key.enter) ||
						matchesKey(data, Key.space)
					) {
						submitForm();
					}
					return;
				}

				const field = fields[focusIndex];
				if (!field) return;
				if (field.kind === "confirm" && matchesKey(data, Key.enter)) {
					advanceFocus();
					return;
				}
				if (field.handleInput(data)) {
					tui.requestRender();
				}
			}
		}

		const view = new GenUiScrollView(content, {
			scrollbar: root.scroll?.scrollbar ?? "auto",
			scrollbarTrackStyle: (text) => theme.fg("scrollbarTrack", text),
			scrollbarThumbStyle: (text) => theme.fg("scrollbarThumb", text),
		});
		applyFocus();
		return view;
	});
}

export function formatResult(result: GenUiResult): string {
	const entries = Object.entries(result.values);
	if (entries.length === 0) {
		return "No values.";
	}
	return entries
		.map(([key, value]) => `${key}: ${typeof value === "boolean" ? (value ? "yes" : "no") : value}`)
		.join("\n");
}
