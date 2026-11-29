import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export function modelKey(model: Model<Api>): string {
	return `${model.provider}/${model.id}`;
}

export function getSelectableModels(ctx: ExtensionContext): Model<Api>[] {
	const models =
		ctx.scopedModels.length > 0 ? ctx.scopedModels.map((entry) => entry.model) : ctx.modelRegistry.getAvailable();

	return [...models].sort((a, b) => modelKey(a).localeCompare(modelKey(b)));
}

export function findModel(models: readonly Model<Api>[], spec: string | undefined): Model<Api> | undefined {
	if (!spec) return undefined;

	const value = spec.trim().toLowerCase();
	if (!value) return undefined;

	const fullMatch = models.find((model) => modelKey(model).toLowerCase() === value);
	if (fullMatch) return fullMatch;

	const idMatches = models.filter((model) => model.id.toLowerCase() === value);
	if (idMatches.length === 1) return idMatches[0];

	const nameMatches = models.filter((model) => model.name.toLowerCase() === value);
	return nameMatches.length === 1 ? nameMatches[0] : undefined;
}

function modelLabel(model: Model<Api>): string {
	const key = modelKey(model);
	return model.name === model.id ? key : `${key} - ${model.name}`;
}

export async function selectModel(
	ctx: ExtensionContext,
	title: string,
	models: readonly Model<Api>[],
	defaultModel: Model<Api> | undefined,
): Promise<Model<Api> | undefined> {
	if (models.length === 0) return undefined;
	if (!ctx.hasUI) return defaultModel;

	const defaultInList = defaultModel
		? models.find((model) => modelKey(model) === modelKey(defaultModel))
		: undefined;
	const ordered = defaultInList
		? [defaultInList, ...models.filter((model) => model !== defaultInList)]
		: [...models];
	const labels = ordered.map(modelLabel);
	const selected = await ctx.ui.select(title, labels);

	return selected === undefined ? undefined : ordered[labels.indexOf(selected)];
}
