import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { fetchPage, KEY_PAGE, OllamaWebError, searchWeb, type WebSearchResult } from "./ollama.ts";

const SEARCH_SNIPPET_LIMIT = 800;
const FETCH_CONTENT_LIMIT = 24000;

type SearchDetails = { query: string; count: number };
type FetchDetails = { url: string; title: string; truncated: boolean };

function describeError(error: unknown): string {
	if (error instanceof OllamaWebError) {
		return error.message;
	}
	if (error instanceof Error) {
		return error.name === "AbortError" ? "Request cancelled." : error.message;
	}
	return String(error);
}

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

	throw new OllamaWebError(
		`No Ollama API key found. Add apiKey to an ollama provider in models.json, or set OLLAMA_API_KEY. Keys: ${KEY_PAGE}`,
	);
}

function formatResults(results: WebSearchResult[]): string {
	if (results.length === 0) {
		return "No results.";
	}

	return results
		.map((result, index) => {
			const snippet = result.content.length > SEARCH_SNIPPET_LIMIT
				? `${result.content.slice(0, SEARCH_SNIPPET_LIMIT)}…`
				: result.content;
			return [`${index + 1}. ${result.title}`, result.url, snippet].filter((line) => line.length > 0).join("\n");
		})
		.join("\n\n");
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "web_search",
		label: "Web Search",
		description: "Search the web through Ollama's web search API. Returns titles, URLs, and content snippets.",
		promptSnippet: "Search the web through Ollama; returns titles, URLs, and snippets",
		promptGuidelines: [
			"Use web_search when the answer needs information from outside the repository, then web_fetch a result URL when snippets are not enough.",
		],
		parameters: Type.Object({
			query: Type.String({ description: "Search query" }),
			max_results: Type.Optional(
				Type.Integer({ minimum: 1, maximum: 10, description: "Number of results to return (default 5, maximum 10)" }),
			),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx): Promise<AgentToolResult<SearchDetails>> {
			try {
				const apiKey = await resolveApiKey(ctx);
				const results = await searchWeb(params.query, params.max_results ?? 5, apiKey, signal);
				return {
					content: [{ type: "text", text: formatResults(results) }],
					details: { query: params.query, count: results.length },
				};
			} catch (error) {
				return {
					content: [{ type: "text", text: describeError(error) }],
					details: { query: params.query, count: 0 },
					isError: true,
				};
			}
		},
	});

	pi.registerTool({
		name: "web_fetch",
		label: "Web Fetch",
		description: "Fetch a web page as Markdown text through Ollama's web API. Returns the title, content, and links.",
		promptSnippet: "Fetch a web page's text content through Ollama",
		parameters: Type.Object({
			url: Type.String({ description: "Absolute URL to fetch" }),
		}),
		async execute(_toolCallId, params, signal, _onUpdate, ctx): Promise<AgentToolResult<FetchDetails>> {
			try {
				const apiKey = await resolveApiKey(ctx);
				const page = await fetchPage(params.url, apiKey, signal);
				const truncated = page.content.length > FETCH_CONTENT_LIMIT;
				const content = truncated ? `${page.content.slice(0, FETCH_CONTENT_LIMIT)}\n\n[content truncated]` : page.content;
				const links = page.links.length > 0 ? `\n\nLinks:\n${page.links.join("\n")}` : "";
				const text = [`# ${page.title}`, params.url, content].filter((line) => line.length > 0).join("\n\n") + links;

				return {
					content: [{ type: "text", text }],
					details: { url: params.url, title: page.title, truncated },
				};
			} catch (error) {
				return {
					content: [{ type: "text", text: describeError(error) }],
					details: { url: params.url, title: "", truncated: false },
					isError: true,
				};
			}
		},
	});
}
