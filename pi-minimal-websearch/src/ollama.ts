export type WebSearchResult = {
	title: string;
	url: string;
	content: string;
};

export type WebFetchResult = {
	title: string;
	content: string;
	links: string[];
};

const API_BASE = "https://ollama.com/api";

export const KEY_PAGE = "https://ollama.com/settings/keys";

/** Failure while talking to the Ollama web API. The message is shown to the model. */
export class OllamaWebError extends Error {}

function describeStatus(status: number, detail: string): string {
	if (status === 401 || status === 403) {
		return `Ollama rejected the API key (HTTP ${status}). Check the key configured for the ollama provider; manage keys at ${KEY_PAGE}.`;
	}
	if (status === 429) {
		return "Ollama web API rate limit reached. Retry later.";
	}
	const suffix = detail.length > 0 ? `: ${detail}` : "";
	return `Ollama web API failed with HTTP ${status}${suffix}`;
}

async function post(
	path: "web_search" | "web_fetch",
	body: Record<string, unknown>,
	apiKey: string,
	signal?: AbortSignal,
): Promise<unknown> {
	let response: Response;
	try {
		response = await fetch(`${API_BASE}/${path}`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${apiKey}`,
			},
			body: JSON.stringify(body),
			signal,
		});
	} catch (error) {
		if (error instanceof Error && error.name === "AbortError") {
			throw error;
		}
		throw new OllamaWebError(`Could not reach ${API_BASE}/${path}: ${error instanceof Error ? error.message : String(error)}`);
	}

	if (!response.ok) {
		const detail = (await response.text()).trim().slice(0, 300);
		throw new OllamaWebError(describeStatus(response.status, detail));
	}

	return response.json();
}

function asString(value: unknown): string {
	return typeof value === "string" ? value : "";
}

export async function searchWeb(
	query: string,
	maxResults: number,
	apiKey: string,
	signal?: AbortSignal,
): Promise<WebSearchResult[]> {
	const payload = (await post("web_search", { query, max_results: maxResults }, apiKey, signal)) as { results?: unknown };

	if (!Array.isArray(payload.results)) {
		return [];
	}

	return payload.results.map((entry) => {
		const result = (entry ?? {}) as Record<string, unknown>;
		return {
			title: asString(result.title),
			url: asString(result.url),
			content: asString(result.content),
		};
	});
}

export async function fetchPage(url: string, apiKey: string, signal?: AbortSignal): Promise<WebFetchResult> {
	const payload = (await post("web_fetch", { url }, apiKey, signal)) as Record<string, unknown>;
	const links = Array.isArray(payload.links) ? payload.links.filter((link) => typeof link === "string") : [];

	return {
		title: asString(payload.title),
		content: asString(payload.content),
		links: links as string[],
	};
}
