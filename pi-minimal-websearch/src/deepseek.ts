import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	isRecord,
	postJson,
	readString,
	WebToolError,
	type ProviderInfo,
	type WebProvider,
} from "./provider.ts";

const API_BASE = "https://api.deepseek.com/v1/tools";

const INFO: ProviderInfo = {
	label: "DeepSeek",
	keyHint: "Add apiKey to the deepseek provider in models.json or /login, or set DEEPSEEK_API_KEY.",
};

function deepseekProviderIds(ctx: ExtensionContext): string[] {
	const ids = new Set<string>(["deepseek"]);
	const matches = (id: string) => id.toLowerCase().includes("deepseek");

	for (const id of ctx.modelRegistry.getRegisteredProviderIds()) {
		if (matches(id)) {
			ids.add(id);
		}
	}
	for (const model of ctx.modelRegistry.getAll()) {
		if (matches(model.provider)) {
			ids.add(model.provider);
		}
	}

	return [...ids];
}

/** Resolve the key from DEEPSEEK_API_KEY, otherwise from the configured deepseek provider. */
async function resolveApiKey(ctx: ExtensionContext): Promise<string> {
	const envKey = process.env.DEEPSEEK_API_KEY?.trim();
	if (envKey) {
		return envKey;
	}

	for (const id of deepseekProviderIds(ctx)) {
		const key = (await ctx.modelRegistry.getApiKeyForProvider(id))?.trim();
		if (key) {
			return key;
		}
	}

	throw new WebToolError(`No DeepSeek API key found. ${INFO.keyHint}`);
}

export const deepseekProvider: WebProvider = {
	id: "deepseek",
	label: INFO.label,
	resolveApiKey,

	async search(query, maxResults, apiKey, signal) {
		const payload = await postJson(
			`${API_BASE}/search`,
			{ query, count: maxResults, need_content: false },
			apiKey,
			INFO,
			signal,
		);
		const results = isRecord(payload) ? payload.results : undefined;
		if (!Array.isArray(results)) {
			return [];
		}

		return results.map((entry) => {
			const result = isRecord(entry) ? entry : {};
			// `summary` is written for models; `snippet` is the shorter UI text.
			const summary = readString(result, "summary") || readString(result, "snippet");
			return {
				title: readString(result, "title"),
				url: readString(result, "url"),
				content: summary,
			};
		});
	},

	async fetchPage(url, apiKey, signal) {
		const payload = await postJson(`${API_BASE}/fetch`, { url }, apiKey, INFO, signal);
		const page = isRecord(payload) ? payload : {};

		// The Fetch API returns Markdown only; clickable links are not part of the payload.
		return {
			title: readString(page, "title"),
			content: readString(page, "content"),
			links: [],
		};
	},
};
