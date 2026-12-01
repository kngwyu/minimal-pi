import { Type, type Static } from "typebox";

const GenUiTextPartSchema = Type.Object({
	type: Type.Literal("text"),
	value: Type.String(),
	tone: Type.Optional(
		Type.Union([
			Type.Literal("text"),
			Type.Literal("muted"),
			Type.Literal("dim"),
			Type.Literal("accent"),
			Type.Literal("success"),
			Type.Literal("warning"),
			Type.Literal("error"),
			Type.Literal("border"),
		]),
	),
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
	GenUiTextPartSchema,
	GenUiMarkdownPartSchema,
	GenUiCodePartSchema,
	GenUiDividerPartSchema,
	GenUiSpacerPartSchema,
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

export type GenUiTextPart = Static<typeof GenUiTextPartSchema>;
export type GenUiMarkdownPart = Static<typeof GenUiMarkdownPartSchema>;
export type GenUiCodePart = Static<typeof GenUiCodePartSchema>;
export type GenUiDividerPart = Static<typeof GenUiDividerPartSchema>;
export type GenUiSpacerPart = Static<typeof GenUiSpacerPartSchema>;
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

export function validateRoot(root: GenUiRoot): string | null {
	if (root.parts.length === 0) {
		return "parts must contain at least one part";
	}

	const ids = new Set<string>();

	for (let index = 0; index < root.parts.length; index++) {
		const part = root.parts[index];
		const location = `parts[${index}]`;

		switch (part.type) {
			case "text":
			case "markdown":
			case "code":
				if (part.value.trim().length === 0) {
					return `${location}.value must not be empty`;
				}
				break;
			case "divider":
				break;
			case "spacer":
				if (part.lines !== undefined && (!Number.isInteger(part.lines) || part.lines < 0)) {
					return `${location}.lines must be a non-negative integer`;
				}
				break;
			case "input":
			case "confirm": {
				const id = part.id;
				const label = part.label;
				if (id.trim().length === 0) {
					return `${location}.id must not be empty`;
				}
				if (label.trim().length === 0) {
					return `${location}.label must not be empty`;
				}
				if (ids.has(id)) {
					return `duplicate interactive id "${id}"`;
				}
				ids.add(id);
				break;
			}
			default:
				return `${location} has an unsupported type`;
		}
	}

	return null;
}
