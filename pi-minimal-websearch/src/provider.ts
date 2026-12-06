import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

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

export type WebProviderId = "ollama" | "deepseek";

/** Failure while running a web tool. The message is shown to the model. */
export class WebToolError extends Error {}

/** Wording used in error messages for one provider. */
export type ProviderInfo = {
	label: string;
	/** Appended to authentication failures so the user knows where keys come from. */
	keyHint: string;
};

/** A backend that answers `web_search` and `web_fetch`. */
export interface WebProvider {
	readonly id: WebProviderId;
	readonly label: string;
	/** Bearer token for this provider, or throw `WebToolError` naming the sources. */
	resolveApiKey(ctx: ExtensionContext): Promise<string>;
	search(query: string, maxResults: number, apiKey: string, signal?: AbortSignal): Promise<WebSearchResult[]>;
	fetchPage(url: string, apiKey: string, signal?: AbortSignal): Promise<WebFetchResult>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readString(record: Record<string, unknown>, key: string): string {
	const value = record[key];
	return typeof value === "string" ? value : "";
}

export function readStringArray(record: Record<string, unknown>, key: string): string[] {
	const value = record[key];
	if (!Array.isArray(value)) return [];
	return value.filter((entry): entry is string => typeof entry === "string");
}

const DETAIL_LIMIT = 300;

function clip(text: string): string {
	const trimmed = text.trim();
	return trimmed.length > DETAIL_LIMIT ? `${trimmed.slice(0, DETAIL_LIMIT)}…` : trimmed;
}

/** Pull a human-readable message out of an error body, which is JSON for both providers. */
function errorDetail(text: string): string {
	if (!text.trim()) return "";

	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return clip(text);
	}

	if (isRecord(parsed)) {
		const error = parsed.error;
		if (isRecord(error)) {
			const message = readString(error, "message");
			if (message) return clip(message);
		}
		const message = readString(parsed, "message") || readString(parsed, "detail");
		if (message) return clip(message);
	}

	return clip(text);
}

function describeFailure(status: number, text: string, info: ProviderInfo): string {
	const detail = errorDetail(text);
	const suffix = detail.length > 0 ? `: ${detail}` : "";

	if (status === 401) {
		return `${info.label} rejected the API key (HTTP 401). ${info.keyHint}${suffix}`;
	}
	if (status === 402) {
		return `${info.label} account has insufficient balance (HTTP 402).${suffix}`;
	}
	if (status === 429) {
		return `${info.label} rate limit reached (HTTP 429). Retry later.`;
	}
	return `${info.label} refused the request (HTTP ${status})${suffix}`;
}

export async function postJson(
	endpoint: string,
	body: Record<string, unknown>,
	apiKey: string,
	info: ProviderInfo,
	signal?: AbortSignal,
): Promise<unknown> {
	let response: Response;
	try {
		response = await fetch(endpoint, {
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
		throw new WebToolError(
			`Could not reach ${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	const text = await response.text();
	if (!response.ok) {
		throw new WebToolError(describeFailure(response.status, text, info));
	}
	if (!text.trim()) return {};

	try {
		return JSON.parse(text) as unknown;
	} catch {
		throw new WebToolError(`${info.label} returned a response that is not JSON.`);
	}
}
