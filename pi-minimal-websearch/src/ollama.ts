import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	isRecord,
	postJson,
	readString,
	readStringArray,
	WebToolError,
	type ProviderInfo,
	type WebProvider,
} from "./provider.ts";

const API_BASE = "https://ollama.com/api";

export const KEY_PAGE = "https://ollama.com/settings/keys";

const INFO: ProviderInfo = {
	label: "Ollama",
	keyHint: `Add apiKey to an ollama provider in models.json, or set OLLAMA_API_KEY. Keys: ${KEY_PAGE}.`,
};

function ollamaProviderIds(ctx: ExtensionContext): string[] {
	const ids = new Set<string>(["ollama cloud", "ollama"]);
	const matches = (id: string) => id.toLowerCase().includes("ollama");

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

/**
 * Resolve the key from OLLAMA_API_KEY, otherwise from the `apiKey` of an ollama
 * provider configured in models.json or /login.
 */
async function resolveApiKey(ctx: ExtensionContext): Promise<string> {
	const envKey = process.env.OLLAMA_API_KEY?.trim();
	if (envKey) {
		return envKey;
	}

	for (const id of ollamaProviderIds(ctx)) {
		const key = (await ctx.modelRegistry.getApiKeyForProvider(id))?.trim();
		if (key) {
			return key;
		}
	}

	throw new WebToolError(`No Ollama API key found. ${INFO.keyHint}`);
}

export const ollamaProvider: WebProvider = {
	id: "ollama",
	label: INFO.label,
	resolveApiKey,

	async search(query, maxResults, apiKey, signal) {
		const payload = await postJson(`${API_BASE}/web_search`, { query, max_results: maxResults }, apiKey, INFO, signal);
		const results = isRecord(payload) ? payload.results : undefined;
		if (!Array.isArray(results)) {
			return [];
		}

		return results.map((entry) => {
			const result = isRecord(entry) ? entry : {};
			return {
				title: readString(result, "title"),
				url: readString(result, "url"),
				content: readString(result, "content"),
			};
		});
	},

	async fetchPage(url, apiKey, signal) {
		const payload = await postJson(`${API_BASE}/web_fetch`, { url }, apiKey, INFO, signal);
		const page = isRecord(payload) ? payload : {};

		return {
			title: readString(page, "title"),
			content: readString(page, "content"),
			links: readStringArray(page, "links"),
		};
	},
};
