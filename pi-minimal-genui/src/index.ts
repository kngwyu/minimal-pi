import type { AgentToolResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { GenUiParams, validateRoot, type GenUiDetails, type GenUiPart, type GenUiRoot } from "./schema.ts";
import { formatResult, openGenUi } from "./ui.ts";

function toolError(message: string, title?: string): AgentToolResult<GenUiDetails> {
	return {
		content: [{ type: "text", text: message }],
		details: { cancelled: true, values: {}, title },
		isError: true,
	};
}

function createDemoRoot(): GenUiRoot {
	const repeated: GenUiPart[] = [];
	for (let index = 1; index <= 12; index++) {
		repeated.push({
			type: "input",
			id: `field_${index}`,
			label: `Repeated field ${index}`,
			placeholder: index % 3 === 0 ? "required" : "optional",
			required: index % 3 === 0,
		});
		if (index % 4 === 0) {
			repeated.push({
				type: "confirm",
				id: `toggle_${index}`,
				label: `Toggle ${index}`,
				message: "A confirm part renders as an inline yes/no field.",
				defaultValue: index % 8 === 0,
			});
		}
	}

	return {
		title: "GenUI demo",
		scroll: { scrollbar: "auto" },
		parts: [
			{
				type: "text",
				value: "This form was generated from a JSON tree.",
				tone: "muted",
			},
			{
				type: "markdown",
				value: [
					"The **markdown** part is display-only.",
					"",
					"- Boxes nest display-only parts.",
					"- Long forms scroll with PgUp/PgDn.",
				].join("\n"),
			},
			{
				type: "code",
				value: ['const form = { parts: ["text", "input", "confirm"] };', "render(form);"].join("\n"),
				language: "typescript",
			},
			{
				type: "box",
				title: "Display box",
				parts: [
					{
						type: "text",
						value: "Boxes contain display-only parts and can nest.",
						tone: "muted",
					},
					{
						type: "chart",
						kind: "bar",
						title: "Latency (ms)",
						max: 100,
						items: [
							{ label: "Direct", value: 82, tone: "error" },
							{ label: "Isolated", value: 24, tone: "success" },
						],
					},
				],
			},
			{ type: "divider", label: "Details" },
			{
				type: "input",
				id: "name",
				label: "Your name",
				placeholder: "Ada",
				required: true,
			},
			{
				type: "confirm",
				id: "newsletter",
				label: "Subscribe to updates",
				message: "Space, left, or right toggles the value.",
				defaultValue: true,
			},
			{ type: "spacer", lines: 1 },
			{ type: "divider", label: "Repeated fields" },
			...repeated,
			{ type: "divider", label: "End" },
			{
				type: "text",
				value: "Submit checks required fields before closing the form.",
				tone: "dim",
			},
		],
	};
}

export default function (pi: ExtensionAPI): void {
	pi.registerTool<typeof GenUiParams, GenUiDetails>({
		name: "genui",
		label: "Generative UI",
		description: "Render a terminal form from a JSON tree and return the user's answers.",
		parameters: GenUiParams,
		executionMode: "sequential",

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const root: GenUiRoot = params;
			const validationError = validateRoot(root);
			if (validationError) {
				return toolError(`Invalid genui tree: ${validationError}`, root.title);
			}
			if (ctx.mode !== "tui") {
				return toolError("genui requires interactive TUI mode.", root.title);
			}

			try {
				const result = await openGenUi(root, ctx);
				const details: GenUiDetails = { ...result, title: root.title };
				if (result.cancelled) {
					return {
						content: [{ type: "text", text: "User cancelled the form." }],
						details,
					};
				}
				return {
					content: [{ type: "text", text: formatResult(result) }],
					details,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return toolError(`genui failed: ${message}`, root.title);
			}
		},

		renderCall(args, theme) {
			const title = args.title ?? "form";
			const count = args.parts.length;
			const countText = `${count} part${count === 1 ? "" : "s"}`;
			return new Text(
				`${theme.fg("toolTitle", theme.bold("genui "))}${theme.fg("muted", title)}${theme.fg("dim", ` (${countText})`)}`,
				0,
				0,
			);
		},

		renderResult(result, _options, theme) {
			const details = result.details;
			if (!details || details.cancelled) {
				return new Text(theme.fg("warning", "Cancelled"), 0, 0);
			}

			const lines = Object.entries(details.values).map(([key, value]) => {
				const display = typeof value === "boolean" ? (value ? "yes" : "no") : value;
				return `${theme.fg("success", "✓ ")}${theme.fg("accent", key)}: ${display}`;
			});
			return new Text(lines.length > 0 ? lines.join("\n") : theme.fg("muted", "No values."), 0, 0);
		},
	});

	pi.registerCommand("genui", {
		description: "Open a demo generated form",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify("/genui requires interactive TUI mode.", "error");
				return;
			}

			const root = createDemoRoot();
			const validationError = validateRoot(root);
			if (validationError) {
				ctx.ui.notify(`Invalid demo form: ${validationError}`, "error");
				return;
			}

			const result = await openGenUi(root, ctx);
			ctx.ui.notify(
				result.cancelled ? "GenUI demo cancelled." : formatResult(result),
				result.cancelled ? "warning" : "info",
			);
		},
	});
}
