import { Type, type Static } from "typebox";

const GenUiToneSchema = Type.Union([
	Type.Literal("text"),
	Type.Literal("muted"),
	Type.Literal("dim"),
	Type.Literal("accent"),
	Type.Literal("success"),
	Type.Literal("warning"),
	Type.Literal("error"),
	Type.Literal("border"),
]);

const GenUiTextPartSchema = Type.Object({
	type: Type.Literal("text"),
	value: Type.String(),
	tone: Type.Optional(GenUiToneSchema),
	bold: Type.Optional(Type.Boolean()),
});

const GenUiMarkdownPartSchema = Type.Object({
	type: Type.Literal("markdown"),
	value: Type.String(),
});

const GenUiCodePartSchema = Type.Object({
	type: Type.Literal("code"),
	value: Type.String(),
	language: Type.Optional(Type.String()),
});

const GenUiDividerPartSchema = Type.Object({
	type: Type.Literal("divider"),
	label: Type.Optional(Type.String()),
});

const GenUiSpacerPartSchema = Type.Object({
	type: Type.Literal("spacer"),
	lines: Type.Optional(Type.Number({ minimum: 0, maximum: 50 })),
});

const GenUiChartItemSchema = Type.Object({
	label: Type.String(),
	value: Type.Number({ minimum: 0 }),
	tone: Type.Optional(GenUiToneSchema),
});

const GenUiChartPartSchema = Type.Object({
	type: Type.Literal("chart"),
	kind: Type.Literal("bar"),
	title: Type.Optional(Type.String()),
	max: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
	items: Type.Array(GenUiChartItemSchema),
});

const GenUiBoxPartSchema = Type.Object({
	type: Type.Literal("box"),
	title: Type.Optional(Type.String()),
	tone: Type.Optional(GenUiToneSchema),
	parts: Type.Array(Type.Ref("GenUiDisplayPart")),
});

const displayPartDefs = {
	GenUiDisplayPart: Type.Union([
		GenUiTextPartSchema,
		GenUiMarkdownPartSchema,
		GenUiCodePartSchema,
		GenUiDividerPartSchema,
		GenUiSpacerPartSchema,
		GenUiChartPartSchema,
		GenUiBoxPartSchema,
	]),
};

const GenUiDisplayPartSchema = Type.Cyclic(displayPartDefs, "GenUiDisplayPart");

const GenUiInputPartSchema = Type.Object({
	type: Type.Literal("input"),
	id: Type.String(),
	label: Type.String(),
	placeholder: Type.Optional(Type.String()),
	required: Type.Optional(Type.Boolean()),
	defaultValue: Type.Optional(Type.String()),
});

const GenUiConfirmPartSchema = Type.Object({
	type: Type.Literal("confirm"),
	id: Type.String(),
	label: Type.String(),
	message: Type.Optional(Type.String()),
	defaultValue: Type.Optional(Type.Boolean()),
});

export const GenUiPartSchema = Type.Union([
	GenUiDisplayPartSchema,
	GenUiInputPartSchema,
	GenUiConfirmPartSchema,
]);

export const GenUiRootSchema = Type.Object({
	title: Type.Optional(Type.String()),
	scroll: Type.Optional(
		Type.Object({
			scrollbar: Type.Optional(
				Type.Union([Type.Literal("hidden"), Type.Literal("auto"), Type.Literal("always")]),
			),
		}),
	),
	parts: Type.Array(GenUiPartSchema),
});

export const GenUiParams = GenUiRootSchema;

export type GenUiTone = Static<typeof GenUiToneSchema>;
export type GenUiTextPart = Static<typeof GenUiTextPartSchema>;
export type GenUiMarkdownPart = Static<typeof GenUiMarkdownPartSchema>;
export type GenUiCodePart = Static<typeof GenUiCodePartSchema>;
export type GenUiDividerPart = Static<typeof GenUiDividerPartSchema>;
export type GenUiSpacerPart = Static<typeof GenUiSpacerPartSchema>;
export type GenUiChartPart = Extract<Static<typeof GenUiChartPartSchema>, { type: "chart" }>;
export type GenUiDisplayPart = Static<typeof GenUiDisplayPartSchema>;
export type GenUiBoxPart = Extract<GenUiDisplayPart, { type: "box" }>;
export type GenUiInputPart = Static<typeof GenUiInputPartSchema>;
export type GenUiConfirmPart = Static<typeof GenUiConfirmPartSchema>;
export type GenUiPart = Static<typeof GenUiPartSchema>;
export type GenUiRoot = Static<typeof GenUiRootSchema>;
export type GenUiScrollbar = NonNullable<NonNullable<GenUiRoot["scroll"]>["scrollbar"]>;
export type GenUiValues = Record<string, string | boolean>;

export interface GenUiResult {
	cancelled: boolean;
	values: GenUiValues;
}

export interface GenUiDetails extends GenUiResult {
	title?: string;
}

const MAX_BOX_DEPTH = 8;

function validateParts(
	parts: readonly GenUiPart[],
	location: string,
	allowInteractive: boolean,
	ids: Set<string>,
	depth: number,
): string | null {
	if (depth > MAX_BOX_DEPTH) {
		return `${location} exceeds maximum box nesting depth of ${MAX_BOX_DEPTH}`;
	}

	for (let index = 0; index < parts.length; index++) {
		const part = parts[index];
		const partLocation = `${location}[${index}]`;

		switch (part.type) {
			case "text":
			case "markdown":
			case "code":
				if (part.value.trim().length === 0) {
					return `${partLocation}.value must not be empty`;
				}
				break;
			case "divider":
				break;
			case "spacer":
				if (part.lines !== undefined && (!Number.isInteger(part.lines) || part.lines < 0)) {
					return `${partLocation}.lines must be a non-negative integer`;
				}
				break;
			case "chart": {
				if (part.items.length === 0) {
					return `${partLocation}.items must contain at least one item`;
				}
				if (part.max !== undefined && (!Number.isFinite(part.max) || part.max <= 0)) {
					return `${partLocation}.max must be a positive number`;
				}
				for (let itemIndex = 0; itemIndex < part.items.length; itemIndex++) {
					const item = part.items[itemIndex];
					const itemLocation = `${partLocation}.items[${itemIndex}]`;
					if (item.label.trim().length === 0) {
						return `${itemLocation}.label must not be empty`;
					}
					if (!Number.isFinite(item.value) || item.value < 0) {
						return `${itemLocation}.value must be a non-negative finite number`;
					}
				}
				break;
			}
			case "box": {
				if (part.parts.length === 0) {
					return `${partLocation}.parts must contain at least one part`;
				}
				const nestedError = validateParts(part.parts, `${partLocation}.parts`, false, ids, depth + 1);
				if (nestedError) {
					return nestedError;
				}
				break;
			}
			case "input":
			case "confirm": {
				if (!allowInteractive) {
					return `${partLocation} cannot be interactive inside a box`;
				}
				const id = part.id;
				const label = part.label;
				if (id.trim().length === 0) {
					return `${partLocation}.id must not be empty`;
				}
				if (label.trim().length === 0) {
					return `${partLocation}.label must not be empty`;
				}
				if (ids.has(id)) {
					return `duplicate interactive id "${id}"`;
				}
				ids.add(id);
				break;
			}
			default:
				return `${partLocation} has an unsupported type`;
		}
	}

	return null;
}

export function validateRoot(root: GenUiRoot): string | null {
	if (root.parts.length === 0) {
		return "parts must contain at least one part";
	}

	return validateParts(root.parts, "parts", true, new Set(), 0);
}
